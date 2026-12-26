import express from "express";
import { uploadTruckClosePhoto } from "../../middlewares/upload.js";
import { auth } from "../../middlewares/auth.js";
import { getDriverFailedProducts, returnDriverProducts } from "../../controllers/driver/driver.return-warehouse.controller.js";

const router = express.Router();

router.get("/failed", auth, getDriverFailedProducts);
const uploadProof = uploadTruckClosePhoto.single("photo");
router.post("/", auth, (req, res, next) => {
  uploadProof(req, res, (error) => {
    if (error) return res.status(400).json({ success: false, message: "กรุณาส่งรูปถ่าย 1 รูป ขนาดไม่เกิน 8 MB" });
    next();
  });
}, returnDriverProducts);

export default router;
