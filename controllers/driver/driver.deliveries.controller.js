import { documentImagesByBill } from "../../services/receive-document-images.js";
import db from "../../config/db.js";
import { toNumberOrNull } from "../../utils/input.js";
import fs from "fs/promises";
import { buildTruckVehicleSql, completeTruckIfAllReceived } from "../../utils/truck.js";
import { parseOptionalLocation } from "../../utils/location.js";
import { saveDriverDeliveryMedia } from "../../services/driver/delivery-media.js";
import { saveDriverDeliveryTransactions } from "../../services/driver/delivery-transaction.js";
import { deactivateContractorIfNoPendingTrucks } from "../../services/driver/driver-contractor.js";
import { prepareDocumentReturns, createDocumentReturns } from "./driver.document-return.controller.js";

// Resolve the whole bill even when the driver submits only some of its serials.
const documentSerialSql = `CASE WHEN import_head.is_document_return = 'Y' THEN (
  SELECT item.serial_id
  FROM tm_receive_import_details detail
  JOIN tm_receive_import_detail_items item ON item.receive_detail_id = detail.receive_detail_id
  WHERE detail.receive_id = import_head.receive_id AND detail.is_document_return = 'Y'
    AND COALESCE(item.is_deleted, 'N') = 'N'
) WHEN rs.source_type = 'WEB' AND receive_head.is_document_return = 'Y' THEN (
  SELECT item.serial_id
  FROM tm_receive_details detail
  JOIN tm_receive_detail_items item ON item.receive_detail_id = detail.receive_detail_id
  WHERE detail.receive_id = receive_head.receive_id AND item.is_document_return = 'Y'
) END AS document_serial_id`;

const billKeyOf = (row) => {
  const businessId = toNumberOrNull(row.receive_business_id);
  const walkinId = toNumberOrNull(row.receive_walkin_id);
  return businessId ? `BUSINESS:${businessId}` : `WALKIN:${walkinId}`;
};
const recipientKeyOf = (row) => {
  const address = [row.address, row.subdistrict_name, row.district_name, row.province_name, row.zip_code].map((part) => String(part ?? "").trim());
  const detailId = toNumberOrNull(row.recipient_detail_id);
  return detailId ? JSON.stringify(["detail", detailId, ...address]) : JSON.stringify(["bill", billKeyOf(row)]);
};

