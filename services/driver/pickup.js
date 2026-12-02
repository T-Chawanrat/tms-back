import db from "../../config/db.js";

const availableProduct = `EXISTS (
  SELECT 1 FROM tm_product_actived active
  INNER JOIN tm_receive_serials serial_check ON serial_check.serial_id = active.serial_id AND serial_check.serial_no = active.serial_no
  WHERE active.serial_id = product.serial_id AND active.serial_no = product.serial_no
    AND COALESCE(serial_check.item_is_deleted, 'N') = 'N'
) AND NOT EXISTS (
  SELECT 1 FROM tm_pickup_job_details detail
  INNER JOIN tm_pickup_jobs job ON job.id = detail.pickup_job_id
  INNER JOIN tm_trucks truck ON truck.id = job.truck_load_id
  WHERE detail.serial_id = product.serial_id AND detail.serial_no = product.serial_no
    AND job.pickup_status = 'ACCEPTED' AND truck.status = 'PICKUP_TRUCK'
    AND COALESCE(truck.is_deleted, 'N') = 'N'
    AND COALESCE(truck.is_close, 'N') = 'N' AND COALESCE(truck.is_go, 'N') = 'N'
)`;
const productBase = `FROM tm_product_shippers product
  WHERE product.assigned_warehouse_id = ? AND NULLIF(TRIM(product.serial_no), '') IS NOT NULL AND ${availableProduct}`;

const pickupCustomer = "product.pickup_type = 'CUSTOMER'";
const pickupShipper = "product.pickup_type = 'SHIPPER'";
const pickupField = (customerField, shipperField) =>
  `CASE WHEN ${pickupCustomer} THEN ${customerField} WHEN ${pickupShipper} THEN ${shipperField} END`;
const addressField = (field) => `CASE WHEN ${pickupCustomer} THEN customer_address.${field} ELSE shipper_address.${field} END`;

function routeCondition(route) {
  if (route === "unassigned") return { sql: "product.pickup_route_id IS NULL", params: [] };
  if (route) return { sql: "product.pickup_route_id = ?", params: [Number(route)] };
  return { sql: "", params: [] };
}

export async function findDriverWarehouse(userId) {
  const [[driver]] = await db.query(
    "SELECT warehouse_id FROM um_users WHERE id = ? AND role_id = 7 AND is_active = 1 LIMIT 1",
    [userId],
  );
  return driver?.warehouse_id ?? null;
}

export async function findPickupStops(warehouseId, route) {
  const routeFilter = routeCondition(route);
  const [rows] = await db.query(
    `SELECT serial.source_type, serial.receive_business_id AS receive_id,
        COALESCE(web.receive_code, imported.receive_code) AS receive_code,
        product.pickup_type,
        CASE WHEN product.pickup_type = 'CUSTOMER' THEN product.customer_id WHEN product.pickup_type = 'SHIPPER' THEN product.shipper_id END AS pickup_id,
        ${pickupField("customer.name", "shipper.shipper_name")} AS pickup_name,
        ${pickupField("customer.address", "shipper.address")} AS pickup_address,
        ${pickupField("customer.tel", "shipper.tel")} AS pickup_phone,
        ${addressField("subdistrict_name")} AS subdistrict_name,
        ${addressField("district_name")} AS district_name,
        ${addressField("province_name")} AS province_name,
        product.serial_id, product.serial_no
       FROM tm_product_shippers product
       LEFT JOIN tm_receive_serials serial ON serial.serial_id = product.serial_id AND serial.serial_no = product.serial_no
       LEFT JOIN tm_receives web ON serial.source_type = 'WEB' AND web.receive_id = serial.receive_business_id
       LEFT JOIN tm_receive_import_head imported ON serial.source_type = 'IMPORT' AND imported.receive_id = serial.receive_business_id
       LEFT JOIN mm_customers customer ON customer.id = product.customer_id
       LEFT JOIN mm_shippers shipper ON shipper.shipper_id = product.shipper_id
       LEFT JOIN mm_master_addresses customer_address ON customer_address.subdistrict_id = customer.subdistrict_id AND customer_address.district_id = customer.district_id AND customer_address.province_id = customer.province_id
       LEFT JOIN mm_master_addresses shipper_address ON shipper_address.subdistrict_id = shipper.subdistrict_id AND shipper_address.district_id = shipper.district_id AND shipper_address.province_id = shipper.province_id
       WHERE product.assigned_warehouse_id = ? AND ${routeFilter.sql}
         AND NULLIF(TRIM(product.serial_no), '') IS NOT NULL
         AND ${availableProduct}
       ORDER BY receive_code, product.serial_no`,
    [warehouseId, ...routeFilter.params],
  );
  return rows;
}

export async function findPickupProducts(warehouseId, route, page, limit) {
  const routeFilter = routeCondition(route);
  const filter = routeFilter.sql ? ` AND ${routeFilter.sql}` : "";
  const params = [warehouseId, ...routeFilter.params];
  const [routes] = await db.query(
    `SELECT product.pickup_route_id AS route_id, route.route_code, route.route_name,
              COUNT(DISTINCT product.serial_id) AS total_boxes
       FROM tm_product_shippers product
       LEFT JOIN mm_routes route ON route.route_id = product.pickup_route_id
       WHERE product.assigned_warehouse_id = ? AND NULLIF(TRIM(product.serial_no), '') IS NOT NULL AND ${availableProduct}
       GROUP BY product.pickup_route_id, route.route_code, route.route_name
       ORDER BY route.route_code, product.pickup_route_id`,
    [warehouseId],
  );
  const [totals] = await db.query(`SELECT COUNT(DISTINCT product.serial_id) AS total_boxes ${productBase}${filter}`, params);
  const [items] = await db.query(
    `SELECT DISTINCT product.serial_id, product.serial_no, product.pickup_route_id AS route_id
     ${productBase}${filter} ORDER BY product.serial_no, product.serial_id LIMIT ? OFFSET ?`,
    [...params, limit + 1, (page - 1) * limit],
  );
  return { routes, data: items.slice(0, limit), total_boxes: Number(totals[0].total_boxes), page, has_more: items.length > limit };
}
