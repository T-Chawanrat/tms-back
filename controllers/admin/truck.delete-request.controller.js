import db from "../../config/db.js";

const cancelDeleteRequest = (statuses, permissionCode) => async (req, res) => {
  try {
    const truckLoadId = Number(req.params.truckLoadId);
    const userId = Number(req.user?.id);
    const warehouseId = Number(req.user?.warehouse_id);
    if (![truckLoadId, userId, warehouseId].every((value) => Number.isSafeInteger(value) && value > 0)) {
      return res.status(400).json({ message: "ข้อมูลใบรถไม่ถูกต้อง" });
    }
    const [[access]] = await db.query(
      `SELECT u.role_id, COALESCE(up.is_allowed, rp.permission_id IS NOT NULL, 0) AS is_allowed
       FROM um_users u
       LEFT JOIN um_permissions p ON p.permission_code = ?
       LEFT JOIN um_role_permissions rp ON rp.permission_id = p.id AND rp.role_id = u.role_id
       LEFT JOIN um_user_permissions up ON up.permission_id = p.id AND up.user_id = u.id
       WHERE u.id = ? AND u.is_active = 1 LIMIT 1`,
      [permissionCode, userId],
    );
    if (!access || Number(access.role_id) === 7 || (Number(access.role_id) !== 1 && Number(access.is_allowed) !== 1)) {
      return res.status(403).json({ message: "ไม่มีสิทธิ์ยกเลิกคำขอลบใบรถ" });
    }
    const [result] = await db.query(
      `UPDATE tm_trucks SET is_delete_req = 'N', delete_req_by = NULL, delete_req_at = NULL
       WHERE id = ? AND warehouse_id = ? AND status IN (?)
         AND COALESCE(is_deleted, 'N') = 'N' AND is_delete_req = 'Y'`,
      [truckLoadId, warehouseId, statuses],
    );
    if (!result.affectedRows) {
      const [[truck]] = await db.query(
        "SELECT id FROM tm_trucks WHERE id = ? AND warehouse_id = ? AND status IN (?) AND COALESCE(is_deleted, 'N') = 'N' LIMIT 1",
        [truckLoadId, warehouseId, statuses],
      );
      if (!truck) return res.status(404).json({ message: "ไม่พบใบรถ" });
      return res.status(409).json({ message: "ใบรถนี้ไม่มีคำขอลบ" });
    }
    return res.json({ success: true, message: "ยกเลิกคำขอลบใบรถแล้ว" });
  } catch (error) {
    console.error("cancelDeleteRequest error:", error);
    return res.status(500).json({ message: "ไม่สามารถยกเลิกคำขอลบใบรถได้" });
  }
};

export const cancelPickupDeleteRequest = cancelDeleteRequest(["PICKUP_TRUCK"], "TRUCK_DELIVERY");
export const cancelDeliveryDeleteRequest = cancelDeleteRequest(["DC_TRUCK"], "TRUCK_DELIVERY");
export const cancelTruckLoadDeleteRequest = cancelDeleteRequest(["DC_TRUCK_DC"], "TRUCK_LOAD");
