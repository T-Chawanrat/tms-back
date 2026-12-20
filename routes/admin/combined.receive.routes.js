import express from "express";
import { auth } from "../../middlewares/auth.js";
import { authorizeCombined, listCombined, saveCombined } from "../../controllers/admin/combined.receive.controller.js";

const router = express.Router();
router.use(auth, authorizeCombined);
router.get("/serials", listCombined);
router.post("/", saveCombined);

export default router;
