import db from "../../config/db.js";
import { toNumberOrNull } from "../../utils/input.js";
import { buildTruckVehicleSql } from "../../utils/truck.js";

const vehicle = buildTruckVehicleSql();

export const getPickupTruckDetails = async (req, res) => {
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!truckId || !Number.isInteger(truckId) || !warehouseId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      `SELECT truck.id, truck.truck_code, truck.create_date, truck.close_datetime,
              truck.driver_name, truck.is_close, truck.is_go, warehouse.warehouse_name,
              ${vehicle.licensePlate} AS license_plate, ${vehicle.licenseProvince} AS license_province,
              job.source_type, job.receive_id, route.route_code, route.route_name
       FROM tm_trucks truck
       LEFT JOIN mm_warehouses_to warehouse ON warehouse.warehouse_id = truck.warehouse_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province contractor_province ON contractor_province.id = contractor_vehicle.license_plate_province_id
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN tm_pickup_jobs job ON job.truck_load_id = truck.id
       WHERE truck.id = ? AND truck.warehouse_id = ? AND truck.status = 'PICKUP_TRUCK'
         AND COALESCE(truck.is_deleted, 'N') = 'N' LIMIT 1`,
      [truckId, warehouseId],
    );
    if (!truck) return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    const [items] = await db.query(
      `SELECT detail.serial_id, detail.serial_no, detail.is_receive, detail.receive_date,
              customer.name AS customer_name, destination.warehouse_name AS to_warehouse_name
       FROM tm_truck_details detail
       LEFT JOIN tm_receive_serials serial ON serial.serial_id = detail.serial_id AND serial.serial_no = detail.serial_no
       LEFT JOIN mm_customers customer ON customer.id = serial.customer_id
       LEFT JOIN mm_warehouses_to destination ON destination.warehouse_id = serial.to_warehouse_id
       WHERE detail.truck_load_id = ? ORDER BY detail.serial_no`,
      [truckId],
    );
    const [pending] = await db.query(
      `SELECT product.serial_id, product.serial_no, customer.name AS customer_name,
              destination.warehouse_name AS to_warehouse_name
       FROM tm_product_shippers product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       LEFT JOIN mm_customers customer ON customer.id = serial.customer_id
       LEFT JOIN mm_warehouses_to destination ON destination.warehouse_id = serial.to_warehouse_id
       WHERE serial.source_type = ? AND serial.receive_business_id = ? AND product.assigned_warehouse_id = ?
         AND COALESCE(serial.item_is_deleted, 'N') = 'N' ORDER BY product.serial_no`,
      [truck.source_type, truck.receive_id, warehouseId],
    );
    return res.json({ success: true, data: truck, items, pending });
  } catch (error) {
    console.error("getPickupTruckDetails error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายละเอียดใบรถเข้ารับได้" });
  }
};

