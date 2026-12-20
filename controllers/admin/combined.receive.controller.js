import { randomUUID } from "node:crypto";
import db from "../../config/db.js";
import { conflict, receiveBatch } from "../../services/combined-receive.js";
import { emitPickupReceiveUpdated } from "../../services/realtime/socket.js";
import { buildTruckVehicleSql } from "../../utils/truck.js";

const vehicle = buildTruckVehicleSql();
const draftScope = `created_by = ? AND now_warehouse_id = ?
  AND action_type IN ('PICKUP_RECEIVE','DRIVER_RECEIVE')`;

export async function authorizeCombined(req, res, next) {
  try {
    const [roles] = await db.query(
      `SELECT p.permission_code FROM um_users u
       JOIN um_permissions p ON p.permission_code IN ('PICKUP_RECEIVE','WAREHOUSE_RECEIVE')
       LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
       LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
       WHERE u.id = ? AND (u.role_id = 1 OR COALESCE(up.is_allowed, rp.permission_id IS NOT NULL) = 1)`,
      [req.user.id],
    );
    if (new Set(roles.map((r) => r.permission_code)).size !== 2) {
      return res.status(403).json({ message: "ไม่มีสิทธิ์รับสินค้าจากรถทั้งสองประเภท" });
    }
    next();
  } catch (error) {
    next(error);
  }
}

// Use the same eligibility rules for listing, scanning and locked confirmation.
async function eligible(conn, warehouse, serials) {
  const [rows] = await conn.query(
    `SELECT p.id product_id, p.serial_id, p.serial_no, p.truck_load_id, p.status, p.truck_id,
        t.truck_code, t.status kind, t.user_truck_id driver_id, t.route_id truck_route_id,
        COALESCE(NULLIF(p.driver_name,''), NULLIF(t.driver_name,''), CONCAT_WS(' ',u.first_name,u.last_name)) driver_name,
        IF(p.status='PICKUP','pickup','driver') source,
        IF(p.status='PICKUP',r.route_id,p.route_id) route_id,
        IF(p.status='PICKUP',NULL,p.resend_date) resend_date,
        IF(p.status='PICKUP',t.warehouse_id,t.to_warehouse_id) truck_destination,
        r.to_warehouse_id, r.receive_code, r.is_returned, d.id return_id, d.return_type,
        ${vehicle.licensePlate} plate, ${vehicle.licensePlateProvinceId} province_id
     FROM tm_product_trucks p
     JOIN tm_trucks t ON t.id = p.truck_load_id
     JOIN tm_product_actived a ON a.serial_id = p.serial_id AND a.serial_no = p.serial_no
     JOIN tm_receive_serials r ON r.serial_id = p.serial_id AND r.serial_no = p.serial_no
     LEFT JOIN um_users u ON u.id = t.user_truck_id
     LEFT JOIN mm_vehicles vehicle ON vehicle.id = p.truck_id
     LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = t.vehicle_contractor_id
     LEFT JOIN tm_driver_return_items d ON p.status='IN_TRANSIT' AND d.driver_id = t.user_truck_id
       AND d.serial_id = p.serial_id AND d.serial_no = p.serial_no
       AND d.return_status='PENDING' AND d.return_type IN ('FAILED_DELIVERY','DOCUMENT')
     LEFT JOIN tm_product_warehouses w ON w.serial_no = p.serial_no
     WHERE w.id IS NULL AND t.is_close='Y' AND t.is_go='Y' AND COALESCE(t.is_deleted,'N')='N'
       AND COALESCE(t.is_completed,'N') <> 'Y'
       AND ((p.status='PICKUP' AND t.status IN ('PICKUP_TRUCK','RETURN_TRUCK') AND t.warehouse_id=?)
         OR (p.status='IN_TRANSIT' AND t.status='DC_TRUCK' AND u.warehouse_id=? AND d.id IS NOT NULL))
       ${serials ? "AND p.serial_no IN (?) ORDER BY p.id FOR UPDATE" : "ORDER BY t.truck_code, p.id"}`,
    serials ? [warehouse, warehouse, serials] : [warehouse, warehouse],
  );
  return rows;
}

function display({ product_id, serial_id, serial_no, truck_load_id, truck_code, driver_name, source }) {
  return { product_id, serial_id, serial_no, truck_load_id, truck_code, driver_name, source };
}

