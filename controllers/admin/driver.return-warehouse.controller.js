import db from "../../config/db.js";
import { insertProductTruckLog, insertProductWarehouseLog } from "../../services/product-log.js";
import { deactivateContractorIfNoPendingTrucks } from "../../services/driver/driver-contractor.js";
import { saveDriverProductTransactionFromLast } from "../../services/driver/driver.product-transaction.js";
import { cleanText, toNumberOrNull } from "../../utils/input.js";
import { buildTruckVehicleSql, completeTruckIfAllReceived } from "../../utils/truck.js";

const inputError = (message, status = 400) => Object.assign(new Error(message), { status });
const truckVehicleSql = buildTruckVehicleSql();

const serialNosFrom = (value) => {
  if (!Array.isArray(value)) throw inputError("รายการ SN ไม่ถูกต้อง");
  const serialNos = [...new Set(value.map((serialNo) => cleanText(serialNo)?.slice(0, 100)).filter(Boolean))];
  if (!serialNos.length) throw inputError("กรุณาระบุ SN ที่ต้องการคืนคลัง");
  return serialNos;
};

const ensurePermission = async (req, res, next) => {
  try {
    const [[user]] = await db.query(
      `SELECT u.role_id, COALESCE(up.is_allowed, rp.permission_id IS NOT NULL, 0) AS allowed
      FROM um_users u LEFT JOIN um_permissions p ON p.permission_code = 'WAREHOUSE_RECEIVE'
      LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
      LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
      WHERE u.id = ? AND u.is_active = 1 LIMIT 1`,
      [req.user.id],
    );
    if (!user || (Number(user.role_id) !== 1 && Number(user.allowed) !== 1)) return res.status(403).json({ message: "ไม่มีสิทธิ์รับสินค้าเข้าคลัง" });
    next();
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "ไม่สามารถตรวจสอบสิทธิ์ได้" });
  }
};
export { ensurePermission };