export const deletePickupTruck = async (req, res) => {
  const truckId = toNumberOrNull(req.params.truckId);
  const warehouseId = toNumberOrNull(req.user?.warehouse_id);
  const actorId = toNumberOrNull(req.user?.id ?? req.user?.user_id);
  if (!truckId || !Number.isInteger(truckId) || !warehouseId || !actorId) {
    return res.status(400).json({ success: false, message: "ข้อมูลใบรถไม่ถูกต้อง" });
  }
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[truck]] = await connection.query(
      `SELECT id, is_close, is_go FROM tm_trucks
       WHERE id = ? AND warehouse_id = ? AND status = 'PICKUP_TRUCK'
         AND COALESCE(is_deleted, 'N') = 'N' FOR UPDATE`,
      [truckId, warehouseId],
    );
    if (!truck) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    }
    if (truck.is_close === "Y" || truck.is_go === "Y") {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "ไม่สามารถลบใบรถที่ปิดบรรทุกแล้ว" });
    }
    const [products] = await connection.query("SELECT id FROM tm_product_trucks WHERE truck_load_id = ? LIMIT 1 FOR UPDATE", [truckId]);
    if (products.length) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "ไม่สามารถลบใบรถที่ยังมีสินค้าอยู่บนรถ" });
    }
    await connection.query(
      `INSERT INTO logs_pickup (source_type, receive_id, receive_code, truck_load_id, driver_id, warehouse_id, event_type, created_by)
       SELECT job.source_type, job.receive_id, COALESCE(web.receive_code, imported.receive_code), job.truck_load_id,
              job.driver_id, ?, 'CANCELLED', ?
       FROM tm_pickup_jobs job
       LEFT JOIN tm_receives web ON job.source_type = 'WEB' AND web.receive_id = job.receive_id
       LEFT JOIN tm_receive_import_head imported ON job.source_type = 'IMPORT' AND imported.receive_id = job.receive_id
       WHERE job.truck_load_id = ? AND job.pickup_status = 'ACCEPTED'`,
      [warehouseId, actorId, truckId],
    );
    await connection.query("UPDATE tm_pickup_jobs SET pickup_status = 'CANCELLED' WHERE truck_load_id = ? AND pickup_status = 'ACCEPTED'", [truckId]);
    await connection.query("UPDATE tm_trucks SET is_deleted = 'Y', deleted_by = ? WHERE id = ?", [actorId, truckId]);
    await connection.commit();
    return res.json({ success: true, message: "ลบใบรถเข้ารับแล้ว" });
  } catch (error) {
    if (connection) await connection.rollback();
    console.error("deletePickupTruck error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถลบใบรถเข้ารับได้" });
  } finally {
    connection?.release();
  }
};

export const getPickupTrucks = async (req, res) => {
  try {
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!warehouseId) return res.status(400).json({ success: false, message: "ไม่พบคลังที่ใช้งาน" });
    const [rows] = await db.query(
      `SELECT truck.id AS truck_load_id, truck.truck_code, truck.create_date, truck.close_datetime,
              truck.driver_type, truck.is_close, truck.is_go, truck.is_completed,
              COALESCE(NULLIF(CONCAT_WS(' ', NULLIF(driver.first_name, ''), NULLIF(driver.last_name, '')), ''), truck.driver_name) AS driver_name,
              ${vehicle.licensePlate} AS license_plate, ${vehicle.licenseProvince} AS license_plate_province,
              route.route_code, route.route_name, job.source_type, job.receive_id,
              COALESCE(web.receive_code, imported.receive_code) AS receive_code
       FROM tm_trucks truck
       LEFT JOIN um_users driver ON driver.id = truck.user_truck_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province contractor_province ON contractor_province.id = contractor_vehicle.license_plate_province_id
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN tm_pickup_jobs job ON job.truck_load_id = truck.id
       LEFT JOIN tm_receives web ON job.source_type = 'WEB' AND web.receive_id = job.receive_id
       LEFT JOIN tm_receive_import_head imported ON job.source_type = 'IMPORT' AND imported.receive_id = job.receive_id
       WHERE truck.status = 'PICKUP_TRUCK' AND truck.warehouse_id = ? AND COALESCE(truck.is_deleted, 'N') = 'N'
       ORDER BY truck.id DESC`,
      [warehouseId],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getPickupTrucks error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการใบรถเข้ารับได้" });
  }
};

export const getPickupTruckMedia = async (req, res) => {
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!truckId || !Number.isInteger(truckId) || !warehouseId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      "SELECT id FROM tm_trucks WHERE id = ? AND warehouse_id = ? AND status = 'PICKUP_TRUCK' AND COALESCE(is_deleted, 'N') = 'N' LIMIT 1",
      [truckId, warehouseId],
    );
    if (!truck) return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    const [media] = await db.query("SELECT file_path FROM tm_truck_close_media WHERE truck_load_id = ? ORDER BY truck_close_media_id DESC", [
      truckId,
    ]);
    return res.json({ success: true, data: media });
  } catch (error) {
    console.error("getPickupTruckMedia error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรูปปิดบรรทุกได้" });
  }
};
