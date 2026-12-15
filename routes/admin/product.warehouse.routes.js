import express from "express";

import {
  getProductWarehouseSerialList,
  getProductWarehouseSerials,
  getProductWarehouses,
} from "../../controllers/admin/product.warehouse.controller.js";
import { auth } from "../../middlewares/auth.js";
import { createAdminReturnOrder } from "../../controllers/admin/return-order.controller.js";

const router = express.Router();

router.get("/", auth, getProductWarehouses);
router.get("/serials", auth, getProductWarehouseSerialList);
router.post("/return-orders", auth, createAdminReturnOrder);
router.get("/:receiveCode/serials", auth, getProductWarehouseSerials);

export default router;
