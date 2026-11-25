import db from "../../config/db.js";
import { syncTruckBoxCount } from "../../utils/truck.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export async function acceptPickupJobs({ driverId, warehouseId, vehicleId, bills, routeId }) {
  const connection = await db.getConnection();
  let locked = false;
  let started = false;
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "2-digit", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (name) => parts.find((item) => item.type === name)?.value || "";
  const date = `${part("year")}${part("month")}${part("day")}`;
  const lockName = `pickup_truck_code_${date}`;
  try {
    const [[lock]] = await connection.query("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (Number(lock?.acquired) !== 1) throw fail("ไม่สามารถสร้างเลขใบรถได้ กรุณาลองใหม่", 409);
    locked = true;
    await connection.beginTransaction();
    started = true;
    const [[driver]] = await connection.query("SELECT id, first_name, last_name, COALESCE(employment_type, 'EMPLOYEE') AS employment_type, warehouse_id FROM um_users WHERE id = ? AND role_id = 7 AND is_active = 1 FOR UPDATE", [driverId]);
    if (!driver || Number(driver.warehouse_id) !== Number(warehouseId)) throw fail("ไม่พบข้อมูลคนขับหรือคลังสังกัด", 403);
    const contractor = driver.employment_type === "CONTRACTOR";
    const [vehicles] = await connection.query(contractor
      ? "SELECT id FROM mm_vehicles_contractor WHERE user_truck_id = ? AND is_deleted = 'N' ORDER BY id LIMIT 2 FOR UPDATE"
      : "SELECT id FROM mm_vehicles WHERE id = ? AND warehouse_id = ? AND status = 'ACTIVE' AND is_deleted = 'N' FOR UPDATE", contractor ? [driverId] : [vehicleId, warehouseId]);
    if (vehicles.length !== 1) throw fail("ไม่พบรถที่เลือกหรือรถไม่พร้อมใช้งาน", 409);
    const [[last]] = await connection.query("SELECT COALESCE(MAX(CAST(RIGHT(truck_code, 4) AS UNSIGNED)), 0) AS last_no FROM tm_trucks WHERE truck_code LIKE ? AND CHAR_LENGTH(truck_code) = 11", [`${date}-%`]);
    let sequence = Number(last.last_no);
    const created = [];
    for (const bill of [...bills].sort((a, b) => a.source_type.localeCompare(b.source_type) || a.receive_id - b.receive_id)) {
      const table = bill.source_type === "WEB" ? "tm_receives" : "tm_receive_import_head";
      const [[head]] = await connection.query(`SELECT receive_id, receive_code FROM ${table} WHERE receive_id = ? AND (is_pickup_customer = 'Y' OR is_pickup_shipper = 'Y') FOR UPDATE`, [bill.receive_id]);
      if (!head) throw fail("ไม่พบบิลเข้ารับ", 404);
      const [[product]] = await connection.query(`SELECT 1 AS found FROM tm_receive_serials serial JOIN tm_product_shippers product ON product.serial_id = serial.serial_id AND product.serial_no = serial.serial_no WHERE serial.source_type = ? AND serial.receive_business_id = ? AND product.assigned_warehouse_id = ? AND ${routeId === null ? "product.pickup_route_id IS NULL" : "product.pickup_route_id = ?"} AND COALESCE(serial.item_is_deleted, 'N') = 'N' LIMIT 1`, [bill.source_type, bill.receive_id, warehouseId, ...(routeId === null ? [] : [routeId])]);
      if (!product) throw fail(`ไม่พบสินค้า ${head.receive_code} ในสายรถและคลังนี้`, 409);
      const [[existing]] = await connection.query("SELECT id FROM tm_pickup_jobs WHERE source_type = ? AND receive_id = ? AND pickup_status = 'ACCEPTED' LIMIT 1", [bill.source_type, bill.receive_id]);
      if (existing) throw fail(`บิล ${head.receive_code} มีคนรับงานแล้ว`, 409);
      if (++sequence > 9999) throw fail("เลขใบรถเต็มแล้ว", 409);
      const truckCode = `${date}-${String(sequence).padStart(4, "0")}`;
      const [truck] = await connection.query(`INSERT INTO tm_trucks (truck_code, create_date, created_by, user_truck_id, driver_type, driver_name, vehicle_id, vehicle_contractor_id, status, warehouse_id, route_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PICKUP_TRUCK', ?, ?)`, [truckCode, now, driverId, driverId, contractor ? "CONTRACTOR" : "EMPLOYEE", [driver.first_name, driver.last_name].filter(Boolean).join(" ") || null, contractor ? null : vehicles[0].id, contractor ? vehicles[0].id : null, warehouseId, routeId]);
      await connection.query("INSERT INTO tm_pickup_jobs (source_type, receive_id, driver_id, truck_load_id, pickup_status) VALUES (?, ?, ?, ?, 'ACCEPTED')", [bill.source_type, bill.receive_id, driverId, truck.insertId]);
      await connection.query("INSERT INTO logs_pickup (source_type, receive_id, receive_code, truck_load_id, driver_id, warehouse_id, event_type, created_by) VALUES (?, ?, ?, ?, ?, ?, 'ACCEPTED', ?)", [bill.source_type, bill.receive_id, head.receive_code, truck.insertId, driverId, warehouseId, driverId]);
      await syncTruckBoxCount(connection, truck.insertId);
      created.push({ receive_code: head.receive_code, truck_load_id: truck.insertId, truck_code: truckCode });
    }
    await connection.commit();
    started = false;
    return created;
  } catch (error) {
    if (started) await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") throw fail("บิลหรือเลขใบรถถูกใช้งานแล้ว กรุณาโหลดใหม่", 409);
    throw error;
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]);
    connection.release();
  }
}
