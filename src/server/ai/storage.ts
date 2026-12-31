import "server-only";

import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MediaStorage } from "./contracts";
import { deleteObjectByRel, getStorageDriverName, localFullPathForKey, putObjectBytes } from "@/server/storage/backend";

function safeRelPath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new Error("Invalid storage path");
  }
  return normalized;
}

/** Local MediaStorage::put port — writes under local upload root and returns a browser-loadable /uploads path. */
export class LocalMediaStorage implements MediaStorage {
  async put(relativePath: string, contents: string): Promise<string> {
    const clean = safeRelPath(relativePath);
    const full = localFullPathForKey(clean);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, contents, "utf8");
    return `/uploads/${clean}`;
  }

  async deletePublicPath(publicPath: string): Promise<void> {
    if (!publicPath.startsWith("/uploads/")) return;
    const rel = publicPath.slice("/uploads/".length).replace(/\\/g, "/");
    try {
      const clean = safeRelPath(rel);
      await unlink(localFullPathForKey(clean));
    } catch {
      /* best-effort cleanup */
    }
  }
}

/** S3-compatible MediaStorage port — stores generated SVGs in the configured bucket and returns /uploads URLs. */
export class S3MediaStorage implements MediaStorage {
  async put(relativePath: string, contents: string): Promise<string> {
    const clean = safeRelPath(relativePath);
    await putObjectBytes(clean, Buffer.from(contents, "utf8"), "image/svg+xml");
    return `/uploads/${clean}`;
  }

  async deletePublicPath(publicPath: string): Promise<void> {
    if (!publicPath.startsWith("/uploads/")) return;
    const rel = publicPath.slice("/uploads/".length).replace(/\\/g, "/");
    try {
      await deleteObjectByRel(safeRelPath(rel));
    } catch {
      /* best-effort cleanup */
    }
  }
}

/** Returns MediaStorage bound to FILESYSTEM_DISK ('local' by default, 's3' for S3-compatible object storage). */
export function getMediaStorage(): MediaStorage {
  return getStorageDriverName() === "s3" ? new S3MediaStorage() : new LocalMediaStorage();
}
