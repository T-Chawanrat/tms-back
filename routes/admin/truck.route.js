// server/routes/admin/truckLoadRoutes.js

import express from "express";

import {
  createTruckLoad,
  closeAndGoTruckLoad,
  deleteTruckLoad,
  getTruckLoadPrint,
  getTruckLoadById,
  getTruckLoadDrivers,
  getTruckLoadProducts,
  getTruckLoads,
  loadTruckProduct,
  unloadTruckProduct,
} from "../../controllers/admin/truck.controller.js";
import { auth } from "../../middlewares/auth.js";
import { cancelTruckLoadDeleteRequest } from "../../controllers/admin/truck.delete-request.controller.js";

const router = express.Router();

router.get("/get-truck", auth, getTruckLoads);
router.get("/drivers", auth, getTruckLoadDrivers);
router.get("/get-truck/:truckLoadId", auth, getTruckLoadById);
router.get("/:truckLoadId/print", auth, getTruckLoadPrint);
router.get("/:truckLoadId/products", auth, getTruckLoadProducts);
router.post("/:truckLoadId/load-product", auth, loadTruckProduct);
router.post("/:truckLoadId/unload-product", auth, unloadTruckProduct);
router.patch("/:truckLoadId/close-and-go", auth, closeAndGoTruckLoad);
router.patch("/:truckLoadId/delete", auth, deleteTruckLoad);
router.delete("/:truckLoadId/delete-request", auth, cancelTruckLoadDeleteRequest);
router.post("/create-truck", auth, createTruckLoad);

export default router;
