import express from "express";

import { auth } from "../../middlewares/auth.js";
import { getReturnTruck, getReturnTruckProducts, changeReturnTruckProduct } from "../../controllers/driver/driver.return-truck.controller.js";
import { closeReturnTruck } from "../../controllers/driver/driver.return-truck.close.controller.js";
import { assignStoredImageNames, uploadTruckClosePhoto } from "../../middlewares/upload.js";

const router = express.Router();

router.get("/trucks/:truckId", auth, getReturnTruck);
router.get("/trucks/:truckId/products", auth, getReturnTruckProducts);
router.post("/trucks/:truckId/load-product", auth, changeReturnTruckProduct);
router.post("/trucks/:truckId/unload-product", auth, changeReturnTruckProduct);
router.patch("/trucks/:truckId/close-and-go", auth, uploadTruckClosePhoto.single("photo"), assignStoredImageNames, closeReturnTruck);

export default router;
