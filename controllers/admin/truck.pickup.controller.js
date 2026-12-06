import db from "../../config/db.js";
import { toNumberOrNull } from "../../utils/input.js";
import { logPickupEvent } from "../../services/pickup-log.js";

export const getPickupTrucks = async (req, res) => {
  try {
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!warehouseId) return res.status(400).json({ success: false, message: "ไม่พบคลังที่ใช้งาน" });
    const [rows] = await db.query(
      `SELECT truck.id AS truck_load_id, truck.truck_code, truck.create_date, truck.close_datetime,
              truck.driver_type, truck.driver_name, truck.is_close, truck.is_go, truck.is_completed,
              truck_status.truck_status, truck_status.truck_status_th,
              COALESCE(truck_count.count_box, 0) AS count_box,
              route.route_code, route.route_name,
              COALESCE(vehicle.license_plate, contractor_vehicle.license_plate) AS license_plate,
              COALESCE(vehicle.license_plate_province, contractor_province.province_name) AS license_plate_province
       FROM tm_trucks truck
       LEFT JOIN mm_truck_status truck_status ON truck_status.truck_status = truck.status
       LEFT JOIN tm_truck_count truck_count ON truck_count.truck_load_id = truck.id
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province contractor_province ON contractor_province.id = contractor_vehicle.license_plate_province_id
       WHERE truck.warehouse_id = ? AND truck.status = 'PICKUP_TRUCK'
         AND COALESCE(truck.is_deleted, 'N') = 'N' ORDER BY truck.id DESC`,
      [warehouseId],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("getPickupTrucks error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการใบรถเข้ารับได้" });
  }
};

export const getPickupTruckById = async (req, res) => {
  try {
    const truckLoadId = toNumberOrNull(req.params.truckLoadId);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!truckLoadId || !warehouseId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถเข้ารับไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      `SELECT truck.id AS truck_load_id, truck.truck_code, truck.driver_name, truck.is_close, truck.is_go,
              warehouse.warehouse_name, route.route_code, route.route_name,
              COALESCE(vehicle.license_plate, contractor_vehicle.license_plate) AS license_plate,
              COALESCE(vehicle.license_plate_province, contractor_province.province_name) AS license_province
       FROM tm_trucks truck
       LEFT JOIN mm_warehouses_to warehouse ON warehouse.warehouse_id = truck.warehouse_id
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province contractor_province ON contractor_province.id = contractor_vehicle.license_plate_province_id
       WHERE truck.id = ? AND truck.warehouse_id = ? AND truck.status = 'PICKUP_TRUCK'
         AND COALESCE(truck.is_deleted, 'N') = 'N' LIMIT 1`,
      [truckLoadId, warehouseId],
    );
    if (!truck) return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    return res.json({ success: true, data: truck });
  } catch (error) {
    console.error("getPickupTruckById error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดข้อมูลใบรถเข้ารับได้" });
  }
};

export const getPickupTruckProducts = async (req, res) => {
  try {
    const truckLoadId = toNumberOrNull(req.params.truckLoadId);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!truckLoadId || !warehouseId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถเข้ารับไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      `SELECT id FROM tm_trucks WHERE id = ? AND warehouse_id = ? AND status = 'PICKUP_TRUCK'
       AND COALESCE(is_deleted, 'N') = 'N' LIMIT 1`,
      [truckLoadId, warehouseId],
    );
    if (!truck) return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    const [loaded] = await db.query(
      `SELECT detail.serial_id, detail.serial_no,
              CASE WHEN COALESCE(web.is_pickup_customer, imported.is_pickup_customer) = 'Y' THEN customer.name
                   WHEN COALESCE(web.is_pickup_shipper, imported.is_pickup_shipper) = 'Y' THEN shipper.shipper_name END AS pickup_name
       FROM tm_truck_details detail
       LEFT JOIN tm_receive_serials serial ON serial.serial_id = detail.serial_id AND serial.serial_no = detail.serial_no
       LEFT JOIN tm_receives web ON serial.source_type = 'WEB' AND web.receive_id = serial.receive_business_id
       LEFT JOIN tm_receive_import_head imported ON serial.source_type = 'IMPORT' AND imported.receive_id = serial.receive_business_id
       LEFT JOIN mm_customers customer ON customer.id = serial.customer_id
       LEFT JOIN mm_shippers shipper ON shipper.shipper_id = serial.shipper_id
       WHERE detail.truck_load_id = ? ORDER BY detail.serial_no`,
      [truckLoadId],
    );
    return res.json({ success: true, data: [], loaded });
  } catch (error) {
    console.error("getPickupTruckProducts error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดรายการสินค้าเข้ารับได้" });
  }
};

