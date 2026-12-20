import db from "../../config/db.js";

const searchConditions = {
  receive_code: "rs.receive_code = ?",
  serial_no: "rs.serial_no = ?",
  reference_no: `(
    (rs.source_type = 'IMPORT' AND imported.reference_no = ?)
    OR (COALESCE(rs.source_type, '') <> 'IMPORT' AND received.reference_no = ?)
    OR EXISTS (SELECT 1 FROM tm_receive_references ref
      WHERE ref.receive_id = COALESCE(rs.receive_business_id, rs.receive_walkin_id) AND ref.reference_no = ?)
  )`,
};

export async function searchParcelTracking(req, res) {
  const type = typeof req.query.type === "string" ? req.query.type : "";
  const value = typeof req.query.value === "string" ? req.query.value.trim() : "";
  const page = Number(req.query.page ?? 1);
  if (!Object.hasOwn(searchConditions, type) || !value || value.length > 255 || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    return res.status(400).json({ success: false, message: "กรุณาระบุประเภทและข้อมูลที่ต้องการค้นหา" });
  }

  const limit = 100;
  const params = type === "reference_no" ? [value, value, value] : [value];
  try {
    const [matches] = await db.query(
      `SELECT rs.receive_business_id, rs.receive_walkin_id, rs.source_type, rs.receive_code,
              rs.receive_date, rs.serial_id, rs.serial_no, rs.shipper_name, rs.recipient_name,
              rs.address, rs.subdistrict_name, rs.district_name, rs.province_name, rs.zip_code,
              rs.is_returned,
              CASE WHEN rs.source_type = 'IMPORT' THEN imported.reference_no ELSE received.reference_no END AS reference_no
       FROM tm_receive_serials rs
       LEFT JOIN tm_receives received ON COALESCE(rs.source_type, '') <> 'IMPORT'
         AND received.receive_id = rs.receive_business_id AND received.receive_code = rs.receive_code
       LEFT JOIN tm_receive_import_head imported ON rs.source_type = 'IMPORT'
         AND imported.receive_id = rs.receive_business_id AND imported.receive_code = rs.receive_code
       WHERE ${searchConditions[type]}
         AND rs.serial_id IS NOT NULL AND rs.serial_no IS NOT NULL
       ORDER BY rs.receive_date DESC, rs.receive_code, rs.serial_no, rs.serial_id
       LIMIT ? OFFSET ?`,
      [...params, limit + 1, (page - 1) * limit],
    );
    const hasMore = matches.length > limit;
    const serials = matches.slice(0, limit);
    if (!serials.length) return res.json({ success: true, data: [], page, has_more: false });

    const placeholders = serials.map(() => "(?, ?)").join(", ");
    const pairs = serials.flatMap((serial) => [serial.serial_id, serial.serial_no]);
    const [history] = await db.query(
      `SELECT id, serial_id, serial_no, status_id, status_message, datetime, warehouse_id, warehouse_name
       FROM tm_product_transactions WHERE (serial_id, serial_no) IN (${placeholders})
       ORDER BY datetime ASC, id ASC`, pairs,
    );
    const [latest] = await db.query(
      `SELECT serial_id, serial_no, status_id, status_message, datetime, warehouse_id, warehouse_name
       FROM tm_product_transactions_last WHERE (serial_id, serial_no) IN (${placeholders})`, pairs,
    );
    const key = (row) => JSON.stringify([String(row.serial_id), row.serial_no]);
    const historyBySerial = new Map();
    for (const event of history) {
      const events = historyBySerial.get(key(event)) || [];
      events.push(event);
      historyBySerial.set(key(event), events);
    }
    const latestBySerial = new Map(latest.map((row) => [key(row), row]));
    const data = serials.map((serial) => ({
      ...serial,
      latest_status: latestBySerial.get(key(serial)) || null,
      history: historyBySerial.get(key(serial)) || [],
    }));
    return res.json({ success: true, data, page, has_more: hasMore });
  } catch (error) {
    console.error("searchParcelTracking error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถค้นหาสถานะพัสดุได้" });
  }
}
