import { Router } from "express";
import { auth } from "../../middlewares/auth.js";
import { getPickupTrucks, getPickupTruckMedia, getPickupTruckDetails, deletePickupTruck } from "../../controllers/admin/truck.pickup.controller.js";

const router = Router();

router.get("/", auth, getPickupTrucks);
router.get("/:truckId/media", auth, getPickupTruckMedia);
router.get("/:truckId", auth, getPickupTruckDetails);
router.patch("/:truckId/delete", auth, deletePickupTruck);

export default router;