const buildDriverDeliveries = async (rows) => {
  const billRows = [...new Map(rows.map((row) => [billKeyOf(row), row])).values()];
  const documentImages = await documentImagesByBill(db, billRows);
  const mediaByBill = new Map();
  if (billRows.length) {
    const condition = billRows.map(() => "(receive_business_id <=> ? AND receive_walkin_id <=> ?)").join(" OR ");
    const [media] = await db.query(
      `SELECT receive_business_id, receive_walkin_id, media_type, file_path FROM tm_delivery_close_media WHERE is_deleted = 0 AND (${condition})`,
      billRows.flatMap((row) => [row.receive_business_id, row.receive_walkin_id]),
    );
    for (const item of media) {
      const key = billKeyOf(item);
      if (!mediaByBill.has(key)) mediaByBill.set(key, { proof: [], signatures: [] });
      if (item.media_type === "PROOF_IMAGE") mediaByBill.get(key).proof.push(item.file_path);
      if (item.media_type === "SIGNATURE_IMAGE") mediaByBill.get(key).signatures.push(item.file_path);
    }
  }

  const recipients = new Map();
  const serials = new Set();
  const bills = new Set();
  const trucks = new Set();
  for (const row of rows) {
    const completed = row.truck_product_status === "DELIVERED";
    if (!completed) trucks.add(row.truck_load_id);
    const serialKey = JSON.stringify([row.serial_id, row.serial_no]);
    if (serials.has(serialKey)) continue;
    serials.add(serialKey);

    const billKey = billKeyOf(row);
    if (!completed) bills.add(billKey);
    const addressParts = [row.address, row.subdistrict_name, row.district_name, row.province_name, row.zip_code].map((part) =>
      String(part ?? "").trim(),
    );
    const groupKey = recipientKeyOf(row);
    if (!recipients.has(groupKey)) {
      recipients.set(groupKey, {
        key: groupKey,
        recipientDetailId: toNumberOrNull(row.recipient_detail_id),
        name: row.recipient_name || "ไม่ระบุผู้รับ",
        address: addressParts.filter(Boolean).join(" ") || "ไม่ระบุที่อยู่",
        phones: new Set(),
        bills: new Map(),
        serialCount: 0,
      });
    }
    const recipient = recipients.get(groupKey);
    const phone = String(row.tel ?? "").trim();
    if (phone) recipient.phones.add(phone);
    if (!recipient.bills.has(billKey)) {
      recipient.bills.set(billKey, {
        key: billKey,
        receiveCode: row.receive_code,
        receiveBusinessId: row.receive_business_id,
        receiveWalkinId: row.receive_walkin_id,
        hasDocumentReturn: row.is_document_return === "Y",
        documentReturnCreated: Boolean(row.document_return_created),
        isImported: row.source_type === "IMPORT",
        documentSerialId: row.document_serial_id ?? null,
        serials: [],
        remarks: new Set(),
        documentImages: row.source_type === "WEB" ? documentImages.get(row.receive_business_id) ?? [] : [],
        media: mediaByBill.get(billKey) || { proof: [], signatures: [] },
      });
    }
    const bill = recipient.bills.get(billKey);
    bill.serials.push({ id: row.serial_id, serialNo: row.serial_no, completed });
    const remark = String(row.remark ?? "").trim();
    if (remark) bill.remarks.add(remark);
    if (!completed) recipient.serialCount += 1;
  }

  return {
    recipientCount: [...recipients.values()].filter((recipient) => recipient.serialCount > 0).length,
    billCount: bills.size,
    serialCount: [...recipients.values()].reduce((count, recipient) => count + recipient.serialCount, 0),
    truckCount: trucks.size,
    recipients: [...recipients.values()]
      .filter((recipient) => recipient.serialCount > 0)
      .map(({ bills: recipientBills, phones, ...recipient }) => ({
        ...recipient,
        phones: [...phones],
        billCount: recipientBills.size,
        bills: [...recipientBills.values()].map(({ remarks, ...bill }) => ({ ...bill, remarks: [...remarks] })),
      })),
  };
};

export const getDriverDeliverySummary = async (req, res) => {
  try {
    const driverId = toNumberOrNull(req.user?.id);
    if (!driverId) {
      return res.status(400).json({ success: false, message: "ข้อมูลผู้ขับรถไม่ถูกต้อง" });
    }
    const [[preparing]] = await db.query(
      `SELECT COUNT(*) AS truckCount
       FROM tm_trucks truck
       WHERE truck.user_truck_id = ?
         AND COALESCE(truck.is_deleted, 'N') = 'N'
         AND COALESCE(truck.is_close, 'N') <> 'Y'`,
      [driverId],
    );
    const [[delivering]] = await db.query(
      `SELECT
         COUNT(DISTINCT truck.id) AS truckCount,
         COUNT(DISTINCT CONCAT(detail.serial_id, ':', detail.serial_no)) AS totalSerialCount,
         COUNT(DISTINCT CASE WHEN delivery_close.delivery_status = 'COMPLETED'
           THEN CONCAT(detail.serial_id, ':', detail.serial_no) END) AS deliveredSerialCount
       FROM tm_trucks truck
       INNER JOIN (
         SELECT DISTINCT product.truck_load_id
         FROM tm_product_trucks product
         INNER JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
         INNER JOIN tm_receive_serials receive_serial ON receive_serial.serial_id = product.serial_id AND receive_serial.serial_no = product.serial_no
         WHERE product.status = 'IN_TRANSIT'
           AND (receive_serial.item_is_deleted IS NULL OR receive_serial.item_is_deleted = '' OR receive_serial.item_is_deleted = '0'
                OR LOWER(receive_serial.item_is_deleted) IN ('false', 'n', 'no'))
       ) active_truck ON active_truck.truck_load_id = truck.id
       INNER JOIN tm_truck_details detail ON detail.truck_load_id = truck.id
       LEFT JOIN tm_delivery_close delivery_close
         ON delivery_close.truck_load_id = detail.truck_load_id
         AND delivery_close.serial_id = detail.serial_id
         AND delivery_close.serial_no = detail.serial_no
       WHERE truck.user_truck_id = ?
         AND truck.status = 'DC_TRUCK' AND truck.is_close = 'Y' AND truck.is_go = 'Y'
         AND COALESCE(truck.is_deleted, 'N') = 'N'`,
      [driverId],
    );
    return res.json({
      success: true,
      data: {
        preparingTruckCount: Number(preparing.truckCount),
        truckCount: Number(delivering.truckCount),
        totalSerialCount: Number(delivering.totalSerialCount),
        deliveredSerialCount: Number(delivering.deliveredSerialCount),
      },
    });
  } catch (error) {
    console.error("getDriverDeliverySummary error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดข้อมูลสรุปการนำจ่ายได้" });
  }
};