async function drafts(conn, actor, warehouse, lock = false) {
  const [rows] = await conn.query(
    `SELECT id draft_id, serial_no, serial_id, source_product_truck_id product_id,
       source_truck_load_id truck_load_id, IF(action_type='PICKUP_RECEIVE','pickup','driver') source
     FROM tmp_product_warehouses WHERE ${draftScope} ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
    [actor, warehouse],
  );
  return rows;
}

function matches(row, draft) {
  return (
    row &&
    row.product_id === draft.product_id &&
    row.serial_id === draft.serial_id &&
    row.truck_load_id === draft.truck_load_id &&
    row.source === draft.source
  );
}

export async function listCombined(req, res) {
  const { id, warehouse_id } = req.user;
  const rows = await eligible(db, warehouse_id);
  const selected = await drafts(db, id, warehouse_id);
  const bySerial = new Map(rows.map((row) => [row.serial_no, row]));
  const reserved = new Set(selected.map((row) => row.serial_no));
  res.json({
    data: rows.filter((row) => !reserved.has(row.serial_no)).map(display),
    draft: selected.map((item) => {
      const row = bySerial.get(item.serial_no);
      return matches(row, item) ? { ...display(row), ...item } : { ...item, stale: true };
    }),
  });
}

export async function applyCombined(conn, { actor, warehouse, now }, body) {
  const { action, serial_no: serial, draft_ids: ids } = body;
  if (action === "CONFIRM") {
    const selected = await drafts(conn, actor, warehouse, true);
    if (!selected.length || !Array.isArray(ids) || ids.length !== selected.length || selected.some((item, index) => item.draft_id !== ids[index])) {
      conflict("รายการรอยืนยันเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง");
    }
    const rows = await eligible(
      conn,
      warehouse,
      selected.map((item) => item.serial_no),
    );
    const bySerial = new Map(rows.map((row) => [row.serial_no, row]));
    if (rows.length !== selected.length || selected.some((item) => !matches(bySerial.get(item.serial_no), item))) {
      conflict("สถานะสินค้าหรือใบรถเปลี่ยนแล้ว กรุณาตรวจสอบรายการ");
    }
    await receiveBatch(conn, rows, { actor, warehouse, now });
    const [deleted] = await conn.query(`DELETE FROM tmp_product_warehouses WHERE ${draftScope} AND id IN (?)`, [actor, warehouse, ids]);
    if (deleted.affectedRows !== rows.length) conflict("รายการรอยืนยันเปลี่ยนแล้ว");
    return { received: rows.length };
  }
  if (typeof serial !== "string" || !serial.trim() || serial.length > 255) conflict("SN ไม่ถูกต้อง");
  if (action === "REMOVE") {
    const [removed] = await conn.query(`DELETE FROM tmp_product_warehouses WHERE ${draftScope} AND serial_no = ? AND id = ?`, [
      actor,
      warehouse,
      serial,
      Number(body.draft_id),
    ]);
    if (removed.affectedRows !== 1) conflict("ไม่พบรายการรอยืนยัน");
    return { removed: true };
  }
  if (action !== "DRAFT") conflict("คำสั่งไม่ถูกต้อง");
  const rows = await eligible(conn, warehouse, [serial]);
  const row = rows[0];
  if (rows.length !== 1 || row.product_id !== body.product_id) conflict("SN ซ้ำหรือสถานะสินค้าเปลี่ยนแล้ว");
  const [inserted] = await conn.query(
    `INSERT INTO tmp_product_warehouses
      (tmp_batch_id, action_type, serial_id, serial_no, source_product_truck_id, source_truck_load_id,
       now_warehouse_id, to_warehouse_id, route_id, created_by, created_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      row.source === "pickup" ? "PICKUP_RECEIVE" : "DRIVER_RECEIVE",
      row.serial_id,
      row.serial_no,
      row.product_id,
      row.truck_load_id,
      warehouse,
      row.to_warehouse_id,
      row.route_id,
      actor,
      now,
    ],
  );
  return { ...display(row), draft_id: inserted.insertId };
}

export async function saveCombined(req, res) {
  const { id: actor, warehouse_id: warehouse } = req.user;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await applyCombined(conn, { actor, warehouse, now: new Date() }, req.body ?? {});
    await conn.commit();
    res.json(result);
  } catch (error) {
    await conn.rollback();
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "SN อยู่ในรายการรอยืนยันหรือในคลังแล้ว" });
    if (error.status === 409) return res.status(409).json({ message: error.message });
    console.error("saveCombined", error);
    return res.status(500).json({ message: "บันทึกรับสินค้าไม่สำเร็จ" });
  } finally {
    conn.release();
  }
  emitPickupReceiveUpdated(warehouse, actor);
}
