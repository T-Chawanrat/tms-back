import { saveDocumentImages, removeDocumentImages } from "../../services/receive-document-images.js";
import db from "../../config/db.js";
import { cleanTel, cleanText, toNumberOrNull, toNumberOrZero, toYN } from "../../utils/input.js";
import { formatDateOnly } from "../../utils/format-date.js";

import { buildInsertSql } from "../../utils/sql.js";

import {
  generateReceiveCode,
  getFromWarehouseIdByShipper,
  getToWarehouseIdByRecipientDetail,
  validatePickupRoute,
  normalizePackageRows,
  getSafeQty,
  buildReceiveDetailData,
  buildReceiveDetailItems,
  createActiveSerialOrThrow,
  insertCreateReceiveSerials,
  insertCreateProductTransactions,
} from "../../services/receive.js";
import { getPickupAssignment } from "../../services/pickup-assignment.js";
import { insertReceiveCreationLog } from "../../services/receive-creation-log.js";

export const createReceive = async (req, res) => {
  const conn = await db.getConnection();
  const writtenImages = [];
  let transactionStarted = false;

  try {
    if (!req.user) {
      return res.status(401).json({
        message: "unauthorized",
      });
    }

    const isCustomer = Number(req.user.role_id) === 2;
    const userId = toNumberOrNull(req.user.user_id ?? req.user.id ?? req.user.people_id ?? req.user.employee_id);

    const body = req.body || {};
    const receiveHeader = body.receiveHeader || body;
    const packageRows = normalizePackageRows(body.packageRows);

    const finalCustomerId = isCustomer ? toNumberOrNull(req.user.customer_id) : toNumberOrNull(receiveHeader.customer_id);

    const shipperId = toNumberOrNull(receiveHeader.shipper_id);

    const recipientId = toNumberOrNull(receiveHeader.recipient_id);

    const recipientDetailId = toNumberOrNull(receiveHeader.recipient_detail_id);
    const assignedWarehouseId = toNumberOrNull(receiveHeader.assigned_warehouse_id);
    const finalIsPickupCustomer = toYN(receiveHeader.is_pickup_customer) === "Y" ? "Y" : "N";
    const finalIsPickupShipper = toYN(receiveHeader.is_pickup_shipper) === "Y" ? "Y" : "N";

    if (!finalCustomerId) {
      return res.status(400).json({
        message: "กรุณาเลือกเจ้าของงาน",
      });
    }

    if (!shipperId) {
      return res.status(400).json({
        message: "กรุณาเลือกผู้ส่ง",
      });
    }

    if (!recipientId) {
      return res.status(400).json({
        message: "กรุณาเลือกผู้รับ",
      });
    }

    if (!recipientDetailId) {
      return res.status(400).json({
        message: "กรุณาเลือกที่อยู่ผู้รับ",
      });
    }

    if (finalIsPickupCustomer === "Y" && finalIsPickupShipper === "Y") {
      return res.status(400).json({
        message: "เลือกจุดรับพัสดุได้เพียงหนึ่งจุดเท่านั้น (ลูกค้าหรือผู้ส่ง)",
      });
    }

    if (finalIsPickupCustomer === "N" && finalIsPickupShipper === "N" && !assignedWarehouseId) {
      return res.status(400).json({
        message: "กรุณาเลือกคลังดูแลงาน",
      });
    }

    if (!cleanText(receiveHeader.recipient_name)) {
      return res.status(400).json({
        message: "กรุณาระบุชื่อผู้รับ",
      });
    }

    if (!cleanText(receiveHeader.address)) {
      return res.status(400).json({
        message: "กรุณาระบุที่อยู่ผู้รับ",
      });
    }

    if (packageRows.length === 0) {
      return res.status(400).json({
        message: "กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ",
      });
    }

    const finalIsDocumentReturn = toYN(receiveHeader.is_document_return);
    const documentNumber = finalIsDocumentReturn === "Y" ? receiveHeader.document_item_number : null;
    if (finalIsDocumentReturn === "Y") {
      // Match buildReceiveDetailItems: a scanned barcode produces one item.
      const count = packageRows.reduce((sum, row) => sum + (cleanText(row.barcode) ? 1 : getSafeQty(row.qty)), 0);
      if (packageRows.length !== body.packageRows.length || !Number.isSafeInteger(documentNumber) ||
          documentNumber < 1 || documentNumber > count) {
        return res.status(400).json({ message: "กรุณาเลือก SN สำหรับเอกสารรับกลับ 1 ชิ้น" });
      }
    }

    const paymentTypeId = toNumberOrNull(receiveHeader.payment_type_id);
    if (!Number.isSafeInteger(paymentTypeId) || !String(receiveHeader.payment_type_id).trim()) {
      return res.status(400).json({ message: "กรุณาเลือกประเภทการจ่าย" });
    }
    const [[payment]] = await conn.query("SELECT id FROM mm_payments WHERE id = ?", [paymentTypeId]);
    if (!payment) return res.status(400).json({ message: "ไม่พบประเภทการจ่ายที่เลือก" });

    await conn.beginTransaction();
    transactionStarted = true;
    const now = new Date();

    const receiveCode = await generateReceiveCode(conn, finalCustomerId);

    const fromWarehouseId = await getFromWarehouseIdByShipper(conn, shipperId);

    const toWarehouseId = await getToWarehouseIdByRecipientDetail(conn, recipientDetailId);

    const finalIsCod = toYN(receiveHeader.is_cod);

    const pickupSource = finalIsPickupCustomer === "Y" ? "CUSTOMER" : finalIsPickupShipper === "Y" ? "SHIPPER" : null;
    const pickupAssignment = pickupSource
      ? await getPickupAssignment(conn, pickupSource, pickupSource === "CUSTOMER" ? finalCustomerId : shipperId)
      : null;

    if (pickupSource) {
      await validatePickupRoute(conn, pickupSource, pickupSource === "CUSTOMER" ? finalCustomerId : shipperId, pickupAssignment);
    }

    const finalAssignedWarehouseId = pickupAssignment?.warehouse_id || assignedWarehouseId;
    const productTable = pickupSource ? "tm_product_shippers" : "tm_product_customers";

    const finalDocumentReturnId =
      finalIsDocumentReturn === "Y" ? toNumberOrNull(receiveHeader.document_return_id ?? receiveHeader.document_return) : null;

    const totalCost = toNumberOrZero(receiveHeader.net ?? receiveHeader.cost ?? receiveHeader.totalPrice ?? body.totalPrice);

    const referenceNo = cleanText(receiveHeader.reference_no);

    const receiveData = {
      receive_date: now,
      receive_code: receiveCode,

      customer_id: finalCustomerId,
      shipper_id: shipperId,
      recipient_id: recipientId,
      recipient_detail_id: recipientDetailId,

      recipient_name: cleanText(receiveHeader.recipient_name),

      address: cleanText(receiveHeader.address),

      province_id: toNumberOrNull(receiveHeader.province_id),

      district_id: toNumberOrNull(receiveHeader.district_id),

      subdistrict_id: toNumberOrNull(receiveHeader.subdistrict_id),

      zip_code: cleanText(receiveHeader.zip_code),

      tel: cleanTel(receiveHeader.tel),

      delivery_date: formatDateOnly(receiveHeader.delivery_date),

      is_cod: finalIsCod,

      cod: finalIsCod === "Y" ? toNumberOrZero(receiveHeader.cod) : 0,

      is_document_return: finalIsDocumentReturn,

      is_pickup_customer: finalIsPickupCustomer,
      is_pickup_shipper: finalIsPickupShipper,

      document_return_id: finalDocumentReturnId,

      payment_type_id: paymentTypeId,

      is_deleted: "N",
      is_approved: "N",
      approve_date: null,
      approve_people_id: null,

      from_warehouse_id: fromWarehouseId,

      to_warehouse_id: toWarehouseId,

      status: "CREATE",
      create_date: now,

      is_invoices: "N",
      app_create: "WEB",

      reference_no: referenceNo,
      is_returned: "N",

      remark: cleanText(receiveHeader.remark),

      cost: totalCost,
      net: totalCost,

      update_by_user_id: userId,

      updated_at: now,
    };

    /*
    |--------------------------------------------------------------------------
    | 1. สร้างหัวบิล
    |--------------------------------------------------------------------------
    */
    const insertReceive = buildInsertSql("tm_receives", receiveData);

    const [receiveResult] = await conn.query(insertReceive.sql, insertReceive.values);

    const receiveId = receiveResult.insertId;

    /*
    |--------------------------------------------------------------------------
    | 2. บันทึกเลขอ้างอิงของบิล
    |--------------------------------------------------------------------------
    | tm_receive_references:
    | - reference_id เป็น AUTO_INCREMENT
    | - reference_no มาจากหน้าสร้างบิล
    | - receive_id คือ tm_receives.receive_id
    |--------------------------------------------------------------------------
    */
    if (referenceNo) {
      const receiveReferenceData = {
        reference_no: referenceNo,
        receive_id: receiveId,
      };

      const insertReceiveReference = buildInsertSql("tm_receive_references", receiveReferenceData);

      await conn.query(insertReceiveReference.sql, insertReceiveReference.values);
    }

    let receiveDetailCount = 0;
    let receiveItemCount = 0;
    let autoSerialRunning = 1;

    /*
    |--------------------------------------------------------------------------
    | 4. สร้างรายละเอียดสินค้าและ Serial รายชิ้น
    |--------------------------------------------------------------------------
    */
    for (const row of packageRows) {
      const detailData = buildReceiveDetailData({
        receiveId,
        row,
        now,
      });

      const insertDetail = buildInsertSql("tm_receive_details", detailData);

      const [detailResult] = await conn.query(insertDetail.sql, insertDetail.values);

      const receiveDetailId = detailResult.insertId;

      receiveDetailCount += 1;

      const builtItems = buildReceiveDetailItems({
        receiveCode,
        receiveDetailId,
        row,
        startRunning: autoSerialRunning,
      });

      const detailItems = builtItems.items;

      autoSerialRunning = builtItems.nextRunning;

      for (const item of detailItems) {
        const productSerial = await createActiveSerialOrThrow(conn, item.serial_no, now);

        const finalItem = {
          ...item,
          serial_id: productSerial.serial_id,
          is_document_return: receiveItemCount + 1 === documentNumber ? "Y" : "N",
          serial_no: productSerial.serial_no,
        };

        const insertItem = buildInsertSql("tm_receive_detail_items", finalItem);

        await conn.query(insertItem.sql, insertItem.values);

        receiveItemCount += 1;
      }
    }

    /*
    |--------------------------------------------------------------------------
    | 5. รวมข้อมูลลง tm_receive_serials
    |--------------------------------------------------------------------------
    | receive_business_id = receiveId
    | source_type = WEB
    | customer_type = BUSINESS
    |--------------------------------------------------------------------------
    */
    await insertCreateReceiveSerials(conn, receiveId, "WEB", now, finalAssignedWarehouseId, productTable, pickupAssignment?.pickup_route_id, pickupSource);

    await insertCreateProductTransactions({
      conn,
      receiveId,
      createdBy: userId,
      now,
    });

    await insertReceiveCreationLog({
      conn,
      receiveId,
      receiveCode,
      customerId: finalCustomerId,
      sourceType: "WEB",
      detailCount: receiveDetailCount,
      itemCount: receiveItemCount,
      createdBy: userId,
      now,
    });

    /*
    |--------------------------------------------------------------------------
    | 6. ยืนยันข้อมูลทั้งหมด
    |--------------------------------------------------------------------------
    */
    await saveDocumentImages(conn, receiveId, userId, req.documentImages, writtenImages);
    await conn.commit();
    transactionStarted = false;

    return res.status(201).json({
      message: "created",
      receive_id: receiveId,
      receive_code: receiveCode,
      from_warehouse_id: fromWarehouseId,
      to_warehouse_id: toWarehouseId,
      receive_detail_count: receiveDetailCount,
      receive_item_count: receiveItemCount,
    });
  } catch (error) {
    if (transactionStarted) {
      try {
        await conn.rollback();
      } finally {
        await removeDocumentImages(writtenImages);
      }
    }

    console.error("CREATE RECEIVE ERROR:", error);

    const statusCode = error.statusCode || error.status || 500;

    return res.status(statusCode).json({
      message: error.message || "create receive failed",
    });
  } finally {
    conn.release();
  }
};
