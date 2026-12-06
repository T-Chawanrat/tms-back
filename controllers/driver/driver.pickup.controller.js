import { getPositiveInteger } from "../../utils/pagination.js";
import { findDriverWarehouse, findPickupProducts, findPickupStops } from "../../services/driver/pickup.js";
import { acceptPickupJobs } from "../../services/driver/pickup-accept.js";
import db from "../../config/db.js";

const PAGE_SIZE = 50;

export const getPickupTruck = async (req, res) => {
  try {
    const truckId = Number(req.params.truckId);
    if (!Number.isSafeInteger(truckId) || truckId <= 0) return res.status(400).json({ message: "เลขใบรถไม่ถูกต้อง" });
    const [[truck]] = await db.query(
      `SELECT truck.truck_code, truck.is_delete_req, truck.delete_req_at, route.route_code, route.route_name,
              COALESCE(vehicle.license_plate, contractor.license_plate) AS license_plate,
              COALESCE(vehicle.license_plate_province, province.province_name) AS license_plate_province
       FROM tm_trucks truck
       LEFT JOIN mm_routes route ON route.route_id = truck.route_id
       LEFT JOIN mm_vehicles vehicle ON vehicle.id = truck.vehicle_id
       LEFT JOIN mm_vehicles_contractor contractor ON contractor.id = truck.vehicle_contractor_id
       LEFT JOIN mm_province province ON province.id = contractor.license_plate_province_id
       WHERE truck.id = ? AND truck.status = 'PICKUP_TRUCK'
         AND truck.user_truck_id = ? AND COALESCE(truck.is_deleted, 'N') = 'N' LIMIT 1`,
      [truckId, req.user.id],
    );
    if (!truck) return res.status(404).json({ message: "ไม่พบใบรถเข้ารับ" });
    return res.json({ data: truck });
  } catch (error) {
    console.error("getPickupTruck error:", error);
    return res.status(500).json({ message: "ไม่สามารถโหลดงานเข้ารับได้" });
  }
};

export const getPickupVehicleOptions = async (req, res) => {
  try {
    const [[driver]] = await db.query(
      "SELECT warehouse_id, COALESCE(employment_type, 'EMPLOYEE') AS driver_type FROM um_users WHERE id = ? AND role_id = 7 AND is_active = 1 LIMIT 1",
      [req.user.id],
    );
    if (!driver?.warehouse_id) return res.status(403).json({ message: "ไม่พบคลังสังกัดของคนขับ" });
    if (driver.driver_type === "CONTRACTOR") return res.json({ data: { driver_type: "CONTRACTOR", vehicles: [] } });
    const [vehicles] = await db.query(
      "SELECT id, license_plate, license_plate_province FROM mm_vehicles WHERE warehouse_id = ? AND status = 'ACTIVE' AND is_deleted = 'N' ORDER BY license_plate",
      [driver.warehouse_id],
    );
    return res.json({ data: { driver_type: "EMPLOYEE", vehicles } });
  } catch (error) {
    console.error("getPickupVehicleOptions error:", error);
    return res.status(500).json({ message: "ไม่สามารถโหลดทะเบียนรถได้" });
  }
};

export const acceptPickups = async (req, res) => {
  try {
    const warehouseId = await findDriverWarehouse(req.user.id);
    if (!warehouseId) return res.status(403).json({ message: "ไม่พบคลังสังกัดของคนขับ" });
    const route = parseRoute(req.body?.route_id, true);
    const pickupType = req.body?.pickup_type;
    const pickupId = Number(req.body?.pickup_id);
    const vehicleId = Number(req.body?.vehicle_id);
    if (route === null || !["CUSTOMER", "SHIPPER"].includes(pickupType) || !Number.isSafeInteger(pickupId) || pickupId <= 0) {
      return res.status(400).json({ message: "ข้อมูลจุดรับหรือสายรถไม่ถูกต้อง" });
    }
    const data = await acceptPickupJobs({
      driverId: req.user.id,
      warehouseId,
      vehicleId: Number.isSafeInteger(vehicleId) && vehicleId > 0 ? vehicleId : null,
      pickupType,
      pickupId,
      routeId: route === "unassigned" ? null : Number(route),
    });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    console.error("acceptPickups error:", error);
    return res.status(error.status || 500).json({ message: error.status ? error.message : "ไม่สามารถรับงานได้" });
  }
};

function parseRoute(value, required = false) {
  const route = String(value ?? "").trim();
  if (!route) return required ? null : "";
  if (route === "unassigned") return route;
  return /^\d+$/.test(route) && Number.isSafeInteger(Number(route)) && Number(route) > 0 ? route : null;
}

export const getPickupStops = async (req, res) => {
  try {
    const warehouseId = await findDriverWarehouse(req.user.id);
    if (!warehouseId) return res.status(403).json({ message: "ไม่พบคลังสังกัดของคนขับ" });

    const route = parseRoute(req.query.route_id, true);
    if (route === null) return res.status(400).json({ message: "กรุณาเลือกสายรถที่ถูกต้อง" });

    const rows = await findPickupStops(warehouseId, route);
    return res.json({ data: rows });
  } catch (error) {
    console.error("getPickupStops error:", error);
    return res.status(500).json({ message: "ไม่สามารถโหลดจุดรับสินค้าได้" });
  }
};

export const getPickupProducts = async (req, res) => {
  try {
    const warehouseId = await findDriverWarehouse(req.user.id);
    if (!warehouseId) return res.status(403).json({ message: "ไม่พบคลังสังกัดของคนขับ" });

    const route = parseRoute(req.query.route_id);
    if (route === null) return res.status(400).json({ message: "สายรถไม่ถูกต้อง" });

    const page = getPositiveInteger(req.query.page, 1, Number.MAX_SAFE_INTEGER);
    const result = await findPickupProducts(warehouseId, route, page, PAGE_SIZE);
    return res.json(result);
  } catch (error) {
    console.error("getPickupProducts error:", error);
    return res.status(500).json({ message: "ไม่สามารถโหลดรายการสินค้าเข้ารับได้" });
  }
};