export const getPickupTruckPrint = async (req, res) => {
  try {
    const truckLoadId = toNumberOrNull(req.params.truckLoadId);
    const warehouseId = toNumberOrNull(req.user?.warehouse_id);
    if (!truckLoadId || !warehouseId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถเข้ารับไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      `SELECT truck.id AS truck_load_id, truck.truck_code, truck.create_date, truck.close_datetime, truck.driver_name,
              route.route_code, route.route_name,
              COALESCE(vehicle.license_plate, contractor_vehicle.license_plate) AS license_plate,
              COALESCE(vehicle.license_plate_province, contractor_province.province_name) AS license_province
       FROM tm_trucks truck
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor_vehicle ON contractor_vehicle.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province contractor_province ON contractor_province.id = contractor_vehicle.license_plate_province_id
       WHERE truck.id = ? AND truck.warehouse_id = ? AND truck.status = 'PICKUP_TRUCK'
         AND COALESCE(truck.is_deleted, 'N') = 'N' LIMIT 1`,
      [truckLoadId, warehouseId],
    );
    if (!truck) return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    const [items] = await db.query(
      `SELECT MIN(detail.id) AS id, MAX(serial.receive_code) AS receive_code,
              MAX(serial.delivery_date) AS delivery_date, MAX(customer.name) AS customer_name,
              MAX(serial.recipient_name) AS recipient_name, MAX(serial.address) AS address,
              MAX(serial.subdistrict_name) AS subdistrict_name, MAX(serial.district_name) AS district_name,
              MAX(serial.province_name) AS province_name, MAX(serial.zip_code) AS zip_code,
              MAX(serial.tel) AS recipient_tel, COUNT(DISTINCT detail.serial_no) AS qty
       FROM tm_truck_details detail
       LEFT JOIN tm_receive_serials serial ON serial.serial_id = detail.serial_id AND serial.serial_no = detail.serial_no
       LEFT JOIN mm_customers customer ON customer.id = serial.customer_id
       WHERE detail.truck_load_id = ?
       GROUP BY serial.receive_code ORDER BY MIN(detail.id)`,
      [truckLoadId],
    );
    return res.json({ success: true, data: { truck, items } });
  } catch (error) {
    console.error("getPickupTruckPrint error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถโหลดข้อมูลสำหรับพิมพ์ได้" });
  }
};

export const deletePickupTruck = async (req, res) => {
  const truckLoadId = toNumberOrNull(req.params.truckLoadId);
  const warehouseId = toNumberOrNull(req.user?.warehouse_id);
  const actorId = toNumberOrNull(req.user?.id ?? req.user?.user_id);
  if (!truckLoadId || !warehouseId || !actorId) return res.status(400).json({ success: false, message: "ข้อมูลใบรถเข้ารับไม่ถูกต้อง" });
  let connection;
  let started = false;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    started = true;
    const [result] = await connection.query(
      `UPDATE tm_trucks SET is_deleted = 'Y', deleted_by = ?
       WHERE id = ? AND warehouse_id = ? AND status = 'PICKUP_TRUCK'
         AND COALESCE(is_deleted, 'N') = 'N'`,
      [actorId, truckLoadId, warehouseId],
    );
    if (!result.affectedRows) {
      await connection.rollback();
      started = false;
      return res.status(404).json({ success: false, message: "ไม่พบใบรถเข้ารับ" });
    }
    await logPickupEvent(connection, { truckLoadId, warehouseId, eventType: "DELETED", actorId });
    await connection.commit();
    started = false;
    return res.json({ success: true, message: "ลบใบรถเข้ารับแล้ว" });
  } catch (error) {
    if (connection && started) await connection.rollback();
    console.error("deletePickupTruck error:", error);
    return res.status(500).json({ success: false, message: "ไม่สามารถลบใบรถเข้ารับได้" });
  } finally {
    connection?.release();
  }
};
