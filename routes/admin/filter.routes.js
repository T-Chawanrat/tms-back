import express from "express";
import {
  getRoles,
  getCustomers,
  getWarehouses,
  searchAddress,
  getRecipientTypes,
  getVehicleBrands,
  getVehicleTypes,
  getReceivePayments,
  getActiveVehicles,
  getProvinces,
} from "../../controllers/admin/filter.controller.js";

const router = express.Router();
router.get("/roles", getRoles);
router.get("/vehicles", getActiveVehicles);
router.get("/customers", getCustomers);
router.get("/warehouses", getWarehouses);
router.get("/address-search", searchAddress);
router.get("/recipient-types", getRecipientTypes);
router.get("/vehicle-brands", getVehicleBrands);
router.get("/vehicle-types", getVehicleTypes);
router.get("/payments", getReceivePayments);
router.get("/provinces", getProvinces);

export default router;
