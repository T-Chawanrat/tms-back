import { toNumberOrNull } from "../utils/input.js";

export const getPickupAssignment = async (conn, pickupSource, sourceId) => {
  const sourceQueries = {
    CUSTOMER: {
      sql: `
        SELECT ma.warehouse_id, r.route_id AS pickup_route_id
        FROM mm_customers c
        LEFT JOIN mm_master_addresses ma
          ON ma.subdistrict_id = c.subdistrict_id
        LEFT JOIN mm_route_details rd
          ON rd.subdistrict_id = c.subdistrict_id
        LEFT JOIN mm_routes r
          ON r.route_id = rd.route_id AND r.is_deleted = 'N'
        WHERE c.id = ?
        ORDER BY r.route_id IS NULL, r.route_id
        LIMIT 1
      `,
      notFoundMessage: "ไม่พบข้อมูลเจ้าของงาน",
      noWarehouseMessage: "ไม่พบ warehouse_id จากตำบลของเจ้าของงาน",
    },
    SHIPPER: {
      sql: `
        SELECT ma.warehouse_id, r.route_id AS pickup_route_id
        FROM mm_shippers s
        LEFT JOIN mm_master_addresses ma
          ON ma.subdistrict_id = s.subdistrict_id
        LEFT JOIN mm_route_details rd
          ON rd.subdistrict_id = s.subdistrict_id
        LEFT JOIN mm_routes r
          ON r.route_id = rd.route_id AND r.is_deleted = 'N'
        WHERE s.shipper_id = ?
        ORDER BY r.route_id IS NULL, r.route_id
        LIMIT 1
      `,
      notFoundMessage: "ไม่พบข้อมูลผู้ส่ง",
      noWarehouseMessage: "ไม่พบ warehouse_id จากตำบลของผู้ส่ง",
    },
  };

  const source = sourceQueries[pickupSource];
  const cleanSourceId = toNumberOrNull(sourceId);

  if (!source || !cleanSourceId) {
    throw new Error("ข้อมูลจุดรับสินค้าไม่ถูกต้อง");
  }

  const [rows] = await conn.query(source.sql, [cleanSourceId]);

  if (rows.length === 0) {
    throw new Error(source.notFoundMessage);
  }

  if (!rows[0].warehouse_id) {
    throw new Error(source.noWarehouseMessage);
  }

  return rows[0];
};

