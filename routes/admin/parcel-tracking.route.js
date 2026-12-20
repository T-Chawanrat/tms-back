import express from "express";
import { auth } from "../../middlewares/auth.js";
import { searchParcelTracking } from "../../controllers/admin/parcel-tracking.controller.js";

const router = express.Router();
router.get("/", auth, searchParcelTracking);
export default router;
