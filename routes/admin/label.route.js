import express from "express";

import { auth } from "../../middlewares/auth.js";
import {
  getLabelReceives,
  getLabelSerials,
  markLabelsPrinted,
} from "../../controllers/admin/label.controller.js";

const router = express.Router();

router.get("/receives", getLabelReceives);
router.get("/serials", getLabelSerials);

router.post("/print", auth, markLabelsPrinted);

export default router;

