import { createHash, randomUUID } from "crypto";
import { buildInsertSql } from "../utils/sql.js";
import { insertInitialProductTransactions } from "./product-transaction.js";
import { insertReceiveCreationLog } from "./receive-creation-log.js";
import { saveDriverProductTransactionFromLast } from "./driver/driver.product-transaction.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const nextReturnOrderCode = (sourceCode, existingCodes) => {
  const prefix = `RO-${sourceCode.slice(3)}/`;
  if (prefix.length + 2 > 50) throw fail("เลขบิลต้นทางยาวเกินกว่าจะสร้างเลข RO ได้", 409);
  const lastNumber = existingCodes.reduce((max, value) => {
    const existingCode = String(value || "");
    const suffix = existingCode.startsWith(prefix) ? existingCode.slice(prefix.length) : "";
    return /^\d{2}$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
  }, 0);
  if (lastNumber >= 99) throw fail("บิลนี้สร้าง RO ครบ 99 ครั้งแล้ว", 409);
  return `${prefix}${String(lastNumber + 1).padStart(2, "0")}`;
};
const insert = async (connection, table, data) => {
  const { sql, values } = buildInsertSql(table, data);
  const [result] = await connection.query(sql, values);
  return result;
};

// RO only: the caller supplies an authenticated admin and their current warehouse.
// DR has different prerequisites and must not use this flow unchanged.
export async function createReturnOrder({ connection, userId, warehouseId, receiveCode, serialNos }) {
  const code = String(receiveCode || "").trim();
  if (!code.startsWith("DO-") || !Array.isArray(serialNos) || !serialNos.length || serialNos.length > 500) {
    throw fail("กรุณาเลือกบิล DO และรายการ SN ที่ต้องการส่งคืน");
  }
  const serials = serialNos.map((value) => typeof value === "string" ? value.trim() : "");
  if (serials.some((value) => !value) || new Set(serials).size !== serials.length) throw fail("รายการ SN ไม่ถูกต้องหรือซ้ำกัน");
  let started = false;
  let lockName;
  let locked = false;
  try {
    await connection.beginTransaction();
    started = true;
    const now = new Date();
    const [products] = await connection.query(
      `SELECT rs.*, pw.id AS warehouse_product_id, pw.now_warehouse_id
       FROM tm_receive_serials rs
       JOIN tm_product_actived a ON a.serial_id = rs.serial_id AND a.serial_no = rs.serial_no
       JOIN tm_product_warehouses pw ON pw.serial_id = rs.serial_id AND pw.serial_no = rs.serial_no
       WHERE rs.receive_code = ? AND rs.serial_no IN (${serials.map(() => "?").join(",")})
         AND pw.now_warehouse_id = ? AND COALESCE(rs.item_is_deleted, 'N') = 'N'
       FOR UPDATE`,
      [code, ...serials, warehouseId],
    );
    if (products.length !== serials.length || new Set(products.map((p) => p.serial_no)).size !== serials.length) {
      throw fail("พบ SN ที่ไม่อยู่ในคลังนี้ ไม่ active หรือข้อมูลซ้ำ กรุณาตรวจสอบอีกครั้ง", 409);
    }
    const first = products[0];
    if (!first.receive_business_id || !first.shipper_id || !first.customer_id ||
        products.some((p) => p.receive_business_id !== first.receive_business_id || p.customer_id !== first.customer_id || p.shipper_id !== first.shipper_id || p.source_type !== first.source_type)) {
      throw fail("ข้อมูลบิลต้นทางไม่ครบหรือ SN ไม่ได้อยู่ในบิลเดียวกัน", 409);
    }
    const sourceTable = first.source_type === "IMPORT" ? "tm_receive_import_head" : "tm_receives";
    if (!["WEB", "API", "IMPORT"].includes(first.source_type)) throw fail("ไม่ทราบประเภทบิลต้นทาง", 409);
    const [[source]] = await connection.query(`SELECT * FROM ${sourceTable} WHERE receive_id = ? AND receive_code = ? FOR UPDATE`, [first.receive_business_id, code]);
    if (!source) throw fail("ไม่พบหัวบิลต้นทาง", 409);
    const [[recipient]] = source.recipient_id
      ? await connection.query("SELECT recipient_code FROM mm_recipients WHERE recipient_id = ?", [source.recipient_id])
      : [[null]];
    const [[recipientDetail]] = source.recipient_detail_id
      ? await connection.query("SELECT recipient_detail_name FROM mm_recipient_details WHERE recipient_detail_id = ? AND recipient_id = ?", [source.recipient_detail_id, source.recipient_id])
      : [[null]];
    const [[shipper]] = await connection.query(
      `SELECT s.shipper_id, s.shipper_name, s.address, s.tel, s.zip_code, s.subdistrict_id, s.district_id, s.province_id,
              a.subdistrict_name, a.district_name, a.province_name,
              a.warehouse_id AS destination_warehouse_id, route.route_id
       FROM mm_shippers s
       LEFT JOIN mm_master_addresses a ON a.subdistrict_id = s.subdistrict_id
       LEFT JOIN mm_route_details rd ON rd.subdistrict_id = s.subdistrict_id
       LEFT JOIN mm_routes route ON route.route_id = rd.route_id AND route.is_deleted = 'N'
       WHERE s.shipper_id = ? LIMIT 1`,
      [first.shipper_id],
    );
    if (!shipper?.destination_warehouse_id || !shipper.route_id) throw fail("ไม่พบคลังหรือสายรถปลายทางของผู้ส่งเดิม", 409);
    const [[customer]] = await connection.query("SELECT code FROM mm_customers WHERE id = ?", [first.customer_id]);
    if (!customer?.code) throw fail("ไม่พบรหัสเจ้าของงาน", 409);
    const prefix = `RO-${code.slice(3)}/`;
    if (prefix.length + 2 > 50) throw fail("เลขบิลต้นทางยาวเกินกว่าจะสร้างเลข RO ได้", 409);
    lockName = `ro_${createHash("sha256").update(code).digest("hex").slice(0, 60)}`;
    const [[lock]] = await connection.query("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (Number(lock?.acquired) !== 1) throw fail("ไม่สามารถสร้างเลข RO ได้ กรุณาลองใหม่", 409);
    locked = true;
    const [existing] = await connection.query(
      "SELECT receive_code FROM tm_receives WHERE LEFT(receive_code, CHAR_LENGTH(?)) = ? FOR UPDATE",
      [prefix, prefix],
    );
    const roCode = nextReturnOrderCode(code, existing.map((row) => row.receive_code));
    const header = await insert(connection, "tm_receives", {
      receive_date: now, receive_code: roCode, customer_id: source.customer_id,
      shipper_id: source.shipper_id, recipient_id: source.recipient_id, recipient_detail_id: source.recipient_detail_id,
      recipient_name: first.shipper_name ?? shipper.shipper_name, address: shipper.address, province_id: shipper.province_id,
      district_id: shipper.district_id, subdistrict_id: shipper.subdistrict_id, zip_code: shipper.zip_code, tel: shipper.tel,
      is_cod: "N", cod: 0, is_document_return: "N", is_pickup_customer: "N", is_pickup_shipper: "N",
      is_deleted: "N", is_approved: "N", from_warehouse_id: warehouseId, to_warehouse_id: shipper.destination_warehouse_id,
      status: "CREATE", create_date: now, is_invoices: "N", app_create: "WEB", reference_no: code,
      is_returned: "Y", remark: source.remark, cost: 0, net: 0, update_by_user_id: userId, updated_at: now,
    });
    if (typeof source.reference_no === "string" && source.reference_no.trim()) {
      await insert(connection, "tm_receive_references", { receive_id: header.insertId, reference_no: source.reference_no });
    }
    const newSerials = [];
    for (const product of products) {
      const [last] = await connection.query("SELECT id FROM tm_product_transactions_last WHERE serial_id = ? AND serial_no = ? FOR UPDATE", [product.serial_id, product.serial_no]);
      if (last.length !== 1) throw fail(`ไม่พบสถานะล่าสุดหรือพบข้อมูลซ้ำของ ${product.serial_no}`, 409);
      await saveDriverProductTransactionFromLast({ connection, serialId: product.serial_id, serialNo: product.serial_no, statusId: 12, statusMessage: "เอกสาร/พัสดุส่งกลับ", warehouseId, driverId: userId, now });
      await connection.query("UPDATE tm_receive_serials SET is_returned = 'Y' WHERE serial_id = ? AND serial_no = ?", [product.serial_id, product.serial_no]);
      const [removed] = await connection.query("DELETE FROM tm_product_actived WHERE serial_id = ? AND serial_no = ?", [product.serial_id, product.serial_no]);
      if (removed.affectedRows !== 1) throw fail("SN ถูกจัดการแล้ว", 409);
      const newId = randomUUID();
      await insert(connection, "tm_product_actived", { serial_id: newId, serial_no: product.serial_no, created_date: now });
      const detail = await insert(connection, "tm_receive_details", {
        receive_id: header.insertId, package_id: product.package_id, package_detail_id: product.package_detail_id,
        package_name: product.package_name, qty: 1, cost: 0, weight: product.weight, width: product.width,
        height: product.height, length: product.length, q: product.q, size_type: product.size_type, vol: product.vol, updated_at: now,
      });
      await insert(connection, "tm_receive_detail_items", { receive_detail_id: detail.insertId, serial_id: newId, serial_no: product.serial_no, is_deleted: "N" });
      const fields = ["package_id", "package_name", "package_detail_id", "package_detail_name", "customer_id", "recipient_id", "recipient_code", "recipient_name", "recipient_detail_id", "recipient_detail_name", "shipper_id", "shipper_name", "address", "province_id", "province_name", "district_id", "district_name", "subdistrict_id", "subdistrict_name", "zip_code", "tel", "weight", "width", "height", "length", "q", "vol", "size_type", "customer_type"];
      const copied = Object.fromEntries(fields.map((field) => [field, product[field] ?? null]));
      copied.recipient_id = product.recipient_id ?? source.recipient_id ?? null;
      copied.recipient_detail_id = product.recipient_detail_id ?? source.recipient_detail_id ?? null;
      copied.recipient_code = product.recipient_code ?? recipient?.recipient_code ?? null;
      copied.recipient_detail_name = product.recipient_detail_name ?? recipientDetail?.recipient_detail_name ?? null;
      copied.shipper_name = product.recipient_name ?? source.recipient_name ?? null;
      copied.recipient_name = product.shipper_name ?? shipper.shipper_name ?? null;
      await insert(connection, "tm_receive_serials", {
        ...copied, receive_business_id: header.insertId, receive_walkin_id: null, receive_code: roCode,
        receive_date: now, serial_id: newId, serial_no: product.serial_no, cost: 0,
        from_warehouse_id: warehouseId, to_warehouse_id: shipper.destination_warehouse_id, route_id: shipper.route_id,
        address: shipper.address, tel: shipper.tel, zip_code: shipper.zip_code,
        district_id: shipper.district_id, district_name: shipper.district_name,
        subdistrict_id: shipper.subdistrict_id, subdistrict_name: shipper.subdistrict_name,
        province_id: shipper.province_id, province_name: shipper.province_name,
        item_is_deleted: "N", remark: product.remark, cod: 0, is_returned: "Y", last_modified: now, source_type: "WEB",
      });
      const [updated] = await connection.query(
        "UPDATE tm_product_warehouses SET serial_id = ?, to_warehouse_id = ?, route_id = ?, resend_date = NULL WHERE id = ? AND serial_id = ? AND serial_no = ? AND now_warehouse_id = ?",
        [newId, shipper.destination_warehouse_id, shipper.route_id, product.warehouse_product_id, product.serial_id, product.serial_no, warehouseId],
      );
      if (updated.affectedRows !== 1) throw fail("รายการสินค้าในคลังเปลี่ยนแปลงแล้ว", 409);
      newSerials.push({ serialId: newId, serialNo: product.serial_no });
    }
    await insertInitialProductTransactions({ conn: connection, receiveId: header.insertId, createdBy: userId, now, sourceType: "WEB" });
    for (const item of newSerials) {
      await saveDriverProductTransactionFromLast({ connection, serialId: item.serialId, serialNo: item.serialNo, statusId: 4, statusMessage: "พัสดุถึงศูนย์", warehouseId, driverId: userId, now });
    }
    await insertReceiveCreationLog({ conn: connection, receiveId: header.insertId, receiveCode: roCode, customerId: first.customer_id, sourceType: "RETURN", detailCount: products.length, itemCount: products.length, createdBy: userId, now });
    await connection.commit();
    started = false;
    return { receive_id: header.insertId, receive_code: roCode, source_receive_code: code, serial_count: products.length };
  } catch (error) {
    if (started) await connection.rollback();
    throw error;
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => undefined);
  }
}
