import db from "../../config/db.js";
import { editActor, editError, getEditForm, saveEdit } from "../../services/receive-edit.js";

function billIdentity(req) {
  const id = Number(req.params.receiveId);
  const { source_type, receive_code } = req.method === "GET" ? req.query : req.body ?? {};
  if (!Number.isSafeInteger(id) || id <= 0 || !["WEB", "IMPORT"].includes(source_type) ||
      typeof receive_code !== "string" || !receive_code.startsWith("DO-") || receive_code.length > 50) {
    throw editError(400, "ข้อมูลบิลไม่ถูกต้อง");
  }
  return { receive_business_id: id, source_type, receive_code };
}

function sendError(res, error) {
  if (error.status) return res.status(error.status).json({ message: error.message });
  console.error("Receive edit error", error);
  return res.status(500).json({ message: "ดำเนินการแก้ไขบิลไม่สำเร็จ" });
}

export async function getReceiveEdit(req, res) {
  let conn;
  try {
    const identity = billIdentity(req);
    conn = await db.getConnection();
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    await editActor(conn, req.user.id);
    const form = await getEditForm(conn, identity);
    await conn.commit();
    return res.json(form);
  } catch (error) {
    if (conn) await conn.rollback();
    return sendError(res, error);
  } finally {
    conn?.release();
  }
}

export async function editReceiveBill(req, res) {
  let conn;
  try {
    const identity = billIdentity(req);
    conn = await db.getConnection();
    await conn.beginTransaction();
    const actor = await editActor(conn, req.user.id);
    await saveEdit(conn, identity, req.body, { ...actor, warehouse_id: req.user.warehouse_id });
    await conn.commit();
    return res.json({ success: true });
  } catch (error) {
    if (conn) await conn.rollback();
    return sendError(res, error);
  } finally {
    conn?.release();
  }
}
