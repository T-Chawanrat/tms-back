const productTables = [
  "tm_product_actived", "tm_product_customers", "tm_product_shippers",
  "tm_product_trucks", "tm_product_warehouses",
];

const fail = (status, message) => Object.assign(new Error(message), { status });

async function getActor(conn, userId, warehouseId) {
  const [[actor]] = await conn.query(
    `SELECT u.id, u.username, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS name,
            w.warehouse_name
     FROM um_users u
     LEFT JOIN mm_warehouses_to w ON w.warehouse_id = ?
     WHERE u.id = ? AND u.is_active = 1 AND (u.role_id = 1 OR (
       SELECT COUNT(DISTINCT p.permission_code)
       FROM um_permissions p
       LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
       LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
       WHERE p.permission_code IN ('RECEIVE_REPORT', 'RECEIVE_CANCEL')
         AND COALESCE(up.is_allowed, rp.permission_id IS NOT NULL) = 1
     ) = 2)`,
    [warehouseId, userId],
  );
  if (!actor) throw fail(403, "ไม่มีสิทธิ์ยกเลิกบิล");
  return actor;
}

async function recordCancellation(conn, items, actor, warehouseId, now) {
  const status = {
    status_id: 0, status_message: "รายการสินค้าถูก ยกเลิก", datetime: now, update_date: now,
    warehouse_id: warehouseId, warehouse_name: actor.warehouse_name, created_by: actor.id,
    created_name: actor.name, username: actor.username, user_id: actor.id,
  };
  const year = now.getFullYear();
  const history = [];
  const missing = [];
  const existing = [];
  for (const { last_id, ...item } of items) {
    const entry = { ...item, ...status };
    history.push({ ...entry, data_year: year, data_yearmonth: year * 100 + now.getMonth() + 1 });
    if (last_id == null) missing.push({ ...entry, created_date: now });
    else existing.push(last_id);
  }
  const insert = (table, rows) => conn.query(
    `INSERT INTO ${table} (??) VALUES ?`, [Object.keys(rows[0]), rows.map(Object.values)],
  );
  await insert("tm_product_transactions", history);
  if (existing.length) {
    await conn.query("UPDATE tm_product_transactions_last SET ? WHERE id IN (?)", [status, existing]);
  }
  if (missing.length) await insert("tm_product_transactions_last", missing);
}

// The caller owns the transaction. Lock the header first to serialize repeat requests.
export async function cancelReceive(conn, { id, source, code, reason, userId, warehouseId }) {
  const actor = await getActor(conn, userId, warehouseId);
  const header = source === "IMPORT" ? "tm_receive_import_head" : "tm_receives";
  const [[bill]] = await conn.query(
    `SELECT receive_code, customer_id, is_deleted FROM ${header}
     WHERE receive_id = ? AND receive_code = ? FOR UPDATE`, [id, code],
  );
  if (!bill) throw fail(404, "ไม่พบบิลที่ต้องการยกเลิก");
  if (bill.is_deleted === "Y") throw fail(409, "บิลนี้ถูกยกเลิกแล้ว");

  const [rows] = await conn.query(
    `SELECT s.customer_id, s.receive_business_id, s.receive_walkin_id, s.receive_code, s.serial_id, s.serial_no,
            s.address, s.province_name, s.district_name, s.subdistrict_name, s.zip_code, l.id AS last_id
     FROM tm_receive_serials s
     LEFT JOIN tm_product_transactions_last l ON l.serial_id = s.serial_id AND l.serial_no = s.serial_no
     WHERE s.receive_business_id = ? AND s.receive_code = ? AND s.source_type = ?
     ORDER BY s.serial_id FOR UPDATE`, [id, bill.receive_code, source],
  );
  const items = rows.map(({ customer_id, ...item }) => {
    if (customer_id !== bill.customer_id) throw fail(409, "เจ้าของงานของ SN ไม่ตรงกับหัวบิล");
    return item;
  });
  if (!items.length || items.some(item => !item.serial_id || !item.serial_no) ||
      new Set(items.map(item => item.serial_id)).size !== items.length) {
    throw fail(409, "ไม่พบรายการ SN หรือข้อมูล SN ซ้ำ กรุณาตรวจสอบบิล");
  }


  const now = new Date();
  const pairs = items.map(item => [item.serial_id, item.serial_no]);
  for (const table of productTables) {
    await conn.query(`DELETE FROM ${table} WHERE (serial_id, serial_no) IN (?)`, [pairs]);
  }
  await recordCancellation(conn, items, actor, warehouseId, now);
  await conn.query(`UPDATE ${header} SET is_deleted = 'Y' WHERE receive_id = ?`, [id]);
  await conn.query("INSERT INTO logs_receive_cancel SET ?", {
    source_type: source, receive_business_id: id, receive_code: bill.receive_code,
    customer_id: bill.customer_id, serial_count: items.length, reason, created_by: actor.id,
    created_name: actor.name, username: actor.username, warehouse_id: warehouseId, created_date: now,
  });
  return items.length;
}
