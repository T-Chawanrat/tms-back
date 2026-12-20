import { randomUUID } from "node:crypto";
import { conflict, recordTracking } from "./combined-receive.js";
import { insertProductTruckLog, insertProductWarehouseLog } from "./product-log.js";
import { buildTruckVehicleSql, completeTruckIfAllReceived, syncTruckBoxCount } from "../utils/truck.js";
import { deactivateContractorIfNoPendingTrucks } from "./driver/driver-contractor.js";

const vehicle = buildTruckVehicleSql();
const scope = "action_type='MOVE_UNLOAD' AND created_by=? AND now_warehouse_id=?";

async function lookup(db, serial, lock) {
  const [rows] = await db.query(
    `SELECT p.id product_id, p.serial_id, p.serial_no, p.status, p.truck_load_id, p.truck_id,
       COALESCE(p.route_id,r.route_id) route_id, p.resend_date, t.truck_code, t.status kind,
       t.is_close, t.warehouse_id origin, t.to_warehouse_id destination, t.route_id truck_route_id,
       COALESCE(t.user_truck_id,p.user_truck_id) driver_id,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ',u.first_name,u.last_name)),''),NULLIF(t.driver_name,''),p.driver_name) driver_name,
       ${vehicle.licensePlate} plate, ${vehicle.licensePlateProvinceId} province_id,
       r.receive_code, r.to_warehouse_id, r.is_returned, l.status_id, l.status_message,
       d.id return_id, d.return_type, wh.warehouse_name
     FROM tm_product_trucks p
     JOIN tm_trucks t ON t.id=p.truck_load_id
     JOIN tm_product_actived a ON a.serial_id=p.serial_id AND a.serial_no=p.serial_no
     JOIN tm_receive_serials r ON r.serial_id=p.serial_id AND r.serial_no=p.serial_no
     JOIN tm_product_transactions_last l ON l.serial_id=p.serial_id AND l.serial_no=p.serial_no
     LEFT JOIN um_users u ON u.id=COALESCE(t.user_truck_id,p.user_truck_id)
     LEFT JOIN mm_vehicles vehicle ON vehicle.id=COALESCE(p.truck_id,t.vehicle_id)
     LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id=t.vehicle_contractor_id
     LEFT JOIN mm_warehouses_to wh ON wh.warehouse_id=t.warehouse_id
     LEFT JOIN tm_driver_return_items d ON d.serial_id=p.serial_id AND d.serial_no=p.serial_no
       AND d.return_status='PENDING' AND d.driver_id=COALESCE(t.user_truck_id,p.user_truck_id)
     LEFT JOIN tm_product_warehouses w ON w.serial_no=p.serial_no
     LEFT JOIN tm_delivery_close dc ON dc.serial_id=p.serial_id AND dc.serial_no=p.serial_no AND dc.delivery_status='COMPLETED'
     WHERE p.serial_no IN (?) AND p.status IN ('LOADED','IN_TRANSIT','PICKUP')
       AND COALESCE(t.is_deleted,'N')='N' AND w.id IS NULL AND dc.serial_id IS NULL
       AND COALESCE(l.status_id,0) <> 18 ORDER BY p.id ${lock ? "FOR UPDATE" : ""}`,
    [serial],
  );
  return rows;
}