export const getDriverDeliveries = async (req, res) => {
  try {
    const driverId = toNumberOrNull(req.user?.id);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!driverId || !warehouseId) {
      return res.status(400).json({ success: false, message: "ข้อมูลผู้ขับรถไม่ถูกต้อง" });
    }
    const recipientDetailId = toNumberOrNull(req.query.recipient_detail_id);
    const receiveBusinessId = toNumberOrNull(req.query.receive_business_id);
    const receiveWalkinId = toNumberOrNull(req.query.receive_walkin_id);
    const hasRecipientFilter = "recipient_detail_id" in req.query || "receive_business_id" in req.query || "receive_walkin_id" in req.query;
    if (hasRecipientFilter && !recipientDetailId && !receiveBusinessId && !receiveWalkinId) {
      return res.status(400).json({ success: false, message: "ข้อมูลผู้รับไม่ถูกต้อง" });
    }
    const recipientFilter = recipientDetailId
      ? { sql: " AND rs.recipient_detail_id = ?", params: [recipientDetailId] }
      : receiveBusinessId
        ? { sql: " AND rs.receive_business_id = ?", params: [receiveBusinessId] }
        : receiveWalkinId
          ? { sql: " AND rs.receive_walkin_id = ?", params: [receiveWalkinId] }
          : { sql: "", params: [] };

    const [rows] = await db.query(
      `SELECT truck.id AS truck_load_id, rs.source_type, rs.receive_business_id, rs.receive_walkin_id, rs.receive_code,
              rs.serial_id, rs.serial_no, rs.recipient_detail_id, rs.recipient_name, product.status AS truck_product_status,
              rs.address, rs.subdistrict_name, rs.district_name, rs.province_name, rs.zip_code, rs.tel, rs.remark,
              CASE WHEN rs.source_type = 'IMPORT' THEN import_head.is_document_return ELSE receive_head.is_document_return END AS is_document_return,
              ${documentSerialSql},
              EXISTS(SELECT 1 FROM tm_receives dr WHERE dr.receive_code = CONCAT('DR-', SUBSTRING(rs.receive_code, 4)) AND dr.reference_no = rs.receive_code) AS document_return_created
       FROM tm_trucks truck
       INNER JOIN tm_product_trucks product ON product.truck_load_id = truck.id
       LEFT JOIN tm_product_actived active
         ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       LEFT JOIN tm_delivery_close close_status
         ON close_status.serial_id = product.serial_id AND close_status.serial_no = product.serial_no
         AND close_status.truck_load_id = product.truck_load_id AND close_status.delivery_status = 'COMPLETED'
       INNER JOIN tm_receive_serials rs
         ON rs.serial_id = product.serial_id AND rs.serial_no = product.serial_no
       LEFT JOIN tm_receives receive_head ON rs.source_type <> 'IMPORT' AND receive_head.receive_id = rs.receive_business_id
       LEFT JOIN tm_receive_import_head import_head ON rs.source_type = 'IMPORT' AND import_head.receive_id = rs.receive_business_id
       WHERE truck.user_truck_id = ? AND truck.warehouse_id = ?
         AND truck.status = 'DC_TRUCK' AND truck.is_close = 'Y' AND truck.is_go = 'Y'
         AND UPPER(COALESCE(rs.receive_code, '')) NOT LIKE 'RO-%'
         AND UPPER(COALESCE(rs.receive_code, '')) NOT LIKE 'DR-%'
         AND COALESCE(truck.is_deleted, 'N') = 'N'
         AND ((product.status = 'IN_TRANSIT' AND active.serial_id IS NOT NULL)
           OR (product.status = 'DELIVERED' AND active.serial_id IS NULL AND close_status.serial_id IS NOT NULL))
         AND (rs.item_is_deleted IS NULL OR rs.item_is_deleted = '' OR rs.item_is_deleted = '0'
              OR LOWER(rs.item_is_deleted) IN ('false', 'n', 'no'))
       ${recipientFilter.sql}
       ORDER BY rs.recipient_name, rs.receive_code, rs.serial_no, CASE WHEN product.status = 'IN_TRANSIT' THEN 0 ELSE 1 END`,
      [driverId, warehouseId, ...recipientFilter.params],
    );

    const data = await buildDriverDeliveries(rows);
    if (hasRecipientFilter && data.recipients.length !== 1) {
      return res.status(404).json({ success: false, message: "ไม่พบข้อมูลผู้รับที่กำลังนำจ่าย" });
    }
    return res.json({ success: true, data });
  } catch (error) {
    console.error("getDriverDeliveries error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการสินค้าบนรถได้" });
  }
};