export const getAdminReturnProducts = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT product.serial_id, product.serial_no, product.truck_load_id,
      truck.truck_code, COALESCE(product.driver_name, truck.driver_name) AS driver_name,
      'PENDING_RETURN' AS return_source
      FROM tm_product_trucks product
      INNER JOIN tm_trucks truck ON truck.id = product.truck_load_id
      INNER JOIN um_users driver ON driver.id = truck.user_truck_id
      INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
      INNER JOIN tm_driver_return_items pending ON pending.serial_id = product.serial_id AND pending.serial_no = product.serial_no
        AND pending.driver_id = truck.user_truck_id AND pending.return_type IN ('FAILED_DELIVERY', 'DOCUMENT') AND pending.return_status = 'PENDING'
      WHERE product.status = 'IN_TRANSIT' AND driver.warehouse_id = ? AND truck.status = 'DC_TRUCK'
        AND truck.is_close = 'Y' AND truck.is_go = 'Y' AND COALESCE(truck.is_deleted, 'N') = 'N'
      ORDER BY product.serial_no`,
      [req.user.warehouse_id],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "ไม่สามารถโหลดรายการรับคืนได้" });
  }
};

export const returnAdminProducts = async (req, res) => {
  let connection;
  try {
    const driverId = toNumberOrNull(req.user?.id);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    const serialNos = serialNosFrom(req.body?.serial_nos);
    if (!driverId || !warehouseId) throw inputError("ข้อมูลผู้ใช้หรือคลังไม่ถูกต้อง");

    connection = await db.getConnection();
    await connection.beginTransaction();
    const now = new Date();
    const [products] = await connection.query(
      `SELECT product.id AS product_truck_id, pending.id AS return_item_id, pending.return_type, product.truck_load_id, product.serial_id, product.serial_no,
              truck.user_truck_id, COALESCE(product.driver_name, truck.driver_name) AS driver_name,
              product.truck_id, product.route_id AS parcel_route_id, product.resend_date,
              truck.warehouse_id AS return_warehouse_id, ? AS current_warehouse_id,
              truck.to_warehouse_id AS truck_to_warehouse_id,
              truck.route_id AS truck_route_id, receive_serial.to_warehouse_id AS parcel_to_warehouse_id, receive_serial.is_returned, receive_serial.receive_code,
              ${truckVehicleSql.licensePlate} AS truck_license_plate,
              ${truckVehicleSql.licensePlateProvinceId} AS license_plate_province_id
       FROM tm_product_trucks product
       INNER JOIN tm_trucks truck ON truck.id = product.truck_load_id
       INNER JOIN um_users driver ON driver.id = truck.user_truck_id
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_driver_return_items pending ON pending.serial_id = product.serial_id AND pending.serial_no = product.serial_no
         AND pending.driver_id = truck.user_truck_id AND pending.return_type IN ('FAILED_DELIVERY', 'DOCUMENT') AND pending.return_status = 'PENDING'
       INNER JOIN tm_receive_serials receive_serial ON receive_serial.serial_id = product.serial_id AND receive_serial.serial_no = product.serial_no
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = product.truck_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       WHERE product.serial_no IN (${serialNos.map(() => "?").join(", ")})
         AND product.status = 'IN_TRANSIT'
         AND driver.warehouse_id = ? AND truck.status = 'DC_TRUCK' AND truck.is_close = 'Y' AND truck.is_go = 'Y'
         AND COALESCE(truck.is_deleted, 'N') = 'N'
       FOR UPDATE`,
      [warehouseId, ...serialNos, warehouseId],
    );
    if (products.length !== serialNos.length) throw inputError("พบ SN ที่ไม่อยู่ในรายการรอคืนคลังของคลังนี้ หรือสถานะเปลี่ยนแปลงแล้ว", 409);

    for (const product of products) {
      const [warehouseResult] = await connection.query(
        `INSERT INTO tm_product_warehouses (
           serial_id, serial_no, now_warehouse_id, to_warehouse_id,
           route_id, resend_date, created_by, created_date
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product.serial_id,
          product.serial_no,
          product.current_warehouse_id,
          product.parcel_to_warehouse_id,
          product.parcel_route_id,
          product.resend_date,
          driverId,
          now,
        ],
      );
      const [detailResult] = await connection.query(
        `UPDATE tm_truck_details
         SET is_receive = 'Y', receive_by = ?, receive_date = ?
         WHERE truck_load_id = ? AND serial_id = ? AND serial_no = ?`,
        [driverId, now, product.truck_load_id, product.serial_id, product.serial_no],
      );
      if (!detailResult.affectedRows) throw inputError(`ไม่พบรายละเอียด SN ${product.serial_no} ในใบรถ`, 409);

      await insertProductWarehouseLog(connection, {
        product_warehouse_id: warehouseResult.insertId,
        serial_id: product.serial_id,
        serial_no: product.serial_no,
        event_type: "RETURN_WH",
        now_warehouse_id: product.current_warehouse_id,
        to_warehouse_id: product.parcel_to_warehouse_id,
        created_by: driverId,
        created_date: now,
      });
      const routeMismatch =
        product.parcel_route_id == null || product.truck_route_id == null
          ? null
          : String(product.parcel_route_id) === String(product.truck_route_id)
            ? "N"
            : "Y";
      await insertProductTruckLog(connection, {
        product_truck_id: product.product_truck_id,
        serial_id: product.serial_id,
        serial_no: product.serial_no,
        event_type: "RETURN_WH",
        created_by: driverId,
        user_truck_id: product.user_truck_id,
        driver_name: product.driver_name,
        truck_id: product.truck_id,
        truck_license_plate: product.truck_license_plate,
        license_plate_province_id: product.license_plate_province_id,
        status: "IN_TRANSIT",
        truck_load_id: product.truck_load_id,
        is_dc_mismatch: "N",
        parcel_to_warehouse_id: product.parcel_to_warehouse_id,
        truck_to_warehouse_id: product.truck_to_warehouse_id,
        is_route_mismatch: routeMismatch,
        parcel_route_id: product.parcel_route_id,
        truck_route_id: product.truck_route_id,
        created_date: now,
      });
      await saveDriverProductTransactionFromLast({
        connection,
        serialId: product.serial_id,
        serialNo: product.serial_no,
        statusMessage:
          !product.return_item_id || product.return_type === "DOCUMENT"
            ? "พัสดุถึงศูนย์"
            : product.is_returned === "Y" && product.receive_code?.startsWith("RO-")
              ? "จัดส่งไม่ได้ และส่งกลับต้นทาง"
              : "จัดส่งไม่ได้ จัดส่งใหม่ในวันถัดไป",
        statusId:
          !product.return_item_id || product.return_type === "DOCUMENT"
            ? 4
            : product.is_returned === "Y" && product.receive_code?.startsWith("RO-")
              ? 10
              : 11,
        warehouseId: product.current_warehouse_id,
        driverId,
        now,
      });
      if (product.return_item_id) {
        const [updatedReturn] = await connection.query(
          "UPDATE tm_driver_return_items SET return_status = 'RETURNED' WHERE id = ? AND return_status = 'PENDING'",
          [product.return_item_id],
        );
        if (updatedReturn.affectedRows !== 1) throw inputError(`รายการคืนคลังของ SN ${product.serial_no} เปลี่ยนแปลงแล้ว`, 409);
      }
      await connection.query(`DELETE FROM tm_product_trucks WHERE id = ? AND serial_id = ? AND serial_no = ?`, [
        product.product_truck_id,
        product.serial_id,
        product.serial_no,
      ]);
    }

    for (const truckLoadId of new Set(products.map((product) => product.truck_load_id))) {
      await completeTruckIfAllReceived(connection, truckLoadId);
    }
    for (const assignedDriverId of new Set(products.map((product) => product.user_truck_id).filter(Boolean))) {
      await deactivateContractorIfNoPendingTrucks(connection, assignedDriverId);
    }
    await connection.commit();
    return res.json({ success: true, message: `คืนสินค้าเข้าคลังสำเร็จ ${products.length} SN` });
  } catch (error) {
    await connection?.rollback();
    console.error("returnDriverProducts error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถคืนสินค้าเข้าคลังได้" });
  } finally {
    connection?.release();
  }
};
