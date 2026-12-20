import db from "../../config/db.js";

export async function getMoveUnloadLogs(req, res) {
  try {
    const [allowed] = await db.query(
      `SELECT 1 FROM um_users u
       LEFT JOIN um_permissions p ON p.permission_code = 'LOG_MOVE_UNLOAD'
       LEFT JOIN um_role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
       LEFT JOIN um_user_permissions up ON up.user_id = u.id AND up.permission_id = p.id
       WHERE u.id = ? AND (u.role_id = 1 OR COALESCE(up.is_allowed, rp.permission_id IS NOT NULL) = 1)
       LIMIT 1`,
      [req.user.id],
    );
    if (!allowed.length) return res.status(403).json({ message: "ไม่มีสิทธิ์ดูประวัติดึงสินค้าลงจากรถ" });

    const [rows] = await db.query(`
      SELECT m.serial_no, m.created_name, m.reason, m.created_date, m.truck_code,
             COALESCE(NULLIF(TRIM(m.previous_driver_name), ''), CONCAT('ID ', m.previous_driver_id)) AS previous_driver_name,
             m.previous_license_plate, m.previous_status_message,
             COALESCE(src.warehouse_name, m.from_warehouse_id) AS from_warehouse_name,
             COALESCE(dst.warehouse_name, m.to_warehouse_id) AS to_warehouse_name
      FROM logs_move_unload m
      LEFT JOIN mm_warehouses_to src ON src.warehouse_id = m.from_warehouse_id
      LEFT JOIN mm_warehouses_to dst ON dst.warehouse_id = m.to_warehouse_id
      ORDER BY m.created_date DESC, m.id DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getMoveUnloadLogs error:", error);
    return res.status(500).json({ message: "ไม่สามารถโหลดประวัติดึงสินค้าลงจากรถได้" });
  }
}

export const getPickupLogs = async (_req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT pickup_log.*, truck.truck_code, warehouse.warehouse_name,
             driver.first_name AS driver_first_name, driver.last_name AS driver_last_name,
             creator.first_name AS created_by_first_name, creator.last_name AS created_by_last_name
      FROM logs_pickup pickup_log
      LEFT JOIN tm_trucks truck ON truck.id = pickup_log.truck_load_id
      LEFT JOIN mm_warehouses_to warehouse ON warehouse.warehouse_id = pickup_log.warehouse_id
      LEFT JOIN um_users driver ON driver.id = pickup_log.driver_id
      LEFT JOIN um_users creator ON creator.id = pickup_log.created_by
      ORDER BY pickup_log.created_at DESC, pickup_log.id DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getPickupLogs error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติงานเข้ารับได้" });
  }
};

export const getLabelPrintLogs = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        label_log.*,
        customer.name AS customer_name,
        printer.first_name,
        printer.last_name,
        warehouse.warehouse_name AS to_warehouse_name
      FROM logs_label_print label_log
      LEFT JOIN mm_customers customer ON customer.id = label_log.customer_id
      LEFT JOIN um_users printer ON printer.id = label_log.printed_by_user
      LEFT JOIN mm_warehouses_to warehouse ON warehouse.warehouse_id = label_log.to_warehouse_id
      ORDER BY label_log.created_at DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getLabelPrintLogs error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติการพิมพ์ได้" });
  }
};

const getProductTruckLogsByStatus = async (res, truckStatus) => {
  try {
    const [rows] = await db.query(
      `
      SELECT
        truck_log.*,
        creator.first_name,
        creator.last_name,
        parcel_warehouse.warehouse_name AS parcel_to_warehouse_name,
        truck_warehouse.warehouse_name AS truck_to_warehouse_name,
        truck.truck_code,
        truck.status AS truck_status,
        parcel_route.route_code AS parcel_route_code,
        parcel_route.route_name AS parcel_route_name,
        truck_route.route_code,
        truck_route.route_name,
        province.province_name AS license_plate_province_name
      FROM logs_product_trucks truck_log
      LEFT JOIN um_users creator ON creator.id = truck_log.created_by
      LEFT JOIN mm_warehouses_to parcel_warehouse ON parcel_warehouse.warehouse_id = truck_log.parcel_to_warehouse_id
      LEFT JOIN mm_warehouses_to truck_warehouse ON truck_warehouse.warehouse_id = truck_log.truck_to_warehouse_id
      LEFT JOIN tm_trucks truck ON truck.id = truck_log.truck_load_id
      LEFT JOIN mm_routes parcel_route ON parcel_route.route_id = truck_log.parcel_route_id
      LEFT JOIN mm_routes truck_route ON truck_route.route_id = truck_log.truck_route_id
      LEFT JOIN (
        SELECT province_id, MAX(province_name) AS province_name
        FROM mm_master_addresses
        GROUP BY province_id
      ) province ON province.province_id = truck_log.license_plate_province_id
      WHERE truck.status = ?
      ORDER BY truck_log.created_date DESC
      `,
      [truckStatus],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getProductTruckLogsByStatus error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติสินค้าในรถได้" });
  }
};

export const getProductTruckLogs = async (_req, res) => getProductTruckLogsByStatus(res, "DC_TRUCK_DC");

export const getDeliveryTruckLogs = async (_req, res) => getProductTruckLogsByStatus(res, "DC_TRUCK");

export const getProductWarehouseLogs = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        warehouse_log.*,
        warehouse_now.warehouse_name AS now_warehouse_name,
        warehouse_to.warehouse_name AS to_warehouse_name,
        creator.first_name,
        creator.last_name
      FROM logs_product_warehouses warehouse_log
      LEFT JOIN mm_warehouses_to warehouse_now ON warehouse_now.warehouse_id = warehouse_log.now_warehouse_id
      LEFT JOIN mm_warehouses_to warehouse_to ON warehouse_to.warehouse_id = warehouse_log.to_warehouse_id
      LEFT JOIN um_users creator ON creator.id = warehouse_log.created_by
      ORDER BY warehouse_log.created_date DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getProductWarehouseLogs error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติสินค้าในคลังได้" });
  }
};

export const getReceiveCreateLogs = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        receive_log.*,
        customer.name AS customer_name,
        creator.first_name,
        creator.last_name,
        warehouse.warehouse_name
      FROM logs_receive_create receive_log
      LEFT JOIN mm_customers customer ON customer.id = receive_log.customer_id
      LEFT JOIN um_users creator ON creator.id = receive_log.created_by
      LEFT JOIN mm_warehouses_to warehouse ON warehouse.warehouse_id = receive_log.warehouse_id
      ORDER BY receive_log.created_at DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getReceiveCreateLogs error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติการสร้างใบรับได้" });
  }
};

export const getReceiveImports = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        receive_import.*,
        creator.first_name AS created_by_first_name,
        creator.last_name AS created_by_last_name,
        customer.name AS customer_name,
        updater.first_name AS updated_by_first_name,
        updater.last_name AS updated_by_last_name
      FROM tm_receive_imports receive_import
      LEFT JOIN um_users creator ON creator.id = receive_import.created_by
      LEFT JOIN mm_customers customer ON customer.id = receive_import.customer_id
      LEFT JOIN um_users updater ON updater.id = receive_import.updated_by
      ORDER BY receive_import.created_date DESC
    `);
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getReceiveImports error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดประวัติการนำเข้าได้" });
  }
};
