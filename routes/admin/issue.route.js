import express from "express";
import multer from "multer";
import { auth } from "../../middlewares/auth.js";
import { assignStoredImageNames } from "../../middlewares/upload.js";
import { createDeliveryIssueMessage, getDeliveryIssueMessages, getDeliveryIssueThreads, updateDeliveryIssueStatus } from "../../controllers/admin/issue.controller.js";

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { files: 4, fileSize: 5 * 1024 * 1024 }, fileFilter: (req, file, callback) => callback(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) });
router.get("/", auth, getDeliveryIssueThreads);
router.get("/:deliveryIssueId/messages", auth, getDeliveryIssueMessages);
router.patch("/:deliveryIssueId/status", auth, updateDeliveryIssueStatus);
router.post("/:deliveryIssueId/messages", auth, upload.fields([{ name: "images", maxCount: 4 }]), assignStoredImageNames, createDeliveryIssueMessage);
export default router;
