import db from "../../config/db.js";
import { randomUUID } from "crypto";
import { buildInsertSql } from "../../utils/sql.js";
import { formatReceiveCodeDate, padRunningNumber } from "../../utils/code.js";
import { saveDriverProductTransactionFromLast } from "../../services/driver/driver.product-transaction.js";
import { insertInitialProductTransactions } from "../../services/product-transaction.js";
import { insertReceiveCreationLog } from "../../services/receive-creation-log.js";
import { emitDeliveryIssue, emitDeliveryIssueInbox, emitDriverDeliveryIssueInbox } from "../../services/realtime/socket.js";
import { completeTruckIfAllReceived } from "../../utils/truck.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const insert = async (conn, table, data) => {
  const { sql, values } = buildInsertSql(table, data);
  return (await conn.query(sql, values))[0];
};

// Close the original DO and create the RO and return-truck header atomically.
export const createDriverReturnOrder = async (req, res) => {
  let conn;
  let truckCodeLock;
  let truckCodeLocked = false;
  try {
    const driverId = Number(req.user?.id);
    const warehouseId = Number(req.user?.warehouse_id);
    const receiveCode = String(req.body?.receive_code || "").trim();
    const reasonId = Number(req.body?.reason_send_problem_id);
    const input = req.body?.serials;
    if (
      !driverId ||
      !warehouseId ||
      !receiveCode ||
      (req.body?.reason_send_problem_id != null && (!Number.isInteger(reasonId) || reasonId <= 0)) ||
      !Array.isArray(input) ||
      !input.length ||
      input.length > 500
    )
      throw fail("ข้อมูลบิล เหตุผล หรือรายการ SN ไม่ถูกต้อง");
    const pairs = input.map((item) => [String(item?.serial_id || "").trim(), String(item?.serial_no || "").trim()]);
    if (pairs.some(([id, no]) => !id || !no) || new Set(pairs.map(JSON.stringify)).size !== pairs.length)
      throw fail("รายการ SN ไม่ถูกต้องหรือซ้ำกัน");
    conn = await db.getConnection();
    await conn.beginTransaction();
    const now = new Date();
    const [[foundReason]] = reasonId
      ? await conn.query("SELECT reason_send_problem_detail FROM mm_reason_send_problems WHERE reason_send_problem_id=?", [reasonId])
      : [[null]];
    if (reasonId && !foundReason?.reason_send_problem_detail?.trim()) throw fail("ไม่พบหัวข้อปัญหาที่เลือก");
    const reason = foundReason || { reason_send_problem_detail: "ส่งคืนต้นทาง" };
    const [products] = await conn.query(
      `SELECT rs.*, p.id AS product_truck_id, p.truck_load_id, t.warehouse_id AS truck_warehouse_id, t.driver_type, t.driver_name, t.vehicle_id, t.vehicle_contractor_id, t.route_id AS truck_route_id
       FROM tm_receive_serials rs
       JOIN tm_product_actived a ON a.serial_id=rs.serial_id AND a.serial_no=rs.serial_no
       JOIN tm_product_trucks p ON p.serial_id=rs.serial_id AND p.serial_no=rs.serial_no AND p.status='IN_TRANSIT'
       JOIN tm_trucks t ON t.id=p.truck_load_id
       WHERE rs.receive_code=? AND (rs.serial_id,rs.serial_no) IN (${pairs.map(() => "(?,?)").join(",")})
         AND t.user_truck_id=? AND t.status='DC_TRUCK' AND t.is_close='Y' AND t.is_go='Y'
         AND COALESCE(t.is_deleted,'N')='N' AND COALESCE(rs.item_is_deleted,'N')='N'
       FOR UPDATE`,
      [receiveCode, ...pairs.flat(), driverId],
    );
    if (products.length !== pairs.length) throw fail("พบ SN ที่ไม่อยู่ในงานนำจ่ายหรือถูกจัดการแล้ว", 409);
    const [billSerials] = await conn.query(
      "SELECT serial_id, serial_no FROM tm_receive_serials WHERE receive_code=? AND COALESCE(item_is_deleted,'N') IN ('N','0','') FOR UPDATE",
      [receiveCode],
    );
    const selectedKeys = new Set(pairs.map(([id, no]) => JSON.stringify([id, no])));
    if (billSerials.length !== pairs.length || billSerials.some((item) => !selectedKeys.has(JSON.stringify([item.serial_id, item.serial_no])))) {
      throw fail("ส่งคืนได้เมื่อสินค้าทุกกล่องของบิลยังอยู่ในงานนำจ่ายของคุณ กรุณาตรวจสอบสถานะบิล", 409);
    }
    const first = products[0];
    if (
      products.some(
        (p) =>
          p.customer_id !== first.customer_id ||
          p.shipper_id !== first.shipper_id ||
          p.receive_business_id !== first.receive_business_id ||
          p.source_type !== first.source_type,
      )
    )
      throw fail("กรุณาเลือก SN จากบิลเดียวกัน", 409);
    if (!first.shipper_id) throw fail("บิลต้นทางไม่มีรหัสผู้ส่ง จึงไม่สามารถระบุปลายทางส่งคืนได้", 409);
    if (!first.customer_id) throw fail("บิลต้นทางไม่มีรหัสเจ้าของงาน", 409);
    if (!first.receive_business_id) throw fail("บิลต้นทางไม่มีรหัสหัวบิล", 409);
    const [[shipper]] = await conn.query(
      `SELECT s.*, a.warehouse_id AS destination_warehouse_id, a.subdistrict_name, a.district_name, a.province_name, r.route_id AS destination_route_id FROM mm_shippers s LEFT JOIN mm_master_addresses a ON a.subdistrict_id=s.subdistrict_id LEFT JOIN mm_route_details rd ON rd.subdistrict_id=s.subdistrict_id LEFT JOIN mm_routes r ON r.route_id=rd.route_id AND r.is_deleted='N' WHERE s.shipper_id=? LIMIT 1`,
      [first.shipper_id],
    );
    if (!shipper?.shipper_name || !shipper.address || !shipper.destination_warehouse_id)
      throw fail("ผู้ส่งเดิมไม่มีชื่อ ที่อยู่ หรือคลังปลายทางครบถ้วน", 409);
    const [[customer]] = await conn.query("SELECT code FROM mm_customers WHERE id=? FOR UPDATE", [first.customer_id]);
    if (!customer?.code) throw fail("ไม่พบรหัสเจ้าของงาน", 409);
    const prefix = `RO-${customer.code}-${formatReceiveCodeDate(now)}-`;
    const [[latest]] = await conn.query(
      "SELECT receive_code FROM tm_receives WHERE receive_code LIKE ? ORDER BY receive_code DESC LIMIT 1 FOR UPDATE",
      [`${prefix}%`],
    );
    const number = latest ? Number(String(latest.receive_code).slice(prefix.length)) + 1 : 1;
    if (!Number.isSafeInteger(number) || number > 9999) throw fail("ไม่สามารถออกเลข RO ได้", 409);
    const roCode = `${prefix}${padRunningNumber(number, 4)}`;
    const header = await insert(conn, "tm_receives", {
      receive_date: now,
      receive_code: roCode,
      customer_id: first.customer_id,
      shipper_id: null,
      recipient_id: null,
      recipient_detail_id: null,
      recipient_name: shipper.shipper_name,
      address: shipper.address,
      province_id: shipper.province_id,
      district_id: shipper.district_id,
      subdistrict_id: shipper.subdistrict_id,
      zip_code: shipper.zip_code,
      tel: shipper.tel,
      is_cod: "N",
      cod: 0,
      is_document_return: "N",
      is_pickup_customer: "N",
      is_pickup_shipper: "N",
      is_deleted: "N",
      is_approved: "N",
      from_warehouse_id: first.to_warehouse_id,
      to_warehouse_id: shipper.destination_warehouse_id,
      status: "CREATE",
      create_date: now,
      is_invoices: "N",
      app_create: "WEB",
      reference_no: receiveCode,
      is_returned: "Y",
      remark: `ส่งคืนจาก ${receiveCode}`,
      cost: 0,
      net: 0,
      update_by_user_id: driverId,
      updated_at: now,
    });
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "2-digit", month: "2-digit", day: "2-digit" }).formatToParts(
      now,
    );
    const part = (name) => parts.find((item) => item.type === name)?.value || "";
    const dateCode = `${part("year")}${part("month")}${part("day")}`;
    truckCodeLock = `pickup_truck_code_${dateCode}`;
    const [[truckLock]] = await conn.query("SELECT GET_LOCK(?, 10) AS acquired", [truckCodeLock]);
    if (Number(truckLock?.acquired) !== 1) throw fail("ไม่สามารถสร้างเลขใบรถได้ กรุณาลองใหม่", 409);
    truckCodeLocked = true;
    const [[truckRunning]] = await conn.query(
      "SELECT COALESCE(MAX(CAST(RIGHT(truck_code, 4) AS UNSIGNED)), 0) AS last_no FROM tm_trucks WHERE truck_code LIKE ? AND CHAR_LENGTH(truck_code) = 11",
      [`${dateCode}-%`],
    );
    const nextTruckNumber = Number(truckRunning.last_no) + 1;
    if (nextTruckNumber > 9999) throw fail("เลขใบรถเต็มแล้ว", 409);
    const truck = await insert(conn, "tm_trucks", {
      truck_code: `${dateCode}-${String(nextTruckNumber).padStart(4, "0")}`,
      create_date: now,
      created_by: driverId,
      user_truck_id: driverId,
      driver_type: first.driver_type,
      driver_name: first.driver_name,
      vehicle_id: first.vehicle_id,
      vehicle_contractor_id: first.vehicle_contractor_id,
      status: "RETURN_TRUCK",
      warehouse_id: warehouseId,
      route_id: first.truck_route_id,
    });
    const job = await insert(conn, "tm_return_jobs", {
      driver_id: driverId,
      truck_load_id: truck.insertId,
      return_status: "ACCEPTED",
      return_receive_id: header.insertId,
      receive_business_id: first.receive_business_id,
      source_type: first.source_type,
      receive_code: receiveCode,
      accepted_at: now,
      updated_at: now,
    });
    await insert(conn, "tm_receive_references", { receive_id: header.insertId, reference_no: receiveCode });
    for (const p of products) {
      const [[last]] = await conn.query("SELECT id FROM tm_product_transactions_last WHERE serial_id=? AND serial_no=? FOR UPDATE", [
        p.serial_id,
        p.serial_no,
      ]);
      if (!last) throw fail(`ไม่พบสถานะล่าสุดของ SN ${p.serial_no}`, 409);
      await saveDriverProductTransactionFromLast({
        connection: conn,
        serialId: p.serial_id,
        serialNo: p.serial_no,
        statusMessage: "จัดส่งไม่ได้ และส่งกลับต้นทาง",
        statusId: 10,
        warehouseId,
        driverId,
        now,
      });
      await conn.query("UPDATE tm_receive_serials SET is_returned='Y' WHERE serial_id=? AND serial_no=?", [p.serial_id, p.serial_no]);
      const [deleted] = await conn.query("DELETE FROM tm_product_actived WHERE serial_id=? AND serial_no=?", [p.serial_id, p.serial_no]);
      if (deleted.affectedRows !== 1) throw fail("SN ถูกจัดการแล้ว", 409);
      const id = randomUUID();
      await insert(conn, "tm_product_actived", { serial_id: id, serial_no: p.serial_no, created_date: now });
      const detail = await insert(conn, "tm_receive_details", {
        receive_id: header.insertId,
        package_id: p.package_id,
        package_detail_id: p.package_detail_id,
        package_name: p.package_name,
        qty: 1,
        cost: 0,
        weight: p.weight,
        width: p.width,
        height: p.height,
        length: p.length,
        q: p.q,
        size_type: p.size_type,
        vol: p.vol,
        updated_at: now,
      });
      await insert(conn, "tm_receive_detail_items", { receive_detail_id: detail.insertId, serial_id: id, serial_no: p.serial_no, is_deleted: "N" });
      await insert(conn, "tm_receive_serials", {
        receive_business_id: header.insertId,
        receive_code: roCode,
        receive_date: now,
        serial_id: id,
        serial_no: p.serial_no,
        package_id: p.package_id,
        package_name: p.package_name,
        package_detail_id: p.package_detail_id,
        package_detail_name: p.package_detail_name,
        customer_id: p.customer_id,
        cost: 0,
        from_warehouse_id: p.to_warehouse_id,
        to_warehouse_id: shipper.destination_warehouse_id,
        route_id: shipper.destination_route_id,
        recipient_name: shipper.shipper_name,
        address: shipper.address,
        province_id: shipper.province_id,
        province_name: shipper.province_name,
        district_id: shipper.district_id,
        district_name: shipper.district_name,
        subdistrict_id: shipper.subdistrict_id,
        subdistrict_name: shipper.subdistrict_name,
        zip_code: shipper.zip_code,
        tel: shipper.tel,
        item_is_deleted: "N",
        shipper_name: p.recipient_name,
        remark: `ส่งคืนจาก ${receiveCode}`,
        cod: 0,
        weight: p.weight,
        width: p.width,
        length: p.length,
        height: p.height,
        q: p.q,
        vol: p.vol,
        size_type: p.size_type,
        is_returned: "Y",
        last_modified: now,
        source_type: "WEB",
        customer_type: p.customer_type,
      });
      await insert(conn, "tm_return_job_details", { return_job_id: job.insertId, serial_id: id, serial_no: p.serial_no });
      const [truckDetail] = await conn.query(
        "UPDATE tm_truck_details SET is_receive='Y', receive_by=?, receive_date=? WHERE truck_load_id=? AND serial_id=? AND serial_no=? AND COALESCE(is_receive,'N')='N'",
        [driverId, now, p.truck_load_id, p.serial_id, p.serial_no],
      );
      if (truckDetail.affectedRows !== 1) throw fail("ไม่พบรายการบนรถเดิมที่ตรงกัน", 409);
      await conn.query(
        "INSERT INTO logs_product_trucks (product_truck_id,serial_id,serial_no,event_type,created_by,status,truck_load_id,created_date) VALUES (?,?,?,'DELIVERY_FAILED',?,'IN_TRANSIT',?,?)",
        [p.product_truck_id, p.serial_id, p.serial_no, driverId, p.truck_load_id, now],
      );
      const [removed] = await conn.query("DELETE FROM tm_product_trucks WHERE id=? AND serial_id=? AND serial_no=?", [
        p.product_truck_id,
        p.serial_id,
        p.serial_no,
      ]);
      if (removed.affectedRows !== 1) throw fail("ไม่พบรายการบนรถเดิม", 409);
    }
    for (const truckId of new Set(products.map((p) => p.truck_load_id))) await completeTruckIfAllReceived(conn, truckId);
    await insertInitialProductTransactions({ conn, receiveId: header.insertId, createdBy: driverId, now, sourceType: "WEB" });
    await insertReceiveCreationLog({
      conn,
      receiveId: header.insertId,
      receiveCode: roCode,
      customerId: first.customer_id,
      sourceType: "RETURN",
      detailCount: products.length,
      itemCount: products.length,
      createdBy: driverId,
      now,
    });
    const [[existingIssue]] = await conn.query(
      "SELECT delivery_issue_id FROM tm_delivery_issues WHERE receive_business_id <=> ? AND receive_walkin_id <=> ? LIMIT 1 FOR UPDATE",
      [first.receive_business_id, first.receive_walkin_id],
    );
    let issueId = existingIssue?.delivery_issue_id;
    if (!issueId) {
      const issue = await insert(conn, "tm_delivery_issues", {
        receive_business_id: first.receive_business_id,
        receive_walkin_id: first.receive_walkin_id,
        receive_code: receiveCode,
        issue_type: reason.reason_send_problem_detail.slice(0, 100),
        reason_send_problem_id: reasonId || null,
        issue_status: "NEW",
        created_by: driverId,
        created_date: now,
        updated_by: driverId,
        updated_date: now,
      });
      issueId = issue.insertId;
    } else {
      await conn.query("UPDATE tm_delivery_issues SET updated_by=?, updated_date=? WHERE delivery_issue_id=?", [driverId, now, issueId]);
    }
    await insert(conn, "tm_delivery_messages", {
      delivery_issue_id: issueId,
      sender_user_id: driverId,
      message_text: `ส่งคืนต้นทาง: ${reason.reason_send_problem_detail} | ${roCode} | ${products.length} SN`,
      created_date: now,
    });
    await conn.commit();
    try {
      emitDeliveryIssue(issueId, "delivery-issue:message", { issueId });
      emitDeliveryIssueInbox({ issueId });
      void emitDriverDeliveryIssueInbox(issueId, { issueId }).catch((error) => console.error("return order notification error:", error));
    } catch (error) {
      console.error("return order notification error:", error);
    }
    return res.status(201).json({
      success: true,
      data: {
        receive_id: header.insertId,
        receive_code: roCode,
        source_receive_code: receiveCode,
        serial_count: products.length,
        delivery_issue_id: issueId,
        truck_load_id: truck.insertId,
      },
    });
  } catch (error) {
    await conn?.rollback();
    console.error("createDriverReturnOrder error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "ไม่สามารถสร้างบิลส่งคืนได้" });
  } finally {
    if (conn && truckCodeLocked) await conn.query("SELECT RELEASE_LOCK(?)", [truckCodeLock]).catch(() => undefined);
    conn?.release();
  }
};
