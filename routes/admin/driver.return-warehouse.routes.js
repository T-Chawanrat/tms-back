import express from "express";
import { auth } from "../../middlewares/auth.js";
import { ensurePermission, getAdminReturnProducts, returnAdminProducts } from "../../controllers/admin/driver.return-warehouse.controller.js";
const router = express.Router();
router.get("/serials", auth, ensurePermission, getAdminReturnProducts);
router.post("/", auth, ensurePermission, returnAdminProducts);
export default router;
