import db from "../../config/db.js";
import { createReturnOrder } from "../../services/return-order.js";

export const createAdminReturnOrder = async (req, res) => {
  let connection;
  try {
    const userId = Number(req.user?.id);
    const warehouseId = Number(req.user?.warehouse_id);
    if (!userId || !warehouseId) return res.status(401).json({ success: false, message: "ไม่พบข้อมูลผู้ใช้งานหรือคลัง" });
    const [[permission]] = await db.query(
      `SELECT u.role_id, COALESCE(up.is_allowed, rp.permission_id IS NOT NULL, 0) AS allowed
       FROM um_users u
       LEFT JOIN um_permissions p ON p.permission_code = 'CREATE_RECEIVE'
       LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
       LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
       WHERE u.id = ? AND u.is_active = 1 LIMIT 1`,
      [userId],
    );
    if (!permission || (Number(permission.role_id) !== 1 && Number(permission.allowed) !== 1)) {
      return res.status(403).json({ success: false, message: "ไม่มีสิทธิ์สร้างบิล" });
    }
    connection = await db.getConnection();
    const data = await createReturnOrder({
      connection,
      userId,
      warehouseId,
      receiveCode: req.body?.receive_code,
      serialNos: req.body?.serial_nos,
    });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    console.error("createAdminReturnOrder error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถสร้างบิลส่งคืนได้" });
  } finally {
    connection?.release();
  }
};
