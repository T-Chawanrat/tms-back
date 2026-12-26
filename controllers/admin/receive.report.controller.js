// server/controllers/admin/receive.report.controller.js

import db from "../../config/db.js";
import { addEditLocks, editActor } from "../../services/receive-edit.js";
import { cleanText } from "../../utils/input.js";
import { formatDateTime } from "../../utils/format-date.js";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

const toPositiveInt = (value, fallback) => {
  const numberValue = Number(value);

  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    return fallback;
  }

  return Math.floor(numberValue);
};

const toNumberOrNull = (value) => {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const numberValue = Number(value);

  if (!Number.isFinite(numberValue)) {
    return null;
  }

  return numberValue;
};

const activeItemWhere = (alias = "t") => {
  return `
    (
      ${alias}.item_is_deleted IS NULL
      OR ${alias}.item_is_deleted = ''
      OR ${alias}.item_is_deleted = 'N'
      OR ${alias}.item_is_deleted = '0'
    )
  `;
};

const buildReceiveReportWhere = (query, alias = "t") => {
  const where = [];
  const params = [];

  const receiveCode = cleanText(query.receive_code);
  const serialNo = cleanText(query.serial_no);
  const customerId = toNumberOrNull(query.customer_id);
  const toWarehouseId = toNumberOrNull(query.to_warehouse_id);

  const receiveDateFrom = formatDateTime(query.receive_date_from ? `${query.receive_date_from} 00:00:00` : null);

  const receiveDateTo = formatDateTime(
    query.receive_date_to ? `${query.receive_date_to} 23:59:59` : query.receive_date_from ? `${query.receive_date_from} 23:59:59` : null,
  );

  where.push(activeItemWhere(alias));

  if (receiveDateFrom) {
    where.push(`${alias}.receive_date >= ?`);
    params.push(receiveDateFrom);
  }

  if (receiveDateTo) {
    where.push(`${alias}.receive_date <= ?`);
    params.push(receiveDateTo);
  }

  if (receiveCode) {
    where.push(`(
      ${alias}.receive_code LIKE ?
      OR ${alias}.serial_no LIKE ?
      OR ${alias}.reference_no LIKE ?
    )`);
    params.push(`%${receiveCode}%`, `%${receiveCode}%`, `%${receiveCode}%`);
  }

  if (customerId !== null) {
    where.push(`${alias}.customer_id = ?`);
    params.push(customerId);
  }

  if (toWarehouseId !== null) {
    where.push(`${alias}.to_warehouse_id = ?`);
    params.push(toWarehouseId);
  }

  if (serialNo) {
    where.push(`
      EXISTS (
        SELECT 1
        FROM vw_receive_report_serials sx
        WHERE sx.receive_business_id = ${alias}.receive_business_id
          AND sx.receive_code = ${alias}.receive_code AND sx.source_type = ${alias}.source_type
          AND sx.serial_no LIKE ?
          AND ${activeItemWhere("sx")}
      )
    `);
    params.push(`%${serialNo}%`);
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "",
    params,
  };
};

const reportBillKey = (row) => JSON.stringify([row.source_type, row.receive_business_id, row.receive_code]);

