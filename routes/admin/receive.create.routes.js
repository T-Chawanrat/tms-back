import { parseReceiveUpload } from "../../services/receive-document-images.js";
// server/routes/admin/receive.create.routes.js

import express from "express";
import { createReceive } from "../../controllers/admin/receive.create.controller.js";
import { auth } from "../../middlewares/auth.js";

const router = express.Router();

router.post("/receives", auth, parseReceiveUpload, createReceive);

export default router;
