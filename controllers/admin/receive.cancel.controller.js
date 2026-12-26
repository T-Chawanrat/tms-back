import db from "../../config/db.js";
import { cancelReceive } from "../../services/receive-cancel.js";

export async function cancelReceiveBill(req, res) {
  const { source_type: source, receive_code: code, reason } = req.body ?? {};
  const id = Number(req.params.receiveId);
  if (!Number.isSafeInteger(id) || id <= 0 || !["WEB", "IMPORT", "API"].includes(source) ||
      typeof code !== "string" || !code.trim() || code.length > 50) {
    return res.status(400).json({ message: "ข้อมูลบิลไม่ถูกต้อง" });
  }
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
    return res.status(400).json({ message: "กรุณาระบุเหตุผลการยกเลิกบิลไม่เกิน 500 ตัวอักษร" });
  }

  let conn;
  try {
    conn = await db.getConnection();
    await conn.beginTransaction();
    const count = await cancelReceive(conn, {
      id, source, code, reason: reason.trim(), userId: req.user.id, warehouseId: req.user.warehouse_id,
    });
    await conn.commit();
    return res.json({ success: true, serial_count: count });
  } catch (error) {
    if (conn) await conn.rollback();
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error("Cancel receive failed:", error);
    return res.status(500).json({ message: "ยกเลิกบิลไม่สำเร็จ" });
  } finally {
    conn?.release();
  }
}
