import db from "../../config/db.js";
import { toNumberOrNull, cleanText } from "../../utils/input.js";
import { insertProductTruckLog } from "../../services/product-log.js";
import { syncTruckBoxCount } from "../../utils/truck.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
async function owned(conn, truckId, driverId, lock = false) {
  const [[truck]] = await conn.query(
    `SELECT * FROM tm_trucks WHERE id=? AND user_truck_id=? AND status='RETURN_TRUCK' AND COALESCE(is_deleted,'N')='N' ${lock ? "FOR UPDATE" : ""}`,
    [truckId, driverId],
  );
  if (!truck) throw fail("ไม่พบใบรถรับคืนของคุณ", 404);
  return truck;
}
export async function getReturnTruck(req, res) {
  try {
    const truck = await owned(db, toNumberOrNull(req.params.truckId), toNumberOrNull(req.user?.id));
    const [[vehicle]] = await db.query(`SELECT license_plate FROM mm_vehicles WHERE id=?`, [truck.vehicle_id]);
    return res.json({ success: true, data: { ...truck, license_plate: vehicle?.license_plate || null } });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.status ? e.message : "ไม่สามารถโหลดใบรถรับคืนได้" });
  }
}
export async function getReturnTruckProducts(req, res) {
  try {
    const truckId = toNumberOrNull(req.params.truckId);
    await owned(db, truckId, toNumberOrNull(req.user?.id));
    const [pending] = await db.query(
      `SELECT d.serial_id,d.serial_no FROM tm_return_jobs j JOIN tm_return_job_details d ON d.return_job_id=j.id JOIN tm_product_actived a ON a.serial_id=d.serial_id AND a.serial_no=d.serial_no WHERE j.truck_load_id=? AND NOT EXISTS (SELECT 1 FROM tm_product_trucks p WHERE p.serial_id=d.serial_id AND p.serial_no=d.serial_no) ORDER BY d.id`,
      [truckId],
    );
    const [loaded] = await db.query(
      `SELECT serial_id,serial_no FROM tm_product_trucks WHERE truck_load_id=? AND status IN ('LOADED','PICKUP') ORDER BY id DESC`,
      [truckId],
    );
    return res.json({ success: true, data: pending, loaded });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.status ? e.message : "ไม่สามารถโหลดรายการรับคืนได้" });
  }
}
export async function changeReturnTruckProduct(req, res) {
  let conn;
  try {
    const truckId = toNumberOrNull(req.params.truckId),
      driverId = toNumberOrNull(req.user?.id);
    const values = Array.isArray(req.body?.serial_nos) ? req.body.serial_nos : [req.body?.serial_no];
    const serialNos = values.map((v) => cleanText(v));
    if (!truckId || !driverId || !serialNos.length || serialNos.some((s) => !s) || new Set(serialNos).size !== serialNos.length)
      throw fail("ข้อมูล SN ไม่ถูกต้อง");
    const unload = req.path.endsWith("/unload-product");
    conn = await db.getConnection();
    await conn.beginTransaction();
    const truck = await owned(conn, truckId, driverId, true);
    if (truck.is_close === "Y" || truck.is_go === "Y") throw fail("ใบรถปิดบรรทุกแล้ว", 409);
    for (const serialNo of [...serialNos].sort()) {
      const [[item]] = await conn.query(
        `SELECT d.serial_id,d.serial_no,rs.to_warehouse_id,rs.route_id FROM tm_return_jobs j JOIN tm_return_job_details d ON d.return_job_id=j.id JOIN tm_product_actived a ON a.serial_id=d.serial_id AND a.serial_no=d.serial_no JOIN tm_receive_serials rs ON rs.serial_id=d.serial_id AND rs.serial_no=d.serial_no WHERE j.truck_load_id=? AND j.driver_id=? AND d.serial_no=? FOR UPDATE`,
        [truckId, driverId, serialNo],
      );
      if (!item) throw fail(`SN ${serialNo} ไม่อยู่ในงานรับคืนนี้`, 404);
      const [[existing]] = await conn.query("SELECT id,truck_load_id,status FROM tm_product_trucks WHERE serial_id=? AND serial_no=? FOR UPDATE", [
        item.serial_id,
        item.serial_no,
      ]);
      if (unload) {
        if (!existing || existing.truck_load_id !== truckId || existing.status !== "LOADED") throw fail(`SN ${serialNo} ไม่ได้อยู่บนใบรถนี้`, 409);
        await insertProductTruckLog(conn, {
          product_truck_id: existing.id,
          serial_id: item.serial_id,
          serial_no: item.serial_no,
          event_type: "UNLOAD_RO",
          created_by: driverId,
          user_truck_id: driverId,
          driver_name: truck.driver_name,
          truck_id: truck.vehicle_id ?? truck.vehicle_contractor_id,
          status: "LOADED",
          truck_load_id: truckId,
          created_date: new Date(),
        });
        await conn.query("DELETE FROM tm_truck_details WHERE truck_load_id=? AND serial_id=? AND serial_no=?", [
          truckId,
          item.serial_id,
          item.serial_no,
        ]);
        await conn.query("DELETE FROM tm_product_trucks WHERE id=?", [existing.id]);
      } else {
        if (existing) throw fail(`SN ${serialNo} อยู่บนรถแล้ว`, 409);
        const now = new Date();
        const [p] = await conn.query(
          "INSERT INTO tm_product_trucks (serial_id,serial_no,created_by,user_truck_id,driver_name,truck_id,status,truck_load_id,route_id,created_date) VALUES (?,?,?,?,?,?,'LOADED',?,?,?)",
          [
            item.serial_id,
            item.serial_no,
            driverId,
            driverId,
            truck.driver_name,
            truck.vehicle_id ?? truck.vehicle_contractor_id,
            truckId,
            item.route_id,
            now,
          ],
        );
        await conn.query("INSERT INTO tm_truck_details (truck_load_id,serial_id,serial_no,create_date,is_receive) VALUES (?,?,?,?,'N')", [
          truckId,
          item.serial_id,
          item.serial_no,
          now,
        ]);
        await insertProductTruckLog(conn, {
          product_truck_id: p.insertId,
          serial_id: item.serial_id,
          serial_no: item.serial_no,
          event_type: "LOAD_RO",
          created_by: driverId,
          user_truck_id: driverId,
          driver_name: truck.driver_name,
          truck_id: truck.vehicle_id ?? truck.vehicle_contractor_id,
          status: "LOADED",
          truck_load_id: truckId,
          parcel_to_warehouse_id: item.to_warehouse_id,
          truck_to_warehouse_id: truck.warehouse_id,
          created_date: now,
        });
      }
    }
    await syncTruckBoxCount(conn, truckId);
    await conn.commit();
    return res.json({ success: true, message: unload ? "นำสินค้าออกจากใบรถแล้ว" : "ยิงสินค้าขึ้นรถแล้ว" });
  } catch (e) {
    await conn?.rollback();
    console.error("return truck scan:", e);
    return res.status(e.status || 500).json({ success: false, message: e.status ? e.message : "ไม่สามารถบันทึกรายการได้" });
  } finally {
    conn?.release();
  }
}
