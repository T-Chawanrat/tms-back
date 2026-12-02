import db from "../../config/db.js";
import { getPositiveInteger } from "../../utils/pagination.js";

function buildFilters(query, warehouseId) {
  const conditions = ["report.warehouse_id = ?"];
  const params = [warehouseId];
  const search = String(query.search || "").trim();
  const dateFrom = String(query.date_from || "").trim();
  const dateTo = String(query.date_to || "").trim();
  const pickupType = String(query.pickup_type || "").trim();

  if (search) {
    conditions.push("(report.truck_code LIKE ? OR report.driver_name LIKE ? OR report.employee_code LIKE ? OR report.pickup_name LIKE ?)");
    params.push(...Array(4).fill(`%${search}%`));
  }
  if (dateFrom) {
    conditions.push("report.accepted_at >= ?");
    params.push(dateFrom);
  }
  if (dateTo) {
    conditions.push("report.accepted_at < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(dateTo);
  }
  if (["CUSTOMER", "SHIPPER"].includes(pickupType)) {
    conditions.push("report.pickup_type = ?");
    params.push(pickupType);
  }
  return { where: `WHERE ${conditions.join(" AND ")}`, params };
}

export const getPickupReceives = async (req, res) => {
  try {
    const warehouseId = Number(req.user?.warehouse_id);
    if (!Number.isSafeInteger(warehouseId) || warehouseId <= 0) return res.status(400).json({ success: false, message: "ไม่พบคลังที่ใช้งาน" });
    const page = getPositiveInteger(req.query.page, 1, Number.MAX_SAFE_INTEGER);
    const limit = getPositiveInteger(req.query.limit, 100, 100);
    const { where, params } = buildFilters(req.query, warehouseId);
    const [[summary]] = await db.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(report.loaded_count), 0) AS loaded_count
       FROM vw_pickup_job report ${where}`,
      params,
    );
    const [rows] = await db.query(
      `SELECT report.pickup_job_id, report.accepted_at, report.pickup_type, report.pickup_name,
              report.pickup_address, report.pickup_phone, report.driver_name, report.truck_code,
              report.warehouse_name, report.route_code, report.route_name, report.assigned_count,
              report.loaded_count, report.received_count, report.close_datetime, report.last_received_at
       FROM vw_pickup_job report ${where}
       ORDER BY report.accepted_at DESC, report.pickup_job_id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    const total = Number(summary.total);
    return res.json({
      success: true,
      data: rows,
      summary: { loaded_count: Number(summary.loaded_count) },
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error("getPickupReceives error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายงานงานเข้ารับได้" });
  }
};

export const getPickupReceiveSerials = async (req, res) => {
  try {
    const jobId = Number(req.params.pickupJobId);
    const warehouseId = Number(req.user?.warehouse_id);
    if (!Number.isSafeInteger(jobId) || jobId <= 0 || !Number.isSafeInteger(warehouseId) || warehouseId <= 0) {
      return res.status(400).json({ success: false, message: "ข้อมูลงานเข้ารับไม่ถูกต้อง" });
    }
    const [[job]] = await db.query("SELECT truck_load_id, is_close, is_deleted, job_status FROM vw_pickup_job WHERE pickup_job_id = ? AND warehouse_id = ? LIMIT 1", [
      jobId,
      warehouseId,
    ]);
    if (!job) return res.status(404).json({ success: false, message: "ไม่พบงานเข้ารับ" });
    const [rows] = await db.query(
      `SELECT detail.id, detail.serial_id, detail.serial_no,
              truck_detail.create_date AS loaded_at, truck_detail.is_receive, truck_detail.receive_date,
              CASE WHEN truck_detail.id IS NOT NULL AND truck_detail.is_receive = 'Y' THEN 'RECEIVED'
                   WHEN truck_detail.id IS NOT NULL THEN 'LOADED'
                   WHEN ? = 1 THEN 'CANCELLED'
                   WHEN ? = 1 THEN 'NOT_PICKED_UP' ELSE 'PENDING' END AS serial_status
       FROM tm_pickup_job_details detail
       LEFT JOIN tm_truck_details truck_detail ON truck_detail.truck_load_id = ?
         AND truck_detail.serial_id = detail.serial_id AND truck_detail.serial_no = detail.serial_no
       WHERE detail.pickup_job_id = ? ORDER BY detail.serial_no`,
      [Number(job.is_deleted === "Y" || job.job_status === "CANCELLED"), Number(job.is_close === "Y"), job.truck_load_id, jobId],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getPickupReceiveSerials error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการ SN ของงานเข้ารับได้" });
  }
};
