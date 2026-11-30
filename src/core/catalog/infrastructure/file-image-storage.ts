import { closeSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensureChildDirectory, requireMediaFile, validFileName, validMediaFolder } from "../../../platform/local-files";
import type { ImageStorage } from "../application/ports";

const EXTENSION_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp"
};

function sanitizeFolder(folder: string): string {
  if (!validMediaFolder(folder)) {
    throw new Error(`مجلد الصورة غير مسموح: ${folder}`);
  }
  return folder;
}

function sanitizeFileName(fileName: string): string {
  const base = fileName.replace(/\\/g, "/").split("/").pop() ?? "";
  if (!validFileName(base)) {
    throw new Error("اسم ملف الصورة غير صالح");
  }
  return base;
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return "";
  return fileName.slice(dot + 1).toLowerCase();
}

function dataUrlToBuffer(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) {
    throw new Error("صيغة الصورة غير مدعومة. استخدم PNG أو JPEG أو WEBP");
  }
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length > 1_500_000) {
    throw new Error("حجم الصورة يتجاوز 1.5 ميجابايت");
  }
  return { mime: EXTENSION_TO_MIME[match[1]] ?? "image/jpeg", buffer };
}

export class FileImageStorage implements ImageStorage {
  constructor(private readonly baseDir: string) {}

  save(input: { dataUrl: string; folder: string; fileName: string }): string {
    const { buffer } = dataUrlToBuffer(input.dataUrl);
    const fileName = sanitizeFileName(input.fileName);
    const folder = sanitizeFolder(input.folder);
    const media = ensureChildDirectory(dirname(this.baseDir), basename(this.baseDir));
    const dir = ensureChildDirectory(media, folder);
    const filePath = join(dir, fileName);
    const relativePath = `${input.folder}/${fileName}`;
    const file = openSync(filePath, "wx");
    let failure: { error: unknown } | undefined;
    try {
      writeFileSync(file, buffer);
      fsyncSync(file);
    } catch (error) {
      failure = { error };
    }
    try {
      closeSync(file);
    } catch (error) {
      failure ??= { error };
    }
    if (failure) {
      this.remove(relativePath);
      throw failure.error;
    }
    return relativePath;
  }

  read(relativePath: string): string | null {
    let buffer: Buffer;
    try {
      buffer = readFileSync(requireMediaFile(this.baseDir, relativePath));
    } catch {
      return null;
    }
    const ext = extensionOf(basename(relativePath));
    const mime = EXTENSION_TO_MIME[ext] ?? "application/octet-stream";
    return `data:${mime};base64,${buffer.toString("base64")}`;
  }

  remove(relativePath: string): void {
    try {
      unlinkSync(requireMediaFile(this.baseDir, relativePath));
    } catch {
      // best effort removal; ignore missing or locked files
    }
  }
}
