import "server-only";

import { randomUUID } from "node:crypto";
import { AppError } from "@/server/http/errors";
import { putObjectBytes } from "./backend";

export type UploadFolder = "creatives" | "messages" | "deliverables" | "avatars" | "portfolio";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];
const DOCUMENT_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES, "application/pdf", "application/zip", "text/csv", "text/plain"];

export const UPLOAD_RULES: Record<UploadFolder, { types: string[]; maxBytes: number }> = {
  creatives: { types: [...IMAGE_TYPES, ...VIDEO_TYPES], maxBytes: 25 * 1024 * 1024 },
  // Legacy MessageController::send file validation max:51200 (KB) = 50MB.
  messages: { types: DOCUMENT_TYPES, maxBytes: 50 * 1024 * 1024 },
  deliverables: { types: DOCUMENT_TYPES, maxBytes: 25 * 1024 * 1024 },
  avatars: { types: IMAGE_TYPES, maxBytes: 5 * 1024 * 1024 },
  portfolio: { types: [...IMAGE_TYPES, ...VIDEO_TYPES], maxBytes: 25 * 1024 * 1024 },
};

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "text/csv": ".csv",
  "text/plain": ".txt",
};

export interface StoredUpload {
  path: string;
  mimeType: string;
  originalName: string;
  sizeBytes: number;
}

/**
 * Validates MIME allowlist per folder, non-empty file and max byte size, derives the stored extension
 * strictly from the validated MIME type (never from a user-controlled filename -> prevents stored .svg/.html
 * extension spoofing), and persists via the active storage driver (local persistent disk or S3).
 */
export async function saveUpload(file: File, folder: UploadFolder): Promise<StoredUpload> {
  const rules = UPLOAD_RULES[folder];
  if (!rules.types.includes(file.type)) {
    throw new AppError({
      message: "Unsupported file type",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { file: [`File type ${file.type || "unknown"} is not allowed`] },
    });
  }
  if (file.size <= 0) {
    throw new AppError({ message: "File is empty", status: 422, code: "VALIDATION_ERROR", errors: { file: ["File is empty"] } });
  }
  if (file.size > rules.maxBytes) {
    throw new AppError({
      message: "File is too large",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { file: [`Maximum file size is ${Math.round(rules.maxBytes / (1024 * 1024))}MB`] },
    });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > rules.maxBytes) {
    throw new AppError({ message: "Invalid file size", status: 422, code: "VALIDATION_ERROR", errors: { file: ["File size is invalid"] } });
  }
  // Extension always derived from validated MIME — never user filename extension.
  const ext = EXT_BY_MIME[file.type] ?? ".bin";
  const fileName = `${randomUUID()}${ext}`;
  await putObjectBytes(`${folder}/${fileName}`, bytes, file.type);

  return {
    path: `/uploads/${folder}/${fileName}`,
    mimeType: file.type,
    originalName: (file.name || "upload").slice(0, 200).replace(/[\r\n"]/g, "_"),
    sizeBytes: bytes.byteLength,
  };
}
