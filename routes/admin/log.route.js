import express from "express";

import {
  getLabelPrintLogs,
  getDeliveryTruckLogs,
  getProductTruckLogs,
  getMoveUnloadLogs,
  getDriverReturnLogs,
  getDriverMileageReport,
  getProductWarehouseLogs,
  getReceiveCreateLogs,
  getReceiveCancelLogs,
  getReceiveEditLogs,
  getReceiveImports,
  getPickupLogs,
} from "../../controllers/admin/log.controller.js";
import { auth } from "../../middlewares/auth.js";

const router = express.Router();

router.get("/label-print", auth, getLabelPrintLogs);
router.get("/product-trucks", auth, getProductTruckLogs);
router.get("/move-unload", auth, getMoveUnloadLogs);
router.get("/driver-returns", auth, getDriverReturnLogs);
router.get("/driver-mileage", auth, getDriverMileageReport);
router.get("/delivery-trucks", auth, getDeliveryTruckLogs);
router.get("/product-warehouses", auth, getProductWarehouseLogs);
router.get("/receive-create", auth, getReceiveCreateLogs);
router.get("/receive-cancel", auth, getReceiveCancelLogs);
router.get("/receive-edit", auth, getReceiveEditLogs);
router.get("/receive-imports", auth, getReceiveImports);
router.get("/pickup", auth, getPickupLogs);

export default router;
