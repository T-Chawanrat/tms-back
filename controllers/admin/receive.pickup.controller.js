import db from "../../config/db.js";
import { getPositiveInteger } from "../../utils/pagination.js";

function buildPickupFilters(query, warehouseId) {
  const conditions = ["bill.assigned_warehouse_id = ?"];
  const params = [warehouseId];
  const search = String(query.search || "").trim();
  const dateFrom = String(query.date_from || "").trim();
  const dateTo = String(query.date_to || "").trim();
  const customerId = String(query.customer_id || "").trim();
  const pickupType = String(query.pickup_type || "").trim();

  if (search) {
    conditions.push(`(bill.receive_code LIKE ? OR bill.reference_no LIKE ? OR EXISTS (
      SELECT 1 FROM tm_receive_serials matched_serial
      WHERE matched_serial.source_type = bill.source_type
        AND matched_serial.receive_business_id = bill.receive_id
        AND COALESCE(matched_serial.item_is_deleted, 'N') = 'N'
        AND matched_serial.serial_no LIKE ?
    ))`);
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (dateFrom) { conditions.push("bill.receive_date >= ?"); params.push(dateFrom); }
  if (dateTo) { conditions.push("bill.receive_date < DATE_ADD(?, INTERVAL 1 DAY)"); params.push(dateTo); }
  if (customerId) { conditions.push("bill.customer_id = ?"); params.push(customerId); }
  if (pickupType === "CUSTOMER" || pickupType === "SHIPPER") {
    conditions.push("bill.pickup_type = ?");
    params.push(pickupType);
  }
  return { whereSql: `WHERE ${conditions.join(" AND ")}`, params };
}

export const getPickupReceives = async (req, res) => {
  try {
    const page = getPositiveInteger(req.query.page, 1, Number.MAX_SAFE_INTEGER);
    const limit = getPositiveInteger(req.query.limit, 100, 100);
    const offset = (page - 1) * limit;
    const { whereSql, params } = buildPickupFilters(req.query, req.user.warehouse_id);
    const [countRows] = await db.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(bill.total_serial), 0) AS total_serial
       FROM vw_receive_pickup bill ${whereSql}`,
      params,
    );
    const [rows] = await db.query(
      `SELECT bill.* FROM vw_receive_pickup bill ${whereSql}
       ORDER BY bill.receive_date DESC, bill.receive_code DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const total = Number(countRows[0]?.total || 0);
    return res.json({
      success: true,
      data: rows,
      summary: { total_receives: total, total_serial: Number(countRows[0]?.total_serial || 0) },
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error("getPickupReceives error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการรถเข้ารับพัสดุได้" });
  }
};

export const getPickupReceiveSerials = async (req, res) => {
  try {
    const receiveId = Number(req.params.receiveId);
    const sourceType = String(req.params.sourceType || "").trim().toUpperCase();

    if (!Number.isInteger(receiveId) || receiveId <= 0) {
      return res.status(400).json({ success: false, message: "receive_id ไม่ถูกต้อง" });
    }

    if (!["WEB", "IMPORT"].includes(sourceType)) {
      return res.status(400).json({ success: false, message: "source_type ไม่ถูกต้อง" });
    }

    const [rows] = await db.query(
      `
        SELECT
          serial_id,
          serial_no,
          package_id,
          package_name,
          package_detail_id,
          package_detail_name,
          weight,
          width,
          length,
          height,
          q
        FROM tm_receive_serials
        WHERE receive_business_id = ?
          AND source_type = ?
          AND serial_no IS NOT NULL
          AND TRIM(serial_no) <> ''
          AND COALESCE(item_is_deleted, 'N') = 'N'
          AND EXISTS (
            SELECT 1 FROM vw_receive_pickup bill
            WHERE bill.source_type = ? AND bill.receive_id = ?
              AND bill.assigned_warehouse_id = ?
          )
        ORDER BY serial_no ASC
      `,
      [receiveId, sourceType, sourceType, receiveId, req.user.warehouse_id],
    );

    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getPickupReceiveSerials error:", error);
    return res.status(500).json({
      success: false,
      message: "ไม่สามารถโหลดรายการ SN ของบิลได้",
    });
  }
};
