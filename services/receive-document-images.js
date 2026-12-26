import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import sharp from "sharp";
import jwt from "jsonwebtoken";
import { randomBytes } from "node:crypto";

const root = fileURLToPath(new URL("../uploads/document-return/", import.meta.url));
const prefix = "/uploads/document-return/";
const fallbackKey = randomBytes(32);
const signingKey = () => process.env.JWT_SECRET || fallbackKey;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 3, fileSize: 5 * 1024 * 1024, fields: 1, fieldSize: 10 * 1024 * 1024 },
}).array("images", 3);

export function parseReceiveUpload(req, res, next) {
  if (!req.is("multipart/form-data")) return next();
  upload(req, res, async (error) => {
    if (error) return res.status(400).json({ message: "แนบได้สูงสุด 3 รูป รูปละไม่เกิน 5 MB" });
    try {
      req.body = JSON.parse(req.body.payload);
      if (req.body?.receiveHeader?.is_document_return !== "Y") throw new Error();
      req.documentImages = [];
      for (const file of req.files) {
        const image = sharp(file.buffer, { limitInputPixels: 50000000 });
        const { format } = await image.metadata();
        if (!["jpeg", "png", "webp"].includes(format)) throw new Error();
        req.documentImages.push(await image.rotate().flatten({ background: "white" }).jpeg({ quality: 92 }).toBuffer());
      }
    } catch {
      return res.status(400).json({ message: "ข้อมูลเอกสารรับกลับไม่ถูกต้อง กรุณาใช้รูป JPG, PNG หรือ WebP" });
    }
    next();
  });
}

export async function saveDocumentImages(conn, receiveId, userId, images, written) {
  if (!images?.length) return;
  const folder = path.join(root, String(receiveId));
  await fs.mkdir(folder, { recursive: true });
  const rows = [];
  for (const [index, buffer] of images.entries()) {
    const name = String(index + 1).padStart(3, "0") + ".jpg";
    const file = path.join(folder, name);
    const handle = await fs.open(file, "wx");
    written.push(file);
    try {
      await handle.writeFile(buffer);
    } finally {
      await handle.close();
    }
    rows.push([receiveId, prefix + receiveId + "/" + name, index + 1, userId]);
  }
  await conn.query(
    "INSERT INTO tm_receive_document_return_images (receive_id, image_path, image_order, created_by) VALUES ?",
    [rows],
  );
}

export async function removeDocumentImages(files) {
  for (const file of files) {
    await fs.unlink(file).catch((err) => console.error("Remove document image", err));
  }
}

export async function documentImagesByBill(db, bills) {
  const ids = bills.filter(b => b.source_type === "WEB" && b.is_document_return === "Y").map(b => b.receive_business_id);
  const result = new Map();
  if (!ids.length) return result;
  const [rows] = await db.query(
    "SELECT receive_id, image_path FROM tm_receive_document_return_images WHERE receive_id IN (?) AND is_deleted = 'N' ORDER BY image_order",
    [ids],
  );
  for (const { receive_id, image_path } of rows) {
    const token = jwt.sign({ image_path }, signingKey(), { expiresIn: "1h", audience: "document-image" });
    if (!result.has(receive_id)) result.set(receive_id, []);
    result.get(receive_id).push(image_path + "?token=" + token);
  }
  return result;
}

// Run before express.static, leaving existing upload folders unchanged.
export function protectDocumentImages(req, res, next) {
  let pathname;
  try {
    pathname = path.posix.normalize("/" + decodeURIComponent(req.path).replaceAll("\\", "/"));
  } catch {
    return res.sendStatus(400);
  }
  if (!/^\/document-return(?:\/|$)/i.test(pathname)) return next();
  try {
    const claims = jwt.verify(req.query.token, signingKey(), { audience: "document-image" });
    if (claims.image_path !== "/uploads" + pathname) return res.sendStatus(403);
    res.set("Cache-Control", "private, no-store");
    next();
  } catch {
    return res.sendStatus(403);
  }
}