export const completeDriverDeliveries = async (req, res) => {
  let connection;
  const createdFiles = [];
  let committed = false;
  try {
    const driverId = toNumberOrNull(req.user?.id);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    let serials;
    let documentReturns;
    try {
      serials = JSON.parse(req.body.serials || "[]");
      documentReturns = JSON.parse(req.body.document_returns || "[]");
    } catch {
      serials = [];
      documentReturns = [];
    }
    if (
      !driverId ||
      !warehouseId ||
      !Array.isArray(serials) ||
      !serials.length ||
      !Array.isArray(documentReturns) ||
      serials.length > 1000 ||
      serials.some((item) => !item?.serial_id || !item?.serial_no || typeof item.serial_no !== "string")
    ) {
      return res.status(400).json({ success: false, message: "กรุณาเลือก SN ที่ต้องการปิดงาน" });
    }
    const pairs = serials.map((item) => [String(item.serial_id), item.serial_no]);
    if (new Set(pairs.map((pair) => JSON.stringify(pair))).size !== pairs.length)
      return res.status(400).json({ success: false, message: "พบ SN ซ้ำในรายการ" });
    const location = parseOptionalLocation({
      latitude: req.body.lat,
      longitude: req.body.lng,
      accuracy: req.body.accuracy_m,
      maxAccuracy: 999999.99,
    });
    if (location === false) {
      return res.status(400).json({ success: false, message: "ข้อมูลพิกัดไม่ถูกต้อง" });
    }
    const { latitude: lat = null, longitude: lng = null, accuracy = null } = location || {};
    const proof = req.files?.proof_images || [];
    const signature = req.files?.sign_images || [];
    connection = await db.getConnection();
    await connection.beginTransaction();
    const placeholders = pairs.map(() => "(?, ?)").join(", ");
    const params = pairs.flat();
    const [products] = await connection.query(
      `SELECT rs.*, product.id AS product_truck_id, product.truck_load_id, product.serial_id, product.serial_no,
              product.user_truck_id, product.driver_name, product.truck_id, product.route_id AS parcel_route_id,
              truck.route_id AS truck_route_id, truck.to_warehouse_id AS truck_to_warehouse_id,
              rs.receive_business_id, rs.receive_walkin_id, rs.receive_code, rs.recipient_detail_id,
              rs.address, rs.subdistrict_name, rs.district_name, rs.province_name, rs.zip_code,
              rs.to_warehouse_id AS parcel_to_warehouse_id,
              CASE WHEN rs.source_type = 'IMPORT' THEN import_head.is_document_return ELSE receive_head.is_document_return END AS is_document_return,
              ${documentSerialSql},
              EXISTS(SELECT 1 FROM tm_receives dr WHERE dr.receive_code = CONCAT('DR-', SUBSTRING(rs.receive_code, 4)) AND dr.reference_no = rs.receive_code) AS document_return_created,
              ${buildTruckVehicleSql().licensePlate} AS truck_license_plate,
              ${buildTruckVehicleSql().licensePlateProvinceId} AS license_plate_province_id
       FROM tm_product_trucks product
       JOIN tm_trucks truck ON truck.id = product.truck_load_id
       JOIN tm_product_actived active ON active.serial_id = product.serial_id AND active.serial_no = product.serial_no
       JOIN tm_receive_serials rs ON rs.serial_id = product.serial_id AND rs.serial_no = product.serial_no
       LEFT JOIN tm_receives receive_head ON rs.source_type <> 'IMPORT' AND receive_head.receive_id = rs.receive_business_id
       LEFT JOIN tm_receive_import_head import_head ON rs.source_type = 'IMPORT' AND import_head.receive_id = rs.receive_business_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = product.truck_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       WHERE (product.serial_id, product.serial_no) IN (${placeholders}) AND product.status = 'IN_TRANSIT'
         AND truck.user_truck_id = ? AND truck.warehouse_id = ? AND truck.status = 'DC_TRUCK'
         AND UPPER(COALESCE(rs.receive_code, '')) NOT LIKE 'RO-%'
         AND UPPER(COALESCE(rs.receive_code, '')) NOT LIKE 'DR-%'
         AND truck.is_close = 'Y' AND truck.is_go = 'Y' AND COALESCE(truck.is_deleted, 'N') = 'N'
         AND (rs.item_is_deleted IS NULL OR rs.item_is_deleted = '' OR rs.item_is_deleted = '0' OR LOWER(rs.item_is_deleted) IN ('false', 'n', 'no'))
       FOR UPDATE`,
      [...params, driverId, warehouseId],
    );
    if (
      products.length !== pairs.length ||
      new Set(products.map((row) => JSON.stringify([String(row.serial_id), row.serial_no]))).size !== pairs.length ||
      new Set(products.map(recipientKeyOf)).size !== 1
    ) {
      const error = new Error("รายการเปลี่ยนแปลงแล้ว หรือ SN ไม่ได้อยู่ในงานของผู้รับรายนี้ กรุณาโหลดใหม่");
      error.status = 409;
      throw error;
    }
    const [last] = await connection.query(
      `SELECT serial_id, serial_no FROM tm_product_transactions_last WHERE (serial_id, serial_no) IN (${placeholders}) FOR UPDATE`,
      params,
    );
    if (last.length !== pairs.length || new Set(last.map((row) => JSON.stringify([String(row.serial_id), row.serial_no]))).size !== pairs.length) {
      const error = new Error("ไม่พบสถานะล่าสุดของ SN บางรายการ");
      error.status = 409;
      throw error;
    }
    const bills = [...new Map(products.map((row) => [billKeyOf(row), row])).values()].sort((a, b) => billKeyOf(a).localeCompare(billKeyOf(b)));
    const selectedDocumentProducts = prepareDocumentReturns({ documentReturns, bills, products });
    const now = new Date();
    await saveDriverDeliveryMedia({ connection, bills, proof, signature, createdFiles, driverId, now });
    await saveDriverDeliveryTransactions({ connection, products, now, lat, lng, accuracy, driverId, warehouseId });
    const documentReturnsCreated = await createDocumentReturns({ connection, products: selectedDocumentProducts, driverId, warehouseId, now });
    const truckIds = [...new Set(products.map((product) => product.truck_load_id))];
    for (const truckId of truckIds) {
      await completeTruckIfAllReceived(connection, truckId);
    }
    await deactivateContractorIfNoPendingTrucks(connection, driverId);
    await connection.commit();
    committed = true;
    return res.json({ success: true, message: "บันทึกการจัดส่งสำเร็จ", data: { document_returns: documentReturnsCreated } });
  } catch (error) {
    if (!committed) {
      await connection?.rollback().catch(() => {});
      await Promise.all(createdFiles.map((file) => fs.unlink(file).catch(() => {})));
    }
    console.error("completeDriverDeliveries error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถบันทึกการจัดส่งได้" });
  } finally {
    connection?.release();
  }
};
