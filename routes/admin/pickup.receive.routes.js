import express from "express";
import { createPickupReceive, getPickupReceiveSerials } from "../../controllers/admin/pickup.receive.controller.js";
import { auth } from "../../middlewares/auth.js";

const router = express.Router();

router.get("/serials", auth, getPickupReceiveSerials);
router.post("/", auth, createPickupReceive);

export default router;
