import express from "express";
import { getPickupReceiveSerials, getPickupReceives } from "../../controllers/admin/receive.pickup.controller.js";
import { auth } from "../../middlewares/auth.js";

const router = express.Router();
router.get("/", auth, getPickupReceives);
router.get("/:pickupJobId/serials", auth, getPickupReceiveSerials);
export default router;
