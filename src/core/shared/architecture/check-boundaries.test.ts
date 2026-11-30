import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const checker = resolve(__dirname, "../../../../scripts/check-boundaries.cjs");

function check(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "wms-boundaries-"));
  try {
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {
      baseUrl: ".",
      paths: { "@core/*": ["src/core/*"] },
    } }));
    for (const [name, source] of Object.entries(files)) {
      const file = join(root, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
    const result = spawnSync(process.execPath, [checker], {
      cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(["application", "domain"])("rejects %s imports of same-module infrastructure", layer => {
  const result = check({
    [`src/core/identity/${layer}/consumer.ts`]: `import type { Adapter } from "@core/identity/infrastructure/adapter";`,
    "src/core/identity/infrastructure/adapter.ts": "export interface Adapter {}",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`src/core/identity/${layer}/consumer.ts imports src/core/identity/infrastructure/adapter.ts`);
});

it.each([
  ["application", "node:crypto"], ["domain", "crypto"], ["application", "fs/promises"],
  ["domain", "node:sqlite"], ["application", "better-sqlite3"], ["domain", "sqlite3"],
  ["application", "electron"], ["domain", "electron/main"],
])("rejects platform import %s -> %s before resolving external packages", (layer, dependency) => {
  const result = check({ [`src/core/identity/${layer}/consumer.ts`]: `import "${dependency}";` });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`src/core/identity/${layer}/consumer.ts imports ${dependency}`);
});

it("allows infrastructure-to-application, shared types, and cross-module public contracts", () => {
  const result = check({
    "src/core/identity/infrastructure/adapter.ts": 'import type { Port } from "../application/ports"; import "node:crypto";',
    "src/core/identity/application/ports.ts": 'import type { Shared } from "../../shared/types"; export type Port = Shared;',
    "src/core/identity/public.ts": 'export type { Port } from "./application/ports";',
    "src/core/shared/types.ts": "export interface Shared {}",
    "src/core/catalog/application/consumer.ts": 'import type { Port } from "@core/identity/public";',
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("passed for 5 modules");
});

it("still rejects private cross-module imports", () => {
  const result = check({
    "src/core/catalog/application/consumer.ts": 'import "@core/identity/application/ports";',
    "src/core/identity/application/ports.ts": "export {};",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("imports private src/core/identity/application/ports.ts");
});

it("still rejects import cycles", () => {
  const result = check({
    "src/core/identity/application/a.ts": 'import "./b";',
    "src/core/identity/application/b.ts": 'import "./a";',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("src/core/identity/application/a.ts -> src/core/identity/application/b.ts -> src/core/identity/application/a.ts");
});

it("rejects acyclic Domain-to-Application imports, including types", () => {
  const result = check({
    "src/core/identity/domain/entity.ts": 'import type { Port } from "../application/ports";',
    "src/core/identity/application/ports.ts": "export interface Port {}",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("src/core/identity/domain/entity.ts imports src/core/identity/application/ports.ts");
});

it("rejects a Domain runtime dependency on Application through a public barrel", () => {
  const result = check({
    "src/core/catalog/domain/entity.ts": 'import { service } from "@core/identity/public";',
    "src/core/identity/public.ts": 'export { service } from "./application/service";',
    "src/core/identity/application/service.ts": "export const service = 1;",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("src/core/catalog/domain/entity.ts -> src/core/identity/public.ts -> src/core/identity/application/service.ts");
});

it("allows a Domain public type dependency and host composition of adapters", () => {
  const result = check({
    "src/core/catalog/domain/entity.ts": 'import { type Port } from "@core/identity/public";',
    "src/core/identity/public.ts": 'export type { Port } from "./application/ports"; export { service } from "./application/service";',
    "src/core/identity/application/ports.ts": "export interface Port {}",
    "src/core/identity/application/service.ts": "export const service = 1;",
    "src/core/identity/infrastructure/adapter.ts": 'import "node:fs";',
    "electron/main/main.ts": 'import "@core/identity/infrastructure/adapter";',
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it.each(["src/shared", "src/core/shared"])("rejects indirect platform access from portable %s", shared => {
  const result = check({
    [`${shared}/public.ts`]: 'export type { Adapter } from "./internal";',
    [`${shared}/internal.ts`]: 'import type { Stats } from "node:fs"; export type Adapter = Stats;',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/(?:public\.ts -> )?src\/(?:core\/)?shared\/internal\.ts -> node:fs/);
});

it("rejects an Application dependency on infrastructure through a public barrel", () => {
  const result = check({
    "src/core/catalog/application/consumer.ts": 'import type { Adapter } from "@core/identity/public";',
    "src/core/identity/public.ts": 'export type { Adapter } from "./infrastructure/adapter";',
    "src/core/identity/infrastructure/adapter.ts": "export interface Adapter {}",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("src/core/catalog/application/consumer.ts -> src/core/identity/public.ts -> src/core/identity/infrastructure/adapter.ts");
});
