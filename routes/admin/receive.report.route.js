// server/routes/admin/receive.report.route.js

import express from "express";
import { auth } from "../../middlewares/auth.js";
import { cancelReceiveBill } from "../../controllers/admin/receive.cancel.controller.js";
import { getReceiveEdit, editReceiveBill } from "../../controllers/admin/receive.edit.controller.js";
import {
  getReceiveReport,
  getReceiveReportPrint,
  getReceiveReportSummary,
} from "../../controllers/admin/receive.report.controller.js";

const router = express.Router();

router.get("/", (req, res, next) => req.query.edit_locks === "1" ? auth(req, res, next) : next(), getReceiveReport);
router.get("/summary", getReceiveReportSummary);
router.get("/print/:receiveBusinessId", getReceiveReportPrint);

router.post("/:receiveId/cancel", auth, cancelReceiveBill);
router.get("/:receiveId/edit", auth, getReceiveEdit);
router.patch("/:receiveId/edit", auth, editReceiveBill);

export default router;
