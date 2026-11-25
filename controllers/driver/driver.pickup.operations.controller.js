import db from "../../config/db.js";
import { cleanText, toNumberOrNull } from "../../utils/input.js";
import { syncTruckBoxCount } from "../../utils/truck.js";
import { insertProductTruckLog } from "../../services/product-log.js";

const errorWithStatus = (message, status) => Object.assign(new Error(message), { status });

async function getOwnedPickup(connection, truckId, driverId, lock = false) {
  const [[truck]] = await connection.query(
    `SELECT truck.id, truck.warehouse_id, truck.route_id, truck.user_truck_id, truck.driver_name,
            truck.vehicle_id, truck.vehicle_contractor_id, truck.is_close, truck.is_go,
            job.source_type, job.receive_id, job.pickup_status
     FROM tm_trucks truck
     INNER JOIN tm_pickup_jobs job ON job.truck_load_id = truck.id AND job.driver_id = truck.user_truck_id
     WHERE truck.id = ? AND truck.user_truck_id = ? AND truck.status = 'PICKUP_TRUCK'
       AND COALESCE(truck.is_deleted, 'N') = 'N'
     LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
    [truckId, driverId],
  );
  if (!truck) throw errorWithStatus("ไม่พบใบรถเข้ารับของคุณ", 404);
  return truck;
}

export const getPickupTruckProducts = async (req, res) => {
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const driverId = toNumberOrNull(req.user?.id);
    if (!truckId || !driverId) throw errorWithStatus("ข้อมูลใบรถไม่ถูกต้อง", 400);
    const truck = await getOwnedPickup(db, truckId, driverId);
    const [pending] = await db.query(
      `SELECT product.serial_id, product.serial_no FROM tm_product_shippers product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       WHERE serial.source_type = ? AND serial.receive_business_id = ?
         AND COALESCE(serial.item_is_deleted, 'N') = 'N' AND product.assigned_warehouse_id = ?
       ORDER BY product.id`,
      [truck.source_type, truck.receive_id, truck.warehouse_id],
    );
    const [loaded] = await db.query(
      `SELECT product.serial_id, product.serial_no FROM tm_product_trucks product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       WHERE product.truck_load_id = ? AND product.status IN ('LOADED', 'PICKUP') ORDER BY product.id DESC`,
      [truckId],
    );
    return res.json({ success: true, data: pending, loaded });
  } catch (error) {
    console.error("getPickupTruckProducts error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถโหลดรายการสินค้าได้" });
  }
};

export const loadPickupTruckProduct = async (req, res) => {
  let connection;
  let started = false;
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const driverId = toNumberOrNull(req.user?.id);
    const serialNo = cleanText(req.body?.serial_no);
    if (!truckId || !driverId || !serialNo) throw errorWithStatus("ข้อมูลใบรถหรือ Serial No ไม่ถูกต้อง", 400);
    connection = await db.getConnection();
    await connection.beginTransaction();
    started = true;
    const truck = await getOwnedPickup(connection, truckId, driverId, true);
    if (truck.is_close === "Y" || truck.is_go === "Y" || truck.pickup_status !== "ACCEPTED") throw errorWithStatus("งานเข้ารับนี้ปิดแล้ว", 409);
    const [[product]] = await connection.query(
      `SELECT product.* FROM tm_product_shippers product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       WHERE product.serial_no = ? AND serial.source_type = ? AND serial.receive_business_id = ?
         AND COALESCE(serial.item_is_deleted, 'N') = 'N' AND product.assigned_warehouse_id = ?
       LIMIT 1 FOR UPDATE`,
      [serialNo, truck.source_type, truck.receive_id, truck.warehouse_id],
    );
    if (!product) throw errorWithStatus("ไม่พบ Serial No ที่รอเข้ารับในบิลนี้", 404);
    const [[existing]] = await connection.query(
      "SELECT id FROM tm_product_trucks WHERE serial_id = ? AND status IN ('LOADED', 'IN_TRANSIT', 'PICKUP') LIMIT 1 FOR UPDATE",
      [product.serial_id],
    );
    if (existing) throw errorWithStatus("Serial No นี้อยู่บนรถแล้ว", 409);
    const now = new Date();
    const [loaded] = await connection.query(
      `INSERT INTO tm_product_trucks (serial_id, serial_no, created_by, user_truck_id, driver_name, truck_id, status, truck_load_id, route_id, created_date)
       VALUES (?, ?, ?, ?, ?, ?, 'LOADED', ?, ?, ?)`,
      [
        product.serial_id,
        product.serial_no,
        driverId,
        driverId,
        truck.driver_name,
        truck.vehicle_id ?? truck.vehicle_contractor_id,
        truckId,
        product.pickup_route_id,
        now,
      ],
    );
    await connection.query("INSERT INTO tm_truck_details (truck_load_id, serial_id, serial_no, create_date, is_receive) VALUES (?, ?, ?, ?, 'N')", [
      truckId,
      product.serial_id,
      product.serial_no,
      now,
    ]);
    await insertProductTruckLog(connection, {
      product_truck_id: loaded.insertId,
      serial_id: product.serial_id,
      serial_no: product.serial_no,
      event_type: "LOAD_PU",
      created_by: driverId,
      user_truck_id: driverId,
      driver_name: truck.driver_name,
      truck_id: truck.vehicle_id ?? truck.vehicle_contractor_id,
      status: "LOADED",
      truck_load_id: truckId,
      parcel_to_warehouse_id: product.to_warehouse_id,
      truck_to_warehouse_id: truck.warehouse_id,
      parcel_route_id: product.pickup_route_id,
      truck_route_id: truck.route_id,
      created_date: now,
    });
    const [removed] = await connection.query("DELETE FROM tm_product_shippers WHERE id = ?", [product.id]);
    if (removed.affectedRows !== 1) throw errorWithStatus("ไม่สามารถย้ายสินค้าได้", 409);
    await syncTruckBoxCount(connection, truckId);
    await connection.commit();
    started = false;
    return res.status(201).json({ success: true, message: `ยิง SN ${product.serial_no} ขึ้นรถสำเร็จ` });
  } catch (error) {
    if (connection && started) await connection.rollback();
    console.error("loadPickupTruckProduct error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถยิงสินค้าขึ้นรถได้" });
  } finally {
    connection?.release();
  }
};

export const unloadPickupTruckProduct = async (req, res) => {
  let connection;
  let started = false;
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const driverId = toNumberOrNull(req.user?.id);
    const serialNo = cleanText(req.body?.serial_no);
    if (!truckId || !driverId || !serialNo) throw errorWithStatus("ข้อมูลใบรถหรือ Serial No ไม่ถูกต้อง", 400);
    connection = await db.getConnection();
    await connection.beginTransaction();
    started = true;
    const truck = await getOwnedPickup(connection, truckId, driverId, true);
    if (truck.is_close === "Y" || truck.is_go === "Y" || truck.pickup_status !== "ACCEPTED") throw errorWithStatus("งานเข้ารับนี้ปิดแล้ว", 409);
    const billTable = truck.source_type === "WEB" ? "tm_receives" : "tm_receive_import_head";
    const [[product]] = await connection.query(
      `SELECT product.id, product.serial_id, product.serial_no,
              serial.customer_id, serial.shipper_id, product.route_id AS pickup_route_id,
              serial.to_warehouse_id,
              CASE WHEN bill.is_pickup_customer = 'Y' THEN 'CUSTOMER'
                   WHEN bill.is_pickup_shipper = 'Y' THEN 'SHIPPER' ELSE NULL END AS pickup_type
       FROM tm_product_trucks product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       INNER JOIN ${billTable} bill ON bill.receive_id = serial.receive_business_id
       WHERE product.truck_load_id = ? AND product.serial_no = ? AND product.status = 'LOADED'
         AND serial.source_type = ? AND serial.receive_business_id = ?
       LIMIT 1 FOR UPDATE`,
      [truckId, serialNo, truck.source_type, truck.receive_id],
    );
    if (!product) throw errorWithStatus("ไม่พบ Serial No ที่สามารถนำออกจากใบรถได้", 404);
    await connection.query(
      `INSERT INTO tm_product_shippers (serial_id, serial_no, customer_id, shipper_id, pickup_route_id, assigned_warehouse_id, to_warehouse_id, pickup_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        product.serial_id,
        product.serial_no,
        product.customer_id,
        product.shipper_id,
        product.pickup_route_id,
        truck.warehouse_id,
        product.to_warehouse_id,
        product.pickup_type,
      ],
    );
    await connection.query("DELETE FROM tm_truck_details WHERE truck_load_id = ? AND serial_id = ? AND serial_no = ?", [
      truckId,
      product.serial_id,
      product.serial_no,
    ]);
    await connection.query("DELETE FROM tm_product_trucks WHERE id = ?", [product.id]);
    await syncTruckBoxCount(connection, truckId);
    await connection.commit();
    started = false;
    return res.json({ success: true, message: `นำ SN ${product.serial_no} ออกจากรถสำเร็จ` });
  } catch (error) {
    if (connection && started) await connection.rollback();
    console.error("unloadPickupTruckProduct error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถนำสินค้าออกจากรถได้" });
  } finally {
    connection?.release();
  }
};
