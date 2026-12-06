import db from "../../config/db.js";

const requestDelete = (truckStatus) => async (req, res) => {
  try {
    const truckId = Number(req.params.truckId ?? req.params.truckLoadId);
    const driverId = Number(req.user?.id);
    if (!Number.isSafeInteger(truckId) || truckId <= 0 || !Number.isSafeInteger(driverId) || driverId <= 0) {
      return res.status(400).json({ message: "ข้อมูลใบรถไม่ถูกต้อง" });
    }
    const [result] = await db.query(
      `UPDATE tm_trucks SET is_delete_req = 'Y', delete_req_by = ?, delete_req_at = ?
       WHERE id = ? AND user_truck_id = ? AND status = ?
         AND COALESCE(is_deleted, 'N') = 'N' AND is_delete_req = 'N'
         AND EXISTS (SELECT 1 FROM um_users driver WHERE driver.id = ? AND driver.role_id = 7 AND driver.is_active = 1)`,
      [driverId, new Date(), truckId, driverId, truckStatus, driverId],
    );
    if (!result.affectedRows) {
      const [[truck]] = await db.query(
        "SELECT is_delete_req FROM tm_trucks WHERE id = ? AND user_truck_id = ? AND status = ? AND COALESCE(is_deleted, 'N') = 'N' LIMIT 1",
        [truckId, driverId, truckStatus],
      );
      if (!truck) return res.status(404).json({ message: "ไม่พบใบรถของคุณ" });
      return res.status(409).json({ message: "แจ้งขอลบใบรถนี้แล้ว" });
    }
    return res.json({ success: true, message: "แจ้งขอลบใบรถแล้ว" });
  } catch (error) {
    console.error("requestDeleteTruck error:", error);
    return res.status(500).json({ message: "ไม่สามารถแจ้งขอลบใบรถได้" });
  }
};

export const requestDeletePickupTruck = requestDelete("PICKUP_TRUCK");
export const requestDeleteDeliveryTruck = requestDelete("DC_TRUCK");
