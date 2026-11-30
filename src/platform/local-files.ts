import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const mediaFolders = new Set(["products", "brands"]);
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;

export function validMediaFolder(folder: string): boolean {
  return mediaFolders.has(folder);
}

export function validFileName(name: string): boolean {
  return name.length > 0 &&
    !/[<>:"/\\|?*\u0000-\u001f]/u.test(name) &&
    !/[. ]$/u.test(name) &&
    !deviceName.test(name.split(".")[0].trimEnd());
}

export function mediaKey(key: string): [folder: string, name: string] {
  const [folder, name, ...rest] = key.split("/");
  if (rest.length || !validMediaFolder(folder) || !name || !validFileName(name))
    throw new Error("Invalid media path");
  return [folder, name];
}

export function requireDirectory(path: string): void {
  if (!lstatSync(path).isDirectory()) throw new Error("Expected a local directory");
}

export function ensureChildDirectory(parent: string, name: string): string {
  requireDirectory(parent);
  const path = join(parent, name);
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path);
  requireDirectory(path);
  return path;
}

export function requireRegularFile(path: string): void {
  if (!lstatSync(path).isFile()) throw new Error("Expected a regular file");
}

export function requireMediaFile(media: string, key: string): string {
  const [folder, name] = mediaKey(key);
  requireDirectory(dirname(media));
  requireDirectory(media);
  const directory = join(media, folder);
  requireDirectory(directory);
  const path = join(directory, name);
  requireRegularFile(path);
  return path;
}
