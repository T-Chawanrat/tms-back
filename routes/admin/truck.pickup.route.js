import { Router } from "express";
import { auth } from "../../middlewares/auth.js";
import { cancelPickupDeleteRequest } from "../../controllers/admin/truck.delete-request.controller.js";
import { getPickupTrucks, getPickupTruckPrint, getPickupTruckProducts, getPickupTruckById, deletePickupTruck } from "../../controllers/admin/truck.pickup.controller.js";

const router = Router();

router.get("/", auth, getPickupTrucks);
router.get("/:truckLoadId/print", auth, getPickupTruckPrint);
router.get("/:truckLoadId/products", auth, getPickupTruckProducts);
router.get("/:truckLoadId", auth, getPickupTruckById);
router.patch("/:truckLoadId/delete", auth, deletePickupTruck);
router.delete("/:truckLoadId/delete-request", auth, cancelPickupDeleteRequest);

export default router;
