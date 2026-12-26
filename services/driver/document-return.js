import { randomUUID } from "crypto";
import { buildInsertSql } from "../../utils/sql.js";
import { findDocumentReturnPackage } from "../document-return-package.js";
import { insertInitialProductTransactions } from "../product-transaction.js";
import { insertReceiveCreationLog } from "../receive-creation-log.js";
import { saveDriverProductTransactionFromLast } from "./driver.product-transaction.js";

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const insert = async (connection, table, data) => {
  const { sql, values } = buildInsertSql(table, data);
  const [result] = await connection.query(sql, values);
  return result;
};

// Called inside the delivery transaction after the selected DO serial is completed.
export async function createDriverDocumentReturn({ connection, product, driverId, warehouseId, now }) {
  if (!String(product.receive_code || "").startsWith("DO-") || !product.receive_business_id) {
    throw fail("ไม่สามารถสร้าง DR จากบิลนี้ได้");
  }
  const sourceTable = product.source_type === "IMPORT" ? "tm_receive_import_head" : "tm_receives";
  if (!["WEB", "API", "IMPORT"].includes(product.source_type)) throw fail("ไม่ทราบประเภทบิลต้นทาง");
  const [[source]] = await connection.query(`SELECT * FROM ${sourceTable} WHERE receive_id = ? AND receive_code = ? FOR UPDATE`, [
    product.receive_business_id,
    product.receive_code,
  ]);
  if (!source || source.is_document_return !== "Y") throw fail("บิลนี้ไม่มีเอกสารรับกลับ");
  const drCode = `DR-${product.receive_code.slice(3)}`;
  if (drCode.length > 50) throw fail("เลขบิลต้นทางยาวเกินกว่าจะสร้าง DR");
  const [[existing]] = await connection.query("SELECT receive_id FROM tm_receives WHERE receive_code = ? LIMIT 1 FOR UPDATE", [drCode]);
  if (existing) return { receive_code: drCode, created: false };

  const [[active]] = await connection.query("SELECT serial_id FROM tm_product_actived WHERE serial_no = ? LIMIT 1 FOR UPDATE", [product.serial_no]);
  if (active) throw fail(`SN ${product.serial_no} ยังมีงานที่ active อยู่`);
  const [[shipper]] = await connection.query(
    `SELECT s.shipper_name, s.address, s.tel, s.zip_code, s.subdistrict_id, s.district_id, s.province_id,
            a.subdistrict_name, a.district_name, a.province_name, a.warehouse_id AS destination_warehouse_id, route.route_id
     FROM mm_shippers s
     LEFT JOIN mm_master_addresses a ON a.subdistrict_id=s.subdistrict_id
     LEFT JOIN mm_route_details rd ON rd.subdistrict_id=s.subdistrict_id
     LEFT JOIN mm_routes route ON route.route_id=rd.route_id AND route.is_deleted='N'
     WHERE s.shipper_id=? LIMIT 1`,
    [product.shipper_id],
  );
  if (!shipper?.destination_warehouse_id || !shipper.route_id) throw fail("ไม่พบคลังหรือสายรถปลายทางของผู้ส่งเดิม");
  const returnPackage = await findDocumentReturnPackage(connection, product.customer_id);
  const header = await insert(connection, "tm_receives", {
    receive_date: now,
    receive_code: drCode,
    customer_id: product.customer_id,
    shipper_id: source.shipper_id ?? product.shipper_id,
    recipient_id: source.recipient_id ?? product.recipient_id,
    recipient_detail_id: source.recipient_detail_id ?? product.recipient_detail_id,
    recipient_name: product.shipper_name ?? shipper.shipper_name,
    address: shipper.address,
    tel: shipper.tel,
    zip_code: shipper.zip_code,
    subdistrict_id: shipper.subdistrict_id,
    district_id: shipper.district_id,
    province_id: shipper.province_id,
    is_cod: "N",
    cod: 0,
    is_document_return: "N",
    is_pickup_customer: "N",
    is_pickup_shipper: "N",
    is_deleted: "N",
    is_approved: "N",
    from_warehouse_id: warehouseId,
    to_warehouse_id: shipper.destination_warehouse_id,
    status: "CREATE",
    create_date: now,
    is_invoices: "N",
    app_create: "WEB",
    reference_no: product.receive_code,
    is_returned: "Y",
    remark: "เอกสารส่งกลับ",
    cost: 0,
    net: 0,
    update_by_user_id: driverId,
    updated_at: now,
  });
  if (typeof source.reference_no === "string" && source.reference_no.trim()) {
    await insert(connection, "tm_receive_references", { receive_id: header.insertId, reference_no: source.reference_no });
  }
  const serialId = randomUUID();
  await insert(connection, "tm_product_actived", { serial_id: serialId, serial_no: product.serial_no, created_date: now });
  const detail = await insert(connection, "tm_receive_details", {
    receive_id: header.insertId,
    package_id: returnPackage.package_id,
    package_detail_id: null,
    package_name: returnPackage.package_name,
    qty: 1,
    cost: 0,
    weight: product.weight,
    width: product.width,
    height: product.height,
    length: product.length,
    q: product.q,
    size_type: product.size_type,
    vol: product.vol,
    updated_at: now,
  });
  await insert(connection, "tm_receive_detail_items", {
    receive_detail_id: detail.insertId,
    serial_id: serialId,
    serial_no: product.serial_no,
    is_deleted: "N",
  });
  const fields = [
    "customer_id",
    "recipient_id",
    "recipient_code",
    "recipient_detail_id",
    "recipient_detail_name",
    "shipper_id",
    "weight",
    "width",
    "height",
    "length",
    "q",
    "vol",
    "size_type",
    "customer_type",
  ];
  const copied = Object.fromEntries(fields.map((field) => [field, product[field] ?? null]));
  copied.recipient_id = product.recipient_id ?? source.recipient_id ?? null;
  copied.recipient_detail_id = product.recipient_detail_id ?? source.recipient_detail_id ?? null;
  await insert(connection, "tm_receive_serials", {
    ...copied,
    package_id: returnPackage.package_id,
    package_name: returnPackage.package_name,
    package_detail_id: null,
    package_detail_name: null,
    cost: 0,
    receive_business_id: header.insertId,
    receive_walkin_id: null,
    receive_code: drCode,
    receive_date: now,
    serial_id: serialId,
    serial_no: product.serial_no,
    from_warehouse_id: warehouseId,
    to_warehouse_id: shipper.destination_warehouse_id,
    route_id: shipper.route_id,
    shipper_name: product.recipient_name ?? source.recipient_name ?? null,
    recipient_name: product.shipper_name ?? shipper.shipper_name ?? null,
    address: shipper.address,
    tel: shipper.tel,
    zip_code: shipper.zip_code,
    district_id: shipper.district_id,
    district_name: shipper.district_name,
    subdistrict_id: shipper.subdistrict_id,
    subdistrict_name: shipper.subdistrict_name,
    province_id: shipper.province_id,
    province_name: shipper.province_name,
    item_is_deleted: "N",
    remark: "เอกสารส่งกลับ",
    cod: 0,
    is_returned: "Y",
    last_modified: now,
    source_type: "WEB",
  });
  await insert(connection, "tm_product_trucks", {
    serial_id: serialId,
    serial_no: product.serial_no,
    created_by: driverId,
    user_truck_id: driverId,
    driver_name: product.driver_name,
    truck_id: product.truck_id,
    status: "IN_TRANSIT",
    truck_load_id: product.truck_load_id,
    route_id: shipper.route_id,
    created_date: now,
  });
  await insert(connection, "tm_truck_details", {
    truck_load_id: product.truck_load_id,
    serial_id: serialId,
    serial_no: product.serial_no,
    create_date: now,
    is_receive: "N",
  });
  await insert(connection, "tm_driver_return_items", {
    serial_id: serialId,
    serial_no: product.serial_no,
    driver_id: driverId,
    return_type: "DOCUMENT",
    return_status: "PENDING",
    created_at: now,
  });
  await insertInitialProductTransactions({ conn: connection, receiveId: header.insertId, createdBy: driverId, now, sourceType: "WEB" });
  await saveDriverProductTransactionFromLast({
    connection,
    serialId,
    serialNo: product.serial_no,
    statusId: 12,
    statusMessage: "เอกสาร/พัสดุส่งกลับ",
    warehouseId,
    driverId,
    now,
  });
  await insertReceiveCreationLog({
    conn: connection,
    receiveId: header.insertId,
    receiveCode: drCode,
    customerId: product.customer_id,
    sourceType: "RETURN",
    detailCount: 1,
    itemCount: 1,
    createdBy: driverId,
    now,
  });
  return { receive_code: drCode, created: true };
}
