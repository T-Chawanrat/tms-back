import express from "express";
import { auth } from "../../middlewares/auth.js";
import { authorizeUnload, listUnload, saveUnload } from "../../controllers/admin/move.unload.controller.js";

const router = express.Router();
router.use(auth, authorizeUnload);
router.get("/drafts", listUnload);
router.post("/", saveUnload);
export default router;
