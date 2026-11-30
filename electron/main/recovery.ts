import { CURRENT_SCHEMA_VERSION, runMigrations, verifyDatabase } from "./database/migrations";
import Database from "better-sqlite3";
import { ensureChildDirectory, mediaKey, requireDirectory, requireMediaFile, requireRegularFile } from "../../src/platform/local-files";
import { randomUUID, createHash } from "node:crypto";
import {
  openSync, readSync, closeSync, copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
const filename = "warehouse.sqlite";
function checksum(path:string){
 const hash=createHash("sha256"),buffer=Buffer.alloc(256*1024),fd=openSync(path,"r");
 try{let bytes:number;while((bytes=readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,bytes));return hash.digest("hex")}finally{closeSync(fd)}
}
function images(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='products'").get())
    return [];
  return db
    .prepare(
      "SELECT image_path FROM products WHERE image_path IS NOT NULL UNION SELECT image_path FROM brands WHERE image_path IS NOT NULL",
    )
    .pluck()
    .all() as string[];
}
function verifyDb(db: Database.Database) {
  return verifyDatabase(db);
}
function copyMedia(from: string, to: string, key: string) {
  const source = requireMediaFile(join(from, "media"), key);
  const [folder, name] = mediaKey(key);
  const dest = join(ensureChildDirectory(ensureChildDirectory(to, "media"), folder), name);
  const expected = checksum(source);
  copyFileSync(source, dest);
  const actual = checksum(dest);
  if (actual !== expected) throw new Error("Media copy failed: " + key);
  return actual;
}
function writeSnapshot(db: Database.Database, live: string, dest: string) {
  const path = join(dest, filename);
  db.prepare("VACUUM INTO ?").run(path);
  const copy = new Database(path, { readonly: true });
  try {
    const schema = verifyDb(copy);
    const files: Record<string, string> = Object.create(null);
    for (const key of images(copy)) files[key] = copyMedia(live, dest, key);
    writeFileSync(
      join(dest, "manifest.json"),
      JSON.stringify({ format: 1, schema, database: checksum(path), files }),
      { flag: "wx", flush: true },
    );
  } finally {
    copy.close();
  }
}

export function snapshot(db: Database.Database, live: string, parent: string, record?: (path: string) => void): string {
  mkdirSync(parent, { recursive: true });
  requireDirectory(parent);
  const staging = mkdtempSync(join(parent, ".wms-staging-"));
  const dest = join(parent, "wms-" + randomUUID());
  let published = false;
  const publish = () => {
    record?.(dest);
    renameSync(staging, dest);
    published = true;
  };
  try {
    writeSnapshot(db, live, staging);
    verifyRestorableSnapshot(staging, parent);
    if (record) db.transaction(publish)();
    else publish();
    return dest;
  } catch (error) {
    rmSync(published ? dest : staging, { recursive: true, force: true });
    throw error;
  }
}
export function activeDirectory(root: string) {
  const pointer = join(root, "active-dataset");
  if (!existsSync(pointer)) return root;
  const id = readFileSync(pointer, "utf8");
  if (!/^dataset-[a-f0-9-]{36}$/.test(id))
    throw Error("Invalid dataset pointer");
  const dir = join(root, id);
  if (!existsSync(join(dir, filename))) throw Error("Active database missing");
  return dir;
}
/** Copy and reopen a backup without running migrations on the verification copy. */
function copyVerifiedBackup(source: string, dest: string): void {
  requireDirectory(source);
  const manifestPath = join(source, "manifest.json");
  const sourceDatabase = join(source, filename);
  requireRegularFile(manifestPath);
  requireRegularFile(sourceDatabase);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (
    manifest?.format !== 1 || !manifest.files || typeof manifest.files !== "object" ||
    checksum(sourceDatabase) !== manifest.database
  )
    throw Error("Invalid backup checksum");
  const path = join(dest, filename);
  copyFileSync(sourceDatabase, path);
  if (checksum(path) !== manifest.database) throw Error("Database copy failed");
  const db = new Database(path, { readonly: true });
  try {
    if (verifyDb(db) !== manifest.schema) throw Error("Schema mismatch");
    for (const key of images(db))
      if (copyMedia(source, dest, key) !== manifest.files[key])
        throw Error("Invalid media checksum: " + key);
  } finally {
    db.close();
  }
}

export function verifyRestorableSnapshot(source: string, verificationParent: string): void {
  mkdirSync(verificationParent, { recursive: true });
  const copy = mkdtempSync(join(verificationParent, "verify-"));
  try {
    copyVerifiedBackup(source, copy);
  } finally {
    // Only this function's newly allocated verification directory is removed.
    rmSync(copy, { recursive: true, force: true });
  }
}

export function createVerifiedSnapshot(db: Database.Database, live: string, parent: string): string {
  return snapshot(db, live, parent);
}

export function stageRestore(source: string, root: string, finish?: (id: string) => void) {
  requireDirectory(root);
  const id = "dataset-" + randomUUID();
  const dest = join(root, id);
  const staging = mkdtempSync(join(root, ".restore-staging-"));
  let published = false;
  try {
    copyVerifiedBackup(source, staging);
    const db = new Database(join(staging, filename));
    try {
      db.pragma("foreign_keys=ON");
      runMigrations(db, CURRENT_SCHEMA_VERSION, {
        beforeUpgrade: () => { createVerifiedSnapshot(db, staging, join(staging, "backups")); },
      });
      verifyDb(db);
    } finally { db.close(); }
    renameSync(staging, dest);
    published = true;
    finish?.(id);
    return id;
  } catch (error) {
    rmSync(published ? dest : staging, { recursive: true, force: true });
    throw error;
  }
}
export function confirmStartup(root: string) {
  const marker = join(root, "restore-pending");
  if (existsSync(marker)) unlinkSync(marker);
}
export function rollbackRestore(root: string) {
  const marker = join(root, "restore-pending");
  if (!existsSync(marker)) return false;
  const previous = readFileSync(marker, "utf8"),
    pointer = join(root, "active-dataset");
  if (previous) {
    const temp = join(root, "previous-" + randomUUID());
    writeFileSync(temp, previous, { flush: true });
    renameSync(temp, pointer);
  } else if (existsSync(pointer)) unlinkSync(pointer);
  confirmStartup(root);
  return true;
}
export function activate(root: string, id: string) {
  const pointer = join(root, "active-dataset");
  const marker = join(root, "restore-pending");
  const temp = join(root, "active-" + randomUUID());
  const pending = temp + ".pending";
  let marked = false;
  try {
    if (lstatSync(marker, { throwIfNoEntry: false })) throw Error("Restore already pending");
    writeFileSync(temp, id, { flag: "wx", flush: true });
    const previous = existsSync(pointer) ? readFileSync(pointer) : "";
    writeFileSync(pending, previous, { flag: "wx", flush: true });
    renameSync(pending, marker);
    marked = true;
    renameSync(temp, pointer);
  } catch (error) {
    try {
      if (marked) unlinkSync(marker);
    } finally {
      rmSync(temp, { force: true });
      rmSync(pending, { force: true });
    }
    throw error;
  }
}
