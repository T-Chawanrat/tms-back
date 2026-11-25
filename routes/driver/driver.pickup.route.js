import { Router } from "express";
import { auth } from "../../middlewares/auth.js";
import { acceptPickups, getPickupProducts, getPickupStops, getPickupTruck, getPickupVehicleOptions } from "../../controllers/driver/driver.pickup.controller.js";
import { getPickupTruckProducts, loadPickupTruckProduct, unloadPickupTruckProduct } from "../../controllers/driver/driver.pickup.operations.controller.js";
import { closePickupTruck } from "../../controllers/driver/driver.pickup.close.controller.js";
import { assignStoredImageNames, uploadTruckClosePhoto } from "../../middlewares/upload.js";

const router = Router();
router.get("/products", auth, getPickupProducts);
router.get("/stops", auth, getPickupStops);
router.get("/options", auth, getPickupVehicleOptions);
router.get("/trucks/:truckId", auth, getPickupTruck);
router.get("/trucks/:truckId/products", auth, getPickupTruckProducts);
router.post("/trucks/:truckId/load-product", auth, loadPickupTruckProduct);
router.post("/trucks/:truckId/unload-product", auth, unloadPickupTruckProduct);
router.patch("/trucks/:truckId/close-and-go", auth, uploadTruckClosePhoto.single("photo"), assignStoredImageNames, closePickupTruck);
router.post("/accept", auth, acceptPickups);
export default router;
