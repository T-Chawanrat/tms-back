import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import db from "../../config/db.js";
import { toNumberOrNull } from "../../utils/input.js";
import { parseLocation } from "../../utils/location.js";
import { saveDriverProductTransactionFromLast } from "../../services/driver/driver.product-transaction.js";

const uploadsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../uploads");
const fail = (message, status) => Object.assign(new Error(message), { status });

export const closePickupTruck = async (req, res) => {
  let connection;
  let started = false;
  let filePath;
  let lockName;
  let locked = false;
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    const driverId = toNumberOrNull(req.user?.id);
    const photo = req.file;
    if (!truckId || !driverId) throw fail("ข้อมูลใบรถไม่ถูกต้อง", 400);
    if (!photo?.storedName) throw fail("กรุณาถ่ายรูปปิดบรรทุก", 400);
    const location = parseLocation({ latitude: req.body.latitude, longitude: req.body.longitude, accuracy: req.body.accuracy_m });
    connection = await db.getConnection();
    await connection.beginTransaction();
    started = true;
    const [[truck]] = await connection.query(
      `SELECT truck.id, truck.warehouse_id, truck.is_close, truck.is_go, job.pickup_status, job.source_type, job.receive_id
       FROM tm_trucks truck INNER JOIN tm_pickup_jobs job ON job.truck_load_id = truck.id AND job.driver_id = truck.user_truck_id
       WHERE truck.id = ? AND truck.user_truck_id = ? AND truck.status = 'PICKUP_TRUCK' AND COALESCE(truck.is_deleted, 'N') = 'N'
       LIMIT 1 FOR UPDATE`,
      [truckId, driverId],
    );
    if (!truck) throw fail("ไม่พบใบรถเข้ารับของคุณ", 404);
    if (truck.is_close === "Y" || truck.is_go === "Y" || truck.pickup_status !== "ACCEPTED") throw fail("ใบรถเข้ารับนี้ปิดแล้ว", 409);
    const [[pending]] = await connection.query(
      `SELECT COUNT(*) AS total FROM tm_product_shippers product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       INNER JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       WHERE serial.source_type = ? AND serial.receive_business_id = ? AND product.assigned_warehouse_id = ?
         AND COALESCE(serial.item_is_deleted, 'N') = 'N'`,
      [truck.source_type, truck.receive_id, truck.warehouse_id],
    );
    if (Number(pending.total) > 0) throw fail("ยังมีสินค้าที่รอเข้ารับ ยังไม่รองรับการปิดบรรทุกบางส่วน", 409);
    const [products] = await connection.query(
      `SELECT product.id, product.serial_id, product.serial_no, product.user_truck_id, product.driver_name, product.truck_id, product.route_id
       FROM tm_product_trucks product
       INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       WHERE product.truck_load_id = ? AND product.status = 'LOADED' FOR UPDATE`,
      [truckId],
    );
    if (!products.length) throw fail("ใบรถเข้ารับยังไม่มี Serial No", 409);
    const [[loadedCount]] = await connection.query("SELECT COUNT(*) AS total FROM tm_product_trucks WHERE truck_load_id = ? AND status = 'LOADED'", [
      truckId,
    ]);
    if (Number(loadedCount.total) !== products.length) throw fail("มีสินค้าบนรถที่ไม่อยู่ในสถานะ active กรุณาตรวจสอบ", 409);
    for (const product of products) {
      const [last] = await connection.query("SELECT id FROM tm_product_transactions_last WHERE serial_id = ? AND serial_no = ? FOR UPDATE", [
        product.serial_id,
        product.serial_no,
      ]);
      if (last.length !== 1) throw fail(`ไม่พบสถานะล่าสุดหรือพบข้อมูลซ้ำของ ${product.serial_no}`, 409);
    }
    const [[clock]] = await connection.query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+07:00'), '%y%m%d') AS date_code");
    lockName = `pickup_closed_code_${clock.date_code}`;
    const [[lock]] = await connection.query("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (Number(lock?.acquired) !== 1) throw fail("ไม่สามารถสร้างเลขใบรถได้ กรุณาลองใหม่", 409);
    locked = true;
    const prefix = `PU-${clock.date_code}-`;
    const [[running]] = await connection.query(
      "SELECT COALESCE(MAX(CAST(RIGHT(truck_code, 4) AS UNSIGNED)), 0) AS last_no FROM tm_trucks WHERE truck_code LIKE ? AND CHAR_LENGTH(truck_code) = 14",
      [`${prefix}%`],
    );
    const next = Number(running.last_no) + 1;
    if (next > 9999) throw fail("เลขใบรถเต็มแล้ว", 409);
    const truckCode = `${prefix}${String(next).padStart(4, "0")}`;
    const relativeDirectory = path.posix.join("truck-closes", truckCode.replaceAll("-", ""));
    const directory = path.join(uploadsDirectory, ...relativeDirectory.split("/"));
    const absolutePath = path.join(directory, photo.storedName);
    await fs.mkdir(directory, { recursive: true });
    filePath = absolutePath;
    await fs.writeFile(absolutePath, photo.buffer);
    const url = `/uploads/${relativeDirectory}/${photo.storedName}`;
    const now = new Date();
    await connection.query(
      `INSERT INTO tm_truck_close_media (truck_load_id, file_name, file_path, mime_type, file_size, latitude, longitude, accuracy_m, created_by, created_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [truckId, photo.storedName, url, photo.mimetype, photo.size, location.latitude, location.longitude, location.accuracy, driverId, now],
    );
    await connection.query(
      "UPDATE tm_trucks SET truck_code = ?, close_by = ?, close_datetime = ?, go_by = ?, go_datetime = ?, is_close = 'Y', is_go = 'Y' WHERE id = ?",
      [truckCode, driverId, now, driverId, now, truckId],
    );
    await connection.query("UPDATE tm_product_trucks SET status = 'PICKUP' WHERE truck_load_id = ? AND status = 'LOADED'", [truckId]);
    for (const product of products) {
      await connection.query(
        `INSERT INTO logs_product_trucks (product_truck_id, serial_id, serial_no, event_type, created_by, user_truck_id, driver_name, truck_id, status, truck_load_id, truck_to_warehouse_id, parcel_route_id, created_date) VALUES (?, ?, ?, 'PICKUP', ?, ?, ?, ?, 'PICKUP', ?, ?, ?, ?)`,
        [
          product.id,
          product.serial_id,
          product.serial_no,
          driverId,
          product.user_truck_id,
          product.driver_name,
          product.truck_id,
          truckId,
          truck.warehouse_id,
          product.route_id,
          now,
        ],
      );
      for (const [statusId, statusMessage] of [
        [8, "ปิดบรรทุก"],
        [7, "จัดพัสดุขึ้นรถ"],
      ]) {
        await saveDriverProductTransactionFromLast({
          connection,
          serialId: product.serial_id,
          serialNo: product.serial_no,
          statusId,
          statusMessage,
          warehouseId: truck.warehouse_id,
          driverId,
          now,
        });
      }
    }
    await connection.commit();
    started = false;
    return res.json({ success: true, message: "ปิดบรรทุกสำเร็จ", data: { truck_code: truckCode, file_path: url } });
  } catch (error) {
    if (connection && started) await connection.rollback();
    if (filePath) await fs.unlink(filePath).catch(() => undefined);
    console.error("closePickupTruck error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถปิดบรรทุกได้" });
  } finally {
    if (connection && locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => undefined);
    connection?.release();
  }
};
