import db from "../../config/db.js";
import { syncTruckBoxCount } from "../../utils/truck.js";
import { logPickupEvent } from "../pickup-log.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export async function acceptPickupJobs({ driverId, warehouseId, vehicleId, pickupType, pickupId, routeId }) {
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
    const [[driver]] = await connection.query(
      "SELECT id, first_name, last_name, COALESCE(employment_type, 'EMPLOYEE') AS employment_type, warehouse_id FROM um_users WHERE id = ? AND role_id = 7 AND is_active = 1 FOR UPDATE",
      [driverId],
    );
    if (!driver || Number(driver.warehouse_id) !== Number(warehouseId)) throw fail("ไม่พบข้อมูลคนขับหรือคลังสังกัด", 403);
    const contractor = driver.employment_type === "CONTRACTOR";
    const [vehicles] = await connection.query(
      contractor
        ? "SELECT id FROM mm_vehicles_contractor WHERE user_truck_id = ? AND is_deleted = 'N' ORDER BY id LIMIT 2 FOR UPDATE"
        : "SELECT id FROM mm_vehicles WHERE id = ? AND warehouse_id = ? AND status = 'ACTIVE' AND is_deleted = 'N' FOR UPDATE",
      contractor ? [driverId] : [vehicleId, warehouseId],
    );
    if (vehicles.length !== 1) throw fail("ไม่พบรถที่เลือกหรือรถไม่พร้อมใช้งาน", 409);
    const [[last]] = await connection.query(
      "SELECT COALESCE(MAX(CAST(RIGHT(truck_code, 4) AS UNSIGNED)), 0) AS last_no FROM tm_trucks WHERE truck_code LIKE ? AND CHAR_LENGTH(truck_code) = 11",
      [`${date}-%`],
    );
    const [products] = await connection.query(
      `SELECT product.serial_id, product.serial_no FROM tm_product_shippers product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       WHERE product.assigned_warehouse_id = ? AND product.pickup_type = ?
         AND product.${pickupType === "CUSTOMER" ? "customer_id" : "shipper_id"} = ?
         AND ${routeId === null ? "product.pickup_route_id IS NULL" : "product.pickup_route_id = ?"}
         AND NULLIF(TRIM(product.serial_no), '') IS NOT NULL AND COALESCE(serial.item_is_deleted, 'N') = 'N'
       ORDER BY product.serial_id FOR UPDATE`,
      [warehouseId, pickupType, pickupId, ...(routeId === null ? [] : [routeId])],
    );
    if (!products.length) throw fail("ไม่พบสินค้าในจุดรับและสายรถนี้", 409);
    const [reserved] = await connection.query(
      `SELECT detail.serial_id, detail.serial_no FROM tm_pickup_job_details detail
       INNER JOIN tm_pickup_jobs job ON job.id = detail.pickup_job_id
       INNER JOIN tm_trucks truck ON truck.id = job.truck_load_id
       WHERE detail.serial_id IN (?) AND job.pickup_status = 'ACCEPTED' AND truck.status = 'PICKUP_TRUCK'
         AND COALESCE(truck.is_deleted, 'N') = 'N'
         AND COALESCE(truck.is_close, 'N') = 'N' AND COALESCE(truck.is_go, 'N') = 'N' FOR UPDATE`,
      [products.map((product) => product.serial_id)],
    );
    const reservedKeys = new Set(reserved.map((product) => JSON.stringify([product.serial_id, product.serial_no])));
    const available = products.filter((product) => !reservedKeys.has(JSON.stringify([product.serial_id, product.serial_no])));
    if (!available.length) throw fail("สินค้าในจุดรับนี้มีคนรับงานแล้ว", 409);
    const sequence = Number(last.last_no) + 1;
    if (sequence > 9999) throw fail("เลขใบรถเต็มแล้ว", 409);
    const truckCode = `${date}-${String(sequence).padStart(4, "0")}`;
    const [truck] = await connection.query(
      `INSERT INTO tm_trucks (truck_code, create_date, created_by, user_truck_id, driver_type, driver_name, vehicle_id, vehicle_contractor_id, status, warehouse_id, route_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PICKUP_TRUCK', ?, ?)`,
      [
        truckCode,
        now,
        driverId,
        driverId,
        contractor ? "CONTRACTOR" : "EMPLOYEE",
        [driver.first_name, driver.last_name].filter(Boolean).join(" ") || null,
        contractor ? null : vehicles[0].id,
        contractor ? vehicles[0].id : null,
        warehouseId,
        routeId,
      ],
    );
    const [job] = await connection.query(
      "INSERT INTO tm_pickup_jobs (driver_id, truck_load_id, pickup_status, pickup_type, customer_id, shipper_id, accepted_at, updated_at) VALUES (?, ?, 'ACCEPTED', ?, ?, ?, ?, ?)",
      [driverId, truck.insertId, pickupType, pickupType === "CUSTOMER" ? pickupId : null, pickupType === "SHIPPER" ? pickupId : null, now, now],
    );
    await connection.query("INSERT INTO tm_pickup_job_details (pickup_job_id, serial_id, serial_no) VALUES ?", [
      available.map((product) => [job.insertId, product.serial_id, product.serial_no]),
    ]);
    await syncTruckBoxCount(connection, truck.insertId);
    await logPickupEvent(connection, { truckLoadId: truck.insertId, warehouseId, eventType: "ACCEPTED", actorId: driverId, note: `SN รับงาน ${available.length} รายการ`, now });
    await connection.commit();
    started = false;
    return { truck_load_id: truck.insertId, truck_code: truckCode };
  } catch (error) {
    if (started) await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") throw fail("บิลหรือเลขใบรถถูกใช้งานแล้ว กรุณาโหลดใหม่", 409);
    throw error;
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]);
    connection.release();
  }
}
