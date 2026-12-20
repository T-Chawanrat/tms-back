import db from "../../config/db.js";
import { applyUnload, getDrafts } from "../../services/move-unload.js";

export async function authorizeUnload(req, res, next) {
  const [permissions] = await db.query(
    `SELECT DISTINCT p.permission_code FROM um_users u
     JOIN um_permissions p ON p.permission_code IN ('MOVE','MOVE_UNLOAD')
     LEFT JOIN um_role_permissions rp ON rp.role_id=u.role_id AND rp.permission_id=p.id
     LEFT JOIN um_user_permissions up ON up.user_id=u.id AND up.permission_id=p.id
     WHERE u.id=? AND (u.role_id=1 OR COALESCE(up.is_allowed,rp.permission_id IS NOT NULL)=1)`,
    [req.user.id],
  );
  if (permissions.length !== 2) return res.status(403).json({ message: "ไม่มีสิทธิ์ดึงสินค้าลงจากรถ" });
  next();
}

const context = req => ({ actor: req.user.id, warehouse: req.user.warehouse_id, now: new Date() });

export async function listUnload(req, res) {
  res.json(await getDrafts(db, context(req)));
}

export async function saveUnload(req, res) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await applyUnload(conn, context(req), req.body ?? {});
    await conn.commit();
    res.json(result);
  } catch (error) {
    await conn.rollback();
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "SN อยู่ในรายการรอยืนยันหรือในคลังแล้ว" });
    if (error.status === 409) return res.status(409).json({ message: error.message });
    console.error("saveUnload", error);
    res.status(500).json({ message: "บันทึกการดึงสินค้าไม่สำเร็จ" });
  } finally {
    conn.release();
  }
}
