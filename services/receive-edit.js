import { getPickupAssignment } from "./pickup-assignment.js";

export const editError = (status, message) => Object.assign(new Error(message), { status });
const invalid = message => editError(400, message);
const conflict = message => editError(409, message);
const key = row => JSON.stringify([row.source_type, row.receive_business_id, row.receive_code]);

export async function editActor(conn, userId, history = false) {
  const codes = history ? ["LOG_RECEIVE_EDIT"] : ["RECEIVE_REPORT", "RECEIVE_EDIT"];
  const [[actor]] = await conn.query(
    `SELECT u.id, u.warehouse_id, COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.username) AS name
     FROM um_users u WHERE u.id = ? AND u.is_active = 1 AND (u.role_id = 1 OR (
       SELECT COUNT(DISTINCT p.permission_code) FROM um_permissions p
       LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
       LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
       WHERE p.permission_code IN (?) AND COALESCE(up.is_allowed, rp.permission_id IS NOT NULL) = 1
     ) = ?)`, [userId, codes, codes.length]);
  if (!actor) throw editError(403, history ? "ไม่มีสิทธิ์ดูประวัติการแก้ไขบิล" : "ไม่มีสิทธิ์แก้ไขบิล");
  return actor;
}

// The report checks one page at a time. Saving repeats the same checks under row locks.
async function serialGroups(conn, bills, lock = false) {
  const groups = new Map();
  if (!bills.length) return groups;
  const [rows] = await conn.query(
    `SELECT s.receive_business_id, s.receive_code, s.source_type, s.customer_id, s.serial_id, s.serial_no,
            s.item_is_deleted, a.serial_id AS active_id, l.status_id, c.id AS customer_row, p.id AS pickup_row,
            t.id AS truck, w.id AS warehouse, tmp.id AS draft,
            (SELECT j.id FROM tm_pickup_job_details j WHERE j.serial_id=s.serial_id AND j.serial_no=s.serial_no
             LIMIT 1 ${lock ? "FOR UPDATE" : ""}) AS pickup_job,
            EXISTS(SELECT 1 FROM logs_product_warehouses h WHERE h.serial_id=s.serial_id AND h.serial_no=s.serial_no) AS received,
            EXISTS(SELECT 1 FROM logs_product_trucks h WHERE h.serial_id=s.serial_id AND h.serial_no=s.serial_no) AS loaded,
            EXISTS(SELECT 1 FROM tm_product_transactions h WHERE h.serial_id=s.serial_id AND h.serial_no=s.serial_no AND h.status_id=4) AS was_received
     FROM tm_receive_serials s
     LEFT JOIN tm_product_actived a USING (serial_id, serial_no)
     LEFT JOIN tm_product_transactions_last l USING (serial_id, serial_no)
     LEFT JOIN tm_product_customers c USING (serial_id, serial_no)
     LEFT JOIN tm_product_shippers p USING (serial_id, serial_no)
     LEFT JOIN tm_product_trucks t USING (serial_id, serial_no)
     LEFT JOIN tm_product_warehouses w USING (serial_id, serial_no)
     LEFT JOIN tmp_product_warehouses tmp USING (serial_id, serial_no)
     WHERE (s.receive_business_id, s.source_type, s.receive_code) IN (?)
     ORDER BY s.serial_id ${lock ? "FOR UPDATE" : ""}`,
    [bills.map(b => [b.receive_business_id, b.source_type, b.receive_code])]);
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

function lockReason(bill, rows = []) {
  if (bill.is_deleted === "Y") return "บิลถูกยกเลิกแล้ว";
  if (!["WEB", "IMPORT"].includes(bill.source_type) || !bill.receive_code?.startsWith("DO-")) return "แก้ไขได้เฉพาะบิล DO คีย์เองหรือ Import";
  if (!rows.length) return "ไม่พบ SN ในบิล";
  if (rows.some(r => r.draft)) return "มี SN อยู่ในรายการรอบันทึกรับเข้าคลัง";
  if (rows.some(r => r.warehouse || r.received || r.was_received)) return "มี SN ที่รับเข้าคลังแล้ว";
  if (rows.some(r => r.truck || r.loaded)) return "มี SN ที่เคยขึ้นรถแล้ว";
  if (rows.some(r => !r.active_id || !r.serial_no || r.status_id !== 1 || r.item_is_deleted === "Y" ||
    r.customer_id !== bill.customer_id || Boolean(r.customer_row) === Boolean(r.pickup_row))) return "มี SN ที่ไม่อยู่ในสถานะรอรับ";
  if (new Set(rows.map(r => r.serial_id)).size !== rows.length) return "พบข้อมูล SN ซ้ำ";
  return null;
}

export async function addEditLocks(conn, bills) {
  const groups = await serialGroups(conn, bills);
  return bills.map(b => ({ ...b, edit_lock: lockReason(b, groups.get(key(b))) }));
}

const headerFields = ["shipper_id", "recipient_id", "recipient_detail_id", "recipient_name", "address",
  "province_id", "district_id", "subdistrict_id", "zip_code", "tel", "delivery_date", "payment_type_id",
  "is_cod", "cod", "reference_no", "remark", "to_warehouse_id"];

async function loadBill(conn, identity, lock) {
  const { receive_business_id: id, source_type: source, receive_code: code } = identity;
  const table = source === "IMPORT" ? "tm_receive_import_head" : "tm_receives";
  const [[header]] = await conn.query(
    `SELECT customer_id, is_deleted, is_pickup_customer, is_pickup_shipper, from_warehouse_id,
            ${headerFields.join(", ")}, DATE_FORMAT(delivery_date, '%Y-%m-%d') AS delivery_day
     FROM ${table} WHERE receive_id = ? AND receive_code = ? ${lock ? "FOR UPDATE" : ""}`, [id, code]);
  if (!header) throw editError(404, "ไม่พบบิล");
  header.delivery_date = header.delivery_day;
  const rows = (await serialGroups(conn, [identity], lock)).get(key(identity)) || [];
  const reason = lockReason({ ...identity, ...header }, rows);
  if (reason) throw conflict(reason);
  const pickup = header.is_pickup_shipper === "Y" || header.is_pickup_customer === "Y";
  if (rows.some(row => Boolean(row.pickup_row) !== pickup)) throw conflict("ประเภทงานของ SN ไม่ตรงกับบิล");
  const [[last]] = await conn.query(
    `SELECT id FROM logs_receive_edit WHERE source_type=? AND receive_business_id=? ORDER BY id DESC LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
    [source, id]);
  return { header, table, rows, pickup, shipperLocked: pickup && rows.some(r => r.pickup_job), version: last?.id ?? 0 };
}

const addressQuery = `SELECT r.recipient_id, r.recipient_code, r.recipient_name AS master_name,
  d.recipient_detail_id, d.recipient_detail_name, d.address, d.zip_code,
  ma.subdistrict_id, ma.district_id, ma.province_id, ma.subdistrict_name, ma.district_name, ma.province_name,
  ma.warehouse_id AS to_warehouse_id
  FROM mm_recipients r JOIN mm_recipient_details d ON d.recipient_id = r.recipient_id
  JOIN mm_master_addresses ma ON ma.subdistrict_id = d.subdistrict_id
  WHERE r.customer_id = ? AND COALESCE(r.is_deleted,'N')='N' AND COALESCE(d.is_deleted,'N')='N'`;
const shipperQuery = `SELECT s.shipper_id, s.shipper_name, ma.warehouse_id
  FROM mm_shippers s LEFT JOIN mm_master_addresses ma ON ma.subdistrict_id=s.subdistrict_id
  WHERE s.customer_id=? AND COALESCE(s.is_deleted,'N')='N'`;
const paymentQuery = "SELECT id, name FROM mm_payments WHERE is_actived='Y' AND is_deleted='N'";

export async function getEditForm(conn, identity) {
  const { header, shipperLocked, version } = await loadBill(conn, identity, false);
  const [payments] = await conn.query(paymentQuery);
  return { header, shipperLocked, version, payments };
}

function validateForm(body) {
  const { delivery_date, payment_type_id, shipper_id, recipient_detail_id, is_cod, cod, reason, reference_no, remark, tel } = body;
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) throw invalid("กรุณาระบุเหตุผลไม่เกิน 500 ตัวอักษร");
  for (const [text, max] of [[tel, 50], [reference_no, 200], [remark, 65535]]) {
    if (typeof text !== "string" || text.length > max) throw invalid("ข้อมูลโทรศัพท์ เลขอ้างอิง หรือหมายเหตุไม่ถูกต้อง");
  }
  if (delivery_date !== "" && (typeof delivery_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(delivery_date) ||
    !Number.isFinite(Date.parse(delivery_date)) || new Date(delivery_date).toISOString().slice(0, 10) !== delivery_date)) throw invalid("วันที่กำหนดส่งไม่ถูกต้อง");
  if (![payment_type_id, shipper_id].every(v => Number.isSafeInteger(v) && v > 0) ||
    (recipient_detail_id !== null && (!Number.isSafeInteger(recipient_detail_id) || recipient_detail_id <= 0))) throw invalid("กรุณาเลือกผู้ส่ง ที่อยู่ผู้รับ และประเภทการจ่าย");
  if (!["Y","N"].includes(is_cod) || typeof cod !== "string" || !/^\d{1,6}(\.\d{1,2})?$/.test(cod) ||
    (is_cod === "Y" ? Number(cod) <= 0 : Number(cod) !== 0)) throw invalid("ยอด COD ไม่ถูกต้อง");
}

async function updateReference(conn, id, source, reference) {
  // References share a receive_id namespace across both header tables.
  const otherTable = source === "IMPORT" ? "tm_receives" : "tm_receive_import_head";
  const [[other]] = await conn.query(`SELECT receive_id FROM ${otherTable} WHERE receive_id=? FOR UPDATE`, [id]);
  const [refs] = await conn.query("SELECT reference_id FROM tm_receive_references WHERE receive_id=? FOR UPDATE", [id]);
  if (other || refs.length > 1) throw conflict("ไม่สามารถระบุเลขอ้างอิงของบิลได้อย่างปลอดภัย");
  if (!reference) await conn.query("DELETE FROM tm_receive_references WHERE receive_id=?", [id]);
  else if (refs.length) await conn.query("UPDATE tm_receive_references SET reference_no=? WHERE receive_id=?", [reference, id]);
  else await conn.query("INSERT INTO tm_receive_references (receive_id, reference_no) VALUES (?,?)", [id, reference]);
}

export async function saveEdit(conn, identity, body, actor) {
  validateForm(body);
  const { receive_business_id: id, source_type: source, receive_code: code } = identity;
  const { header, rows, table, pickup, shipperLocked, version } = await loadBill(conn, identity, true);
  if (body.version !== version) throw conflict("บิลถูกแก้ไขไปแล้ว กรุณาเปิดใหม่อีกครั้ง");
  const [[payment]] = await conn.query(paymentQuery + " AND id=?", [body.payment_type_id]);
  if (!payment) throw invalid("ประเภทการจ่ายไม่ถูกต้อง");

  const before = Object.fromEntries(headerFields.map(field => [field, header[field]]));
  const after = { ...before, delivery_date: body.delivery_date || null, payment_type_id: body.payment_type_id };
  for (const field of ["tel", "reference_no", "remark"]) {
    if (body[field] !== (before[field] ?? "")) after[field] = body[field].trim() || null;
  }
  if (body.is_cod !== (before.is_cod || "N") || Number(body.cod) !== Number(before.cod)) {
    after.is_cod = body.is_cod;
    after.cod = Number(body.cod).toFixed(2);
  }
  const serial = { last_modified: new Date() };
  const product = {};
  const pairs = rows.map(r => [r.serial_id, r.serial_no]);
  if (body.shipper_id !== header.shipper_id) {
    if (shipperLocked) throw conflict("สร้างงานเข้ารับแล้ว ไม่สามารถเปลี่ยนผู้ส่งได้");
    const [[shipper]] = await conn.query(shipperQuery + " AND s.shipper_id=?", [header.customer_id, body.shipper_id]);
    if (!shipper || !shipper.warehouse_id || shipper.warehouse_id !== header.from_warehouse_id) throw invalid("ผู้ส่งต้องอยู่ในคลังต้นทางเดิมของบิล");
    after.shipper_id = product.shipper_id = shipper.shipper_id;
    serial.shipper_name = shipper.shipper_name;
    if (header.is_pickup_shipper === "Y") {
      const assignment = await getPickupAssignment(conn, "SHIPPER", shipper.shipper_id);
      if (!assignment.pickup_route_id) throw invalid("ผู้ส่งไม่มีเส้นทางเข้ารับ");
      product.pickup_route_id = assignment.pickup_route_id;
      product.assigned_warehouse_id = assignment.warehouse_id;
    }
  }
  if (body.recipient_detail_id !== header.recipient_detail_id) {
    const [[detail]] = await conn.query(addressQuery + " AND d.recipient_detail_id=?", [header.customer_id, body.recipient_detail_id]);
    if (!detail?.to_warehouse_id || !detail.address?.trim()) throw invalid("ที่อยู่ผู้รับไม่ถูกต้องหรือไม่มีคลังปลายทาง");
    const [[route]] = await conn.query(
      `SELECT MIN(r.route_id) AS route_id FROM mm_route_details d JOIN mm_routes r ON r.route_id=d.route_id
       WHERE d.subdistrict_id=? AND r.is_deleted='N'`, [detail.subdistrict_id]);
    if (!route.route_id) throw invalid("ไม่พบเส้นทางจัดส่งของที่อยู่ผู้รับ");
    for (const field of ["recipient_id","recipient_detail_id","address","province_id","district_id","subdistrict_id","zip_code","to_warehouse_id"]) after[field] = detail[field];
    after.recipient_name = detail.recipient_detail_name || detail.master_name;
    product.to_warehouse_id = detail.to_warehouse_id;
    const location = { address: detail.address, province_name: detail.province_name, district_name: detail.district_name,
      subdistrict_name: detail.subdistrict_name, zip_code: detail.zip_code };
    Object.assign(serial, location, { recipient_code: detail.recipient_code, recipient_detail_name: detail.recipient_detail_name, route_id: route.route_id });
    await conn.query("UPDATE tm_product_transactions_last SET ? WHERE (serial_id,serial_no) IN (?) AND status_id=1", [location, pairs]);
  }
  const changes = Object.fromEntries(headerFields.filter(k => after[k] !== before[k]).map(k => [k, after[k]]));
  if (!Object.keys(changes).length) throw invalid("ยังไม่มีการเปลี่ยนแปลงข้อมูลบิล");
  if ("reference_no" in changes) await updateReference(conn, id, source, after.reference_no);
  await conn.query(`UPDATE ${table} SET ? WHERE receive_id=? AND receive_code=?`, [changes, id, code]);
  for (const [field, value] of Object.entries(changes)) {
    if (!["reference_no", "is_cod", "cod"].includes(field)) serial[field] = value;
  }
  const codChanged = "cod" in changes || "is_cod" in changes;
  // Report and print views SUM the per-SN amounts. Apply the bill amount once.
  await conn.query(
    `UPDATE tm_receive_serials SET ? ${codChanged ? ", cod=IF(serial_id=?, ?, 0)" : ""}
     WHERE receive_business_id=? AND source_type=? AND receive_code=?`,
    [serial, ...(codChanged ? [rows[0].serial_id, after.cod] : []), id, source, code]);
  if (Object.keys(product).length) {
    await conn.query(`UPDATE ${pickup ? "tm_product_shippers" : "tm_product_customers"} SET ? WHERE (serial_id,serial_no) IN (?)`, [product, pairs]);
  }
  await conn.query("INSERT INTO logs_receive_edit SET ?", {
    ...identity, customer_id: header.customer_id, before_data: JSON.stringify(before), after_data: JSON.stringify(after),
    reason: body.reason.trim(), created_by: actor.id, created_name: actor.name, warehouse_id: actor.warehouse_id, created_date: new Date(),
  });
}
