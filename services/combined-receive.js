import { insertProductTruckLog, insertProductWarehouseLog } from "./product-log.js";
import { logPickupEvent } from "./pickup-log.js";
import { deactivateContractorIfNoPendingTrucks } from "./driver/driver-contractor.js";
import { completeTruckIfAllReceived } from "../utils/truck.js";

export function conflict(message) {
  throw Object.assign(new Error(message), { status: 409 });
}

function trackingStatus(row) {
  if (row.status === "PICKUP" || row.return_type === "DOCUMENT") return [4, "พัสดุถึงศูนย์"];
  if (row.is_returned === "Y" && row.receive_code?.startsWith("RO-")) return [10, "จัดส่งไม่ได้ และส่งกลับต้นทาง"];
  return [11, "จัดส่งไม่ได้ จัดส่งใหม่ในวันถัดไป"];
}

export async function recordTracking(db, row, { actor, warehouse, now }, [status, message] = trackingStatus(row)) {
  const [updated] = await db.query(
    `UPDATE tm_product_transactions_last l
     JOIN um_users u ON u.id = ?
     JOIN mm_warehouses_to w ON w.warehouse_id = ?
     SET l.status_id = ?, l.status_message = ?, l.datetime = ?, l.update_date = ?, l.type = NULL,
         l.warehouse_id = w.warehouse_id, l.warehouse_name = w.warehouse_name,
         l.created_by = u.id, l.user_id = u.id, l.username = u.username,
         l.created_name = TRIM(CONCAT_WS(' ', u.first_name, u.last_name))
     WHERE l.serial_id = ? AND l.serial_no = ?`,
    [actor, warehouse, status, message, now, now, row.serial_id, row.serial_no],
  );
  if (updated.affectedRows !== 1) conflict(`สถานะล่าสุดของ SN ${row.serial_no} ไม่ถูกต้อง`);

  const columns = `receive_business_id, receive_walkin_id, receive_code, serial_id, serial_no,
    status_message, status_id, datetime, update_date, type, warehouse_id, created_by, latitude,
    longitude, warehouse_name, address, province_name, district_name, subdistrict_name, zip_code,
    created_name, username, truck_license_plate, user_id, user_truck_id, truck_name, truck_id,
    vehicle_contractor_id, truck_province, note`;
  const year = now.getFullYear();
  const [history] = await db.query(
    `INSERT INTO tm_product_transactions (${columns}, data_year, data_yearmonth)
     SELECT ${columns}, ?, ? FROM tm_product_transactions_last WHERE serial_id = ? AND serial_no = ?`,
    [year, year * 100 + now.getMonth() + 1, row.serial_id, row.serial_no],
  );
  if (history.affectedRows !== 1) conflict(`บันทึกประวัติ SN ${row.serial_no} ไม่สำเร็จ`);
}

async function receiveItem(db, row, context) {
  const { actor, warehouse, now } = context;
  const { serial_id, serial_no, truck_load_id, truck_route_id, route_id } = row;
  const pickup = row.status === "PICKUP";
  const ro = row.kind === "RETURN_TRUCK";
  const [detail] = await db.query(
    `UPDATE tm_truck_details SET is_receive = 'Y', receive_by = ?, receive_date = ?
     WHERE truck_load_id = ? AND serial_id = ? AND serial_no = ? AND COALESCE(is_receive,'N') = 'N'`,
    [actor, now, truck_load_id, serial_id, serial_no],
  );
  if (detail.affectedRows !== 1) conflict(`ตรวจสอบรายละเอียดใบรถของ SN ${serial_no}`);
  const [stock] = await db.query(
    `INSERT INTO tm_product_warehouses
      (serial_id, serial_no, now_warehouse_id, to_warehouse_id, route_id, resend_date, created_by, created_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [serial_id, serial_no, warehouse, row.to_warehouse_id, route_id, row.resend_date, actor, now],
  );
  const common = { serial_id, serial_no, created_by: actor, created_date: now };
  await insertProductWarehouseLog(db, {
    ...common, product_warehouse_id: stock.insertId, now_warehouse_id: warehouse,
    to_warehouse_id: row.to_warehouse_id, event_type: pickup ? (ro ? "RECEIVE_RO" : "RECEIVE_PICKUP") : "RETURN_WH",
  });
  await insertProductTruckLog(db, {
    ...common, product_truck_id: row.product_id, truck_load_id, truck_id: row.truck_id,
    user_truck_id: row.driver_id, driver_name: row.driver_name, status: row.status,
    truck_license_plate: row.plate, license_plate_province_id: row.province_id,
    event_type: pickup ? (ro ? "UNLOAD_RO" : "UNLOAD_PU") : "RETURN_WH",
    parcel_to_warehouse_id: row.to_warehouse_id, truck_to_warehouse_id: row.truck_destination,
    is_dc_mismatch: "N", parcel_route_id: route_id, truck_route_id,
    is_route_mismatch: route_id == null || truck_route_id == null ? null : String(route_id) === String(truck_route_id) ? "N" : "Y",
  });
  await recordTracking(db, row, context);
  if (!pickup) {
    const [result] = await db.query(
      "UPDATE tm_driver_return_items SET return_status = 'RETURNED' WHERE id = ? AND return_status = 'PENDING'",
      [row.return_id],
    );
    if (result.affectedRows !== 1) conflict(`สถานะการคืน SN ${serial_no} เปลี่ยนแล้ว`);
  }
  const [removed] = await db.query("DELETE FROM tm_product_trucks WHERE id = ?", [row.product_id]);
  if (removed.affectedRows !== 1) conflict(`ไม่พบ SN ${serial_no} บนรถ`);
}

export async function receiveBatch(db, rows, context) {
  const trucks = new Map();
  const drivers = new Set();
  for (const row of rows) {
    await receiveItem(db, row, context);
    trucks.set(row.truck_load_id, row.kind);
    if (row.status !== "PICKUP") drivers.add(row.driver_id);
  }
  for (const [id, kind] of trucks) {
    await completeTruckIfAllReceived(db, id);
    if (kind === "DC_TRUCK") continue;
    const { actor, warehouse, now } = context;
    const [completed] = await db.query(
      `UPDATE tm_trucks SET is_arrived = 'Y', arrived_by = COALESCE(arrived_by, ?),
         arrived_datetime = COALESCE(arrived_datetime, ?) WHERE id = ? AND is_completed = 'Y'`,
      [actor, now, id],
    );
    if (completed.affectedRows && kind === "PICKUP_TRUCK") {
      await logPickupEvent(db, { truckLoadId: id, warehouseId: warehouse, eventType: "WH_RECEIVED", actorId: actor, now });
    }
  }
  for (const id of drivers) await deactivateContractorIfNoPendingTrucks(db, id);
}
