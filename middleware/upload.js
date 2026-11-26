import fs from "node:fs/promises";
import crypto from "node:crypto";
import multer from "multer";
import { UPLOAD_DIR, RECEIPT_DIR, PAYMENT_ASSET_DIR } from "../config/paths.js";

const IMAGE_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif"
};

function makeStorage(destination) {
  return multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, destination),
    filename: (_req, file, cb) => {
      const ext = IMAGE_EXTENSIONS[file.mimetype] || ".img";
      cb(null, `${Date.now()}-${crypto.randomBytes(12).toString("hex")}${ext}`);
    }
  });
}

const imageOnly = (_req, file, cb) => {
  if (!IMAGE_EXTENSIONS[file.mimetype]) return cb(new Error("Only JPG, PNG, WEBP and GIF images are allowed."));
  return cb(null, true);
};

const limits = { fileSize: 5 * 1024 * 1024, files: 1 };

function matchesImageType(file, bytes) {
  if (file.mimetype === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (file.mimetype === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (file.mimetype === "image/webp") return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (file.mimetype === "image/gif") return bytes.toString("ascii", 0, 3) === "GIF";
  return false;
}

function handleUpload(upload, redirectTo, flash) {
  return (req, res, next) => {
    upload(req, res, async (error) => {
      const fail = async (message) => {
        if (req.file) {
          try { await fs.unlink(req.file.path); } catch { /* ignore */ }
        }
        if (flash && req.flash) req.flash("error_msg", message);
        if (redirectTo) return res.redirect(redirectTo);
        return res.status(400).send(message);
      };

      if (error) {
        return fail(error.code === "LIMIT_FILE_SIZE" ? "Image files must be 5 MB or smaller." : error.message);
      }
      if (!req.file) return next();

      try {
        const bytes = await fs.readFile(req.file.path);
        if (!matchesImageType(req.file, bytes)) return fail("The uploaded file does not match a supported image type.");
        return next();
      } catch (readError) {
        return fail("Could not read the uploaded image.");
      }
    });
  };
}

export const uploadProductImage = handleUpload(
  multer({ storage: makeStorage(UPLOAD_DIR), fileFilter: imageOnly, limits }).single("image")
);
export const uploadReceipt = handleUpload(
  multer({ storage: makeStorage(RECEIPT_DIR), fileFilter: imageOnly, limits }).single("receiptFile"),
  "/checkout",
  true
);
export const uploadGcashQr = handleUpload(
  multer({ storage: makeStorage(PAYMENT_ASSET_DIR), fileFilter: imageOnly, limits }).single("gcashQrFile"),
  "/admin/settings",
  true
);