async function readDrafts(db, { actor, warehouse }, lock = false) {
  const [items] = await db.query(
    `SELECT id draft_id, serial_id, serial_no, source_product_truck_id product_id,
       source_truck_load_id truck_load_id, source_warehouse_id origin
     FROM tmp_product_warehouses WHERE ${scope} ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
    [actor, warehouse],
  );
  if (!items.length) return [];
  const rows = await lookup(db, items.map(item => item.serial_no), lock);
  const products = new Map();
  for (const row of rows) products.set(row.serial_no, products.has(row.serial_no) ? null : row);
  return items.map(item => {
    const row = products.get(item.serial_no);
    if (!row || row.product_id !== item.product_id || row.serial_id !== item.serial_id ||
        row.truck_load_id !== item.truck_load_id || row.origin !== item.origin) {
      return { ...item, stale: true };
    }
    return { ...row, draft_id: item.draft_id };
  });
}

function display(row) {
  const { draft_id, serial_no, truck_code, driver_id, driver_name, plate, kind, status, warehouse_name, stale } = row;
  const version = JSON.stringify([draft_id, driver_id, status, row.return_id, row.status_id, row.is_close, kind, plate]);
  return { draft_id, serial_no, truck_code, driver_name, plate, kind, status, warehouse_name, stale, version };
}

export async function getDrafts(db, context) {
  return (await readDrafts(db, context)).map(display);
}

async function unload(db, row, { actor, warehouse, now, reason, batch }) {
  const { serial_id, serial_no, truck_load_id, driver_id, driver_name, route_id, truck_route_id } = row;
  const [audit] = await db.query(
    `INSERT INTO logs_move_unload (batch_id, serial_id, serial_no, truck_load_id, truck_code, truck_status,
       product_status, previous_status_id, previous_status_message, previous_driver_id, previous_driver_name,
       previous_license_plate, from_warehouse_id, to_warehouse_id, reason, created_by, created_name, created_date)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,id,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ',first_name,last_name)),''),username),? FROM um_users WHERE id=?`,
    [batch, serial_id, serial_no, truck_load_id, row.truck_code, row.kind, row.status, row.status_id,
      row.status_message, driver_id, driver_name, row.plate, row.origin, warehouse, reason, now, actor],
  );
  if (audit.affectedRows !== 1) conflict("บันทึกผู้ดึงสินค้าไม่สำเร็จ");

  const closed = row.is_close === "Y";
  const [detail] = await db.query(
    `${closed ? "UPDATE tm_truck_details SET is_receive='Y', receive_by=?, receive_date=?" : "DELETE FROM tm_truck_details"}
     WHERE truck_load_id=? AND serial_id=? AND serial_no=? AND COALESCE(is_receive,'N')='N'`,
    [...(closed ? [actor, now] : []), truck_load_id, serial_id, serial_no],
  );
  if (detail.affectedRows !== 1) conflict(`ตรวจสอบใบรถของ SN ${serial_no}`);

  const [stock] = await db.query(
    `INSERT INTO tm_product_warehouses
       (serial_id,serial_no,now_warehouse_id,to_warehouse_id,route_id,resend_date,created_by,created_date)
     VALUES (?,?,?,?,?,?,?,?)`,
    [serial_id, serial_no, warehouse, row.to_warehouse_id, route_id, row.resend_date, actor, now],
  );
  const common = { serial_id, serial_no, created_by: actor, created_date: now, event_type: "MOVE_UNLOAD" };
  await insertProductWarehouseLog(db, {
    ...common, product_warehouse_id: stock.insertId, now_warehouse_id: warehouse, to_warehouse_id: row.to_warehouse_id,
  });
  await insertProductTruckLog(db, {
    ...common, product_truck_id: row.product_id, truck_load_id, truck_id: row.truck_id,
    user_truck_id: driver_id, driver_name, status: row.status, truck_license_plate: row.plate,
    license_plate_province_id: row.province_id, parcel_to_warehouse_id: row.to_warehouse_id,
    truck_to_warehouse_id: row.destination, parcel_route_id: route_id, truck_route_id,
    is_dc_mismatch: Number(row.destination ?? row.origin) === Number(warehouse) ? "N" : "Y",
    is_route_mismatch: route_id == null || truck_route_id == null ? null : route_id === truck_route_id ? "N" : "Y",
  });
  await recordTracking(db, row, { actor, warehouse, now }, row.return_type === "FAILED_DELIVERY" ? undefined : [4, "พัสดุถึงศูนย์"]);
  if (row.return_id) {
    const [result] = await db.query(
      "UPDATE tm_driver_return_items SET return_status='RETURNED' WHERE id=? AND return_status='PENDING'", [row.return_id],
    );
    if (result.affectedRows !== 1) conflict("สถานะการคืนเปลี่ยนแล้ว");
  }
  const [removed] = await db.query("DELETE FROM tm_product_trucks WHERE id=? AND status=?", [row.product_id, row.status]);
  if (removed.affectedRows !== 1) conflict(`สถานะ SN ${serial_no} เปลี่ยนแล้ว`);
}

async function confirm(db, context, body) {
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 500) conflict("กรุณากรอกเหตุผลไม่เกิน 500 ตัวอักษร");
  const rows = await readDrafts(db, context, true);
  if (!rows.length || !Array.isArray(body.versions) || rows.length !== body.versions.length ||
      rows.some((row, i) => row.stale || display(row).version !== body.versions[i])) {
    conflict("รายการหรือผู้ถือสินค้าเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง");
  }
  const batch = randomUUID();
  for (const row of rows) await unload(db, row, { ...context, reason, batch });
  const trucks = new Map(rows.map(row => [row.truck_load_id, row]));
  for (const [id, row] of trucks) {
    if (row.is_close === "Y") await completeTruckIfAllReceived(db, id);
    else await syncTruckBoxCount(db, id);
  }
  for (const driver of new Set(rows.map(row => row.driver_id).filter(Boolean))) {
    await deactivateContractorIfNoPendingTrucks(db, driver);
  }
  const [removed] = await db.query(`DELETE FROM tmp_product_warehouses WHERE ${scope} AND id IN (?)`,
    [context.actor, context.warehouse, rows.map(row => row.draft_id)]);
  if (removed.affectedRows !== rows.length) conflict("รายการรอยืนยันเปลี่ยนแล้ว");
  return { received: rows.length };
}

export async function applyUnload(db, context, body) {
  if (body.action === "CONFIRM") return confirm(db, context, body);
  const { actor, warehouse, now } = context;
  const serial = typeof body.serial_no === "string" ? body.serial_no.trim() : "";
  if (!serial || serial.length > 255) conflict("SN ไม่ถูกต้อง");
  if (body.action === "REMOVE") {
    const [result] = await db.query(`DELETE FROM tmp_product_warehouses WHERE ${scope} AND serial_no=?`,
      [actor, warehouse, serial]);
    if (!result.affectedRows) conflict("ไม่พบ SN ในรายการรอยืนยัน");
    return { removed: true };
  }
  if (body.action !== "DRAFT") conflict("คำสั่งไม่ถูกต้อง");
  const rows = await lookup(db, [serial], true);
  if (rows.length !== 1) conflict(rows.length ? "พบ SN ซ้ำบนรถ" : "ไม่พบ SN ที่ดึงได้บนรถ หรือพัสดุส่งสำเร็จแล้ว");
  const row = rows[0];
  const [result] = await db.query(
    `INSERT INTO tmp_product_warehouses (tmp_batch_id,action_type,serial_id,serial_no,source_product_truck_id,
       source_truck_load_id,source_warehouse_id,now_warehouse_id,to_warehouse_id,route_id,created_by,created_date)
     VALUES (?,'MOVE_UNLOAD',?,?,?,?,?,?,?,?,?,?)`,
    [randomUUID(),row.serial_id,row.serial_no,row.product_id,row.truck_load_id,row.origin,warehouse,
      row.to_warehouse_id,row.route_id,actor,now],
  );
  return display({ ...row, draft_id: result.insertId });
}