export const getReceiveReport = async (req, res) => {
  try {
    const includeEditLocks = req.query.edit_locks === "1";
    if (includeEditLocks) await editActor(db, req.user.id);
    const page = toPositiveInt(req.query.page, DEFAULT_PAGE);
    const rawLimit = toPositiveInt(req.query.limit, DEFAULT_LIMIT);
    const limit = Math.min(rawLimit, MAX_LIMIT);
    const offset = (page - 1) * limit;

    const { whereSql, params } = buildReceiveReportWhere(req.query, "t");

    const countSql = `
      SELECT COUNT(*) AS total
      FROM (
        SELECT
          t.receive_business_id,
          t.receive_code
        FROM vw_receive_report_serials t
        ${whereSql}
        GROUP BY
          t.receive_business_id,
          t.receive_code, t.source_type
      ) x
    `;

    const dataSql = `
      SELECT
        t.receive_code,
        t.receive_business_id,
        t.source_type,
        MAX(COALESCE(ih.is_deleted, h.is_deleted, 'N')) AS is_deleted,
        MIN(t.reference_no) AS reference_no,

        MIN(t.receive_date) AS receive_date,
        MIN(t.delivery_date) AS delivery_date,

        MIN(t.customer_id) AS customer_id,
        MIN(c.name) AS customer_name,

        MIN(t.from_warehouse_id) AS from_warehouse_id,
        MIN(wf.warehouse_name) AS from_warehouse_name,
        MIN(t.to_warehouse_id) AS to_warehouse_id,
        MIN(wt.warehouse_name) AS to_warehouse_name,

        MIN(t.recipient_code) AS recipient_code,
        MIN(t.recipient_name) AS recipient_name,

        MIN(t.district_name) AS district_name,
        MIN(t.subdistrict_name) AS subdistrict_name,
        MIN(t.province_name) AS province_name,
        MIN(t.tel) AS tel,

        MIN(t.shipper_name) AS shipper_name,

        COUNT(*) AS total_rows,
        COUNT(DISTINCT t.serial_no) AS total_serial,

        COALESCE(SUM(t.cost), 0) AS total_cost,
        COALESCE(SUM(t.cod), 0) AS total_cod,
        COALESCE(SUM(t.weight), 0) AS total_weight,
        COALESCE(SUM(t.vol), 0) AS total_vol

      FROM vw_receive_report_serials t
      LEFT JOIN tm_receive_import_head ih
        ON t.source_type = 'IMPORT' AND ih.receive_id = t.receive_business_id AND ih.receive_code = t.receive_code
      LEFT JOIN tm_receives h
        ON t.source_type <> 'IMPORT' AND h.receive_id = t.receive_business_id AND h.receive_code = t.receive_code
      LEFT JOIN mm_customers c
        ON c.id = t.customer_id
      LEFT JOIN mm_warehouses_to wt
        ON wt.warehouse_id = t.to_warehouse_id
      LEFT JOIN mm_warehouses_to wf
        ON wf.warehouse_id = t.from_warehouse_id
      ${whereSql}
      GROUP BY
        t.receive_business_id,
        t.receive_code, t.source_type
      ORDER BY
        MIN(t.receive_date) DESC,
        t.receive_code DESC
      LIMIT ? OFFSET ?
    `;

    const [countRows] = await db.query(countSql, params);
    const [receiveRows] = await db.query(dataSql, [...params, limit, offset]);

    let data = receiveRows;

    if (receiveRows.length > 0) {
      const receiveBusinessIds = receiveRows.map((row) => row.receive_business_id).filter((id) => id !== null && id !== undefined);

      if (receiveBusinessIds.length > 0) {
        const placeholders = receiveBusinessIds.map(() => "?").join(",");

        const serialSql = `
          SELECT
            t.receive_business_id, t.source_type, t.receive_code,
            t.serial_no, ${activeItemWhere("t")} AS is_active_item,

            t.package_id,
            p.package_code,
            t.package_name,
            t.package_detail_name,

            t.cost,
            t.remark,

            t.cod,
            t.weight,
            t.width,
            t.length,
            t.height,
            t.is_returned,
            t.vol

          FROM vw_receive_report_serials t
          LEFT JOIN mm_packages p ON p.package_id = t.package_id
          WHERE t.receive_business_id IN (${placeholders})
          ORDER BY
            t.receive_code DESC,
            t.serial_no ASC
        `;

        const [serialRows] = await db.query(serialSql, receiveBusinessIds);

        const serialMap = serialRows.reduce((map, row) => {
          const key = reportBillKey(row);

          if (!map[key]) {
            map[key] = [];
          }

          map[key].push(row);

          return map;
        }, {});

        data = receiveRows.map((row) => {
          const key = reportBillKey(row);

          return {
            ...row,
            bill_serial_count: serialMap[key]?.length ?? 0,
            serials: (serialMap[key] || []).filter((item) => item.is_active_item),
          };
        });
      }
    }

    const total = Number(countRows?.[0]?.total || 0);
    if (includeEditLocks) data = await addEditLocks(db, data);

    return res.json({
      success: true,
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    if (error.status === 403) return res.status(403).json({ message: error.message });
    console.error("getReceiveReport error:", error);

    return res.status(500).json({
      success: false,
      message: "เกิดข้อผิดพลาดในการดึงข้อมูล Receive Report",
    });
  }
};

export const getReceiveReportPrint = async (req, res) => {
  try {
    const receiveBusinessId = toNumberOrNull(req.params.receiveBusinessId);

    if (!receiveBusinessId) {
      return res.status(400).json({ success: false, message: "receiveBusinessId ไม่ถูกต้อง" });
    }

    const headerSql = `
      SELECT
        t.receive_business_id,
        MAX(t.receive_code) AS receive_code,
        MAX(t.reference_no) AS reference_no,
        MAX(t.receive_date) AS receive_date,
        MAX(COALESCE(h.delivery_date, ih.delivery_date, t.delivery_date)) AS delivery_date,
        MAX(t.customer_name) AS customer_name,
        MAX(t.shipper_name) AS shipper_name,
        MAX(t.shipper_address) AS shipper_address,
        MAX(t.shipper_subdistrict_name) AS shipper_subdistrict_name,
        MAX(t.shipper_district_name) AS shipper_district_name,
        MAX(t.shipper_province_name) AS shipper_province_name,
        MAX(t.shipper_zip_code) AS shipper_zip_code,
        MAX(t.shipper_tel) AS shipper_tel,
        MAX(s.tax_id) AS shipper_tax_id,
        MAX(rd.tax_id) AS recipient_tax_id,
        MAX(rd.recipient_detail_name) AS recipient_detail_name,
        MAX(t.recipient_name) AS recipient_name,
        MAX(t.address) AS address,
        MAX(t.subdistrict_name) AS subdistrict_name,
        MAX(t.district_name) AS district_name,
        MAX(t.province_name) AS province_name,
        MAX(t.zip_code) AS zip_code,
        MAX(t.tel) AS tel,
        MAX(t.from_warehouse_name) AS from_warehouse_name,
        MAX(t.to_warehouse_name) AS to_warehouse_name,
        MAX(COALESCE(h.payment_type_id, ih.payment_type_id, t.payment_type_id)) AS payment_type_id,
        MAX(payment.name) AS payment_type_name,
        MAX(t.remark) AS remark,
        COALESCE(SUM(t.package_qty), 0) AS total_serial,
        COALESCE(SUM(t.package_qty), 0) AS total_qty,
        COALESCE(SUM(t.line_total_cost), 0) AS total_cost,
        COALESCE(SUM(t.line_total_cod), 0) AS total_cod
      FROM vw_receive_report_print t
      LEFT JOIN tm_receives h
        ON h.receive_id = t.receive_business_id AND h.receive_code = t.receive_code AND h.customer_id = t.customer_id
      LEFT JOIN tm_receive_import_head ih
        ON ih.receive_id = t.receive_business_id AND ih.receive_code = t.receive_code AND ih.customer_id = t.customer_id
      LEFT JOIN mm_shippers s
        ON s.shipper_id = t.shipper_id AND s.customer_id = t.customer_id
      LEFT JOIN mm_recipient_details rd
        ON rd.recipient_detail_id = COALESCE(h.recipient_detail_id, ih.recipient_detail_id)
        AND rd.recipient_id = t.recipient_id
      LEFT JOIN mm_payments payment
        ON payment.id = COALESCE(h.payment_type_id, ih.payment_type_id, t.payment_type_id)
      WHERE t.receive_business_id = ?
      GROUP BY t.receive_business_id
    `;

    const itemSql = `
      SELECT
        t.package_id,
        t.package_name,
        t.package_detail_id,
        t.package_detail_name,
        t.package_qty,
        t.package_qty AS qty,
        t.unit_cost,
        t.unit_cost AS cost,
        t.line_total_cost,
        t.line_total_cod,
        t.line_total_weight
      FROM vw_receive_report_print t
      WHERE t.receive_business_id = ?
      ORDER BY t.package_name ASC, t.package_detail_name ASC, t.unit_cost ASC
    `;

    const [[header], [items]] = await Promise.all([db.query(headerSql, [receiveBusinessId]), db.query(itemSql, [receiveBusinessId])]);

    if (!header?.[0]) {
      return res.status(404).json({ success: false, message: "ไม่พบข้อมูลบิล" });
    }

    return res.json({ success: true, data: { header: header[0], items } });
  } catch (error) {
    console.error("getReceiveReportPrint error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดข้อมูลบิลส่งของได้" });
  }
};

export const getReceiveReportSummary = async (req, res) => {
  try {
    const { whereSql, params } = buildReceiveReportWhere(req.query, "t");

    const totalSql = `
      SELECT
        COUNT(DISTINCT t.receive_business_id) AS total_receive,
        COUNT(DISTINCT t.serial_no) AS total_serial,
        COUNT(*) AS total_rows,

        COALESCE(SUM(t.cost), 0) AS total_cost,
        COALESCE(SUM(t.cod), 0) AS total_cod,
        COALESCE(SUM(t.weight), 0) AS total_weight,
        COALESCE(SUM(t.vol), 0) AS total_vol
      FROM vw_receive_report_serials t
      ${whereSql}
    `;

    const dailySql = `
      SELECT
        DATE(t.receive_date) AS receive_date,

        COUNT(DISTINCT t.receive_business_id) AS total_receive,
        COUNT(DISTINCT t.serial_no) AS total_serial,
        COUNT(*) AS total_rows,

        COALESCE(SUM(t.cost), 0) AS total_cost,
        COALESCE(SUM(t.cod), 0) AS total_cod,
        COALESCE(SUM(t.weight), 0) AS total_weight,
        COALESCE(SUM(t.vol), 0) AS total_vol
      FROM vw_receive_report_serials t
      ${whereSql}
      GROUP BY DATE(t.receive_date)
      ORDER BY DATE(t.receive_date) DESC
    `;

    const [totalRows] = await db.query(totalSql, params);
    const [dailyRows] = await db.query(dailySql, params);

    return res.json({
      success: true,
      data: {
        total: totalRows[0],
        daily: dailyRows,
      },
    });
  } catch (error) {
    console.error("getReceiveReportSummary error:", error);

    return res.status(500).json({
      success: false,
      message: "เกิดข้อผิดพลาดในการดึงข้อมูลสรุป Receive Report",
    });
  }
};
