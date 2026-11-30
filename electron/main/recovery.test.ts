import { it, expect } from "@jest/globals";
import Database from "better-sqlite3";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activeDirectory,
  activate,
  rollbackRestore,
  snapshot,
  stageRestore,
} from "./recovery";
import { runMigrations } from "./database/migrations";
it("restores media and WAL data to a separate dataset and can undo activation", () => {
  const root = mkdtempSync(join(tmpdir(), "wms-recovery-"));
  const db = new Database(join(root, "warehouse.sqlite"));
  try {
    db.pragma("journal_mode=WAL");
    runMigrations(db);
    mkdirSync(join(root, "media", "brands"), { recursive: true });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2XkAAAAASUVORK5CYII=", "base64");
    writeFileSync(join(root, "media/brands/test.png"), png);
    db.exec(
      "INSERT INTO brands(id,code,name,image_path,status,created_at,updated_at) VALUES('1','BR','Brand','brands/test.png','active','now','now')",
    );
    const saved = snapshot(db, root, join(root, "backups"));
    const id = stageRestore(saved, root);
    activate(root, id);
    expect(
      readFileSync(
        join(activeDirectory(root), "media/brands/test.png"),
      ),
    ).toEqual(png);
    const restored = new Database(join(activeDirectory(root), "warehouse.sqlite"), { readonly: true });
    try {
      expect(restored.prepare("SELECT image_path FROM brands WHERE id='1'").pluck().get()).toBe("brands/test.png");
      expect(restored.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(restored.pragma("foreign_key_check")).toEqual([]);
    } finally { restored.close(); }
    expect(rollbackRestore(root)).toBe(true);
    expect(activeDirectory(root)).toBe(root);
    writeFileSync(join(saved, "media/brands/test.png"), "bad");
    expect(() => stageRestore(saved, root)).toThrow("checksum");
    expect(readdirSync(root).filter(name => name.includes("staging"))).toEqual([]);
    expect(readdirSync(root).filter(name => name.startsWith("dataset-"))).toEqual([id]);
    writeFileSync(join(saved, "warehouse.sqlite"), "damaged QA fixture");
    expect(() => stageRestore(saved, root)).toThrow("checksum");
    expect(db.prepare("SELECT name FROM brands WHERE id='1'").pluck().get()).toBe("Brand");
    expect(activeDirectory(root)).toBe(root);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects missing media during snapshot creation, and leaves an earlier backup intact", () => {
  const root = mkdtempSync(join(tmpdir(), "wms-recovery-"));
  const db = new Database(join(root, "warehouse.sqlite"));
  try {
    runMigrations(db);
    const parent = join(root, "backups");
    const good = snapshot(db, root, parent);
    mkdirSync(join(root, "media", "brands"), { recursive: true });
    db.exec("INSERT INTO brands(id,code,name,image_path,status,created_at,updated_at) VALUES('1','BR','Brand','brands/missing.png','active','now','now')");
    expect(() => snapshot(db, root, parent)).toThrow();
    expect(readdirSync(parent)).toEqual([good.split(/[/\\]/).pop()]);
    expect(() => stageRestore(good, root)).not.toThrow();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["manifest.json", "warehouse.sqlite"])("rejects nonregular restore input %s before copying", name => {
  const root = mkdtempSync(join(tmpdir(), "wms-recovery-"));
  const db = new Database(join(root, "warehouse.sqlite"));
  try {
    runMigrations(db);
    const backup = snapshot(db, root, join(root, "backups"));
    renameSync(join(backup, name), join(backup, name + ".original"));
    symlinkSync(backup, join(backup, name), "junction");
    const before = readdirSync(root).sort();
    expect(() => stageRestore(backup, root)).toThrow("Expected a regular file");
    expect(readdirSync(root).sort()).toEqual(before);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("accepts selected parent paths and legacy Windows filenames through backup and restore", () => {
  const root = mkdtempSync(join(tmpdir(), "wms-recovery-"));
  const db = new Database(join(root, "warehouse.sqlite"));
  try {
    runMigrations(db);
    const key = "brands/صورة (2009) #1.JPG";
    mkdirSync(join(root, "media", "brands"), { recursive: true });
    writeFileSync(join(root, "media", key), "legacy image bytes");
    db.prepare("INSERT INTO brands(id,code,name,image_path,status,created_at,updated_at) VALUES('1','BR','Brand',?,'active','now','now')").run(key);
    const saved = snapshot(db, root, join(root, "User selected backups (نسخة)"));
    const id = stageRestore(saved, root);
    expect(readFileSync(join(root, id, "media", key), "utf8")).toBe("legacy image bytes");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
