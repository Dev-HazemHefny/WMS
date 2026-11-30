const fs = require("node:fs");
const { isBuiltin } = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const root = process.cwd();
const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
const options = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  root,
).options;
const graph = new Map();
const platformImports = new Map();
const runtimeGraph = new Map();
const relative = (p) => path.relative(root, p).replaceAll("\\", "/");
const isDomain = (file) => /^src\/core\/[^/]+\/domain\//.test(file);
const isApplication = (file) => /^src\/core\/[^/]+\/application\//.test(file);
const isInfrastructure = (file) => /^src\/core\/[^/]+\/infrastructure\//.test(file);
const isShared = (file) => /^(src\/shared|src\/core\/shared)\//.test(file);
const isPlatform = (name) =>
  name.startsWith("node:") || isBuiltin(name) || /^(electron|better-sqlite3|sqlite3)(\/|$)/.test(name);

function typeOnlySpecifiers(file, source) {
  const positions = new Set();
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
    const bindings = ts.isImportDeclaration(statement) ? clause?.namedBindings : statement.exportClause;
    const onlyNamedTypes = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
      !clause.name && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
    if (statement.moduleSpecifier && (clause?.isTypeOnly || onlyNamedTypes)) {
      positions.add(statement.moduleSpecifier.getStart(ast));
    }
  }
  return positions;
}

function visit(file) {
  if (graph.has(file)) return;
  const imports = [];
  graph.set(file, imports);
  const runtimeImports = [];
  runtimeGraph.set(file, runtimeImports);
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const isDomainOrApplication = isDomain(file) || isApplication(file);
  const typeOnly = typeOnlySpecifiers(file, source);
  for (const statement of ts.preProcessFile(source, true, true).importedFiles) {
    const name = statement.fileName;
    if (isPlatform(name)) {
      if (isDomainOrApplication) throw Error(file + " imports " + name);
      platformImports.set(file, name);
    }
    const found = ts.resolveModuleName(
      name,
      path.join(root, file),
      options,
      ts.sys,
    ).resolvedModule;
    if (
      file.startsWith("src/renderer/") &&
      (name === "electron" ||
        name.startsWith("node:") ||
        name === "better-sqlite3")
    )
      throw Error(file + " imports " + name);
    if (!found) continue;
    const target = relative(found.resolvedFileName);
    if ((isDomainOrApplication && isInfrastructure(target)) || (isDomain(file) && isApplication(target)))
      throw Error(file + " imports " + target);
    if (found.isExternalLibraryImport) continue;
    if (
      file.startsWith("src/renderer/") &&
      /^(electron|src\/(core|platform))\//.test(target)
    )
      throw Error(file + " imports " + target);
    if (file.startsWith("src/core/") && target.startsWith("electron/"))
      throw Error(file + " imports " + target);
    const owner = file.match(/^src\/core\/([^/]+)/)?.[1],
      dependency = target.match(/^src\/core\/([^/]+)/)?.[1];
    if (
      owner &&
      dependency &&
      owner !== dependency &&
      dependency !== "shared" &&
      !target.endsWith("/public.ts")
    )
      throw Error(file + " imports private " + target);
    imports.push(target);
    if (!typeOnly.has(statement.pos)) runtimeImports.push(target);
    visit(target);
  }
}
for (const base of ["src", "electron"])
  for (const file of ts.sys.readDirectory(base, [".ts", ".tsx"]))
    if (!file.endsWith(".test.ts")) visit(relative(path.resolve(file)));
const complete = new Set();
function cycles(file, stack) {
  if (stack.includes(file)) throw Error(stack.concat(file).join(" -> "));
  if (complete.has(file)) return;
  for (const next of graph.get(file) || []) cycles(next, stack.concat(file));
  complete.add(file);
}
for (const file of graph.keys()) cycles(file, []);

function checkReachability(file, imports, forbidden, complete, stack = []) {
  const path = stack.concat(file);
  const invalid = forbidden(file);
  if (invalid) throw Error(path.concat(invalid === file ? [] : [invalid]).join(" -> "));
  if (complete.has(file)) return;
  for (const target of imports.get(file) || []) checkReachability(target, imports, forbidden, complete, path);
  complete.add(file);
}

const portable = new Set();
const domain = new Set();
for (const file of graph.keys()) {
  if (isShared(file) || isDomain(file) || isApplication(file)) {
    checkReachability(file, graph, target => platformImports.get(target) ||
      ((isInfrastructure(target) || target.startsWith("electron/")) && target), portable);
  }
  // Public type re-exports support Domain contracts and create no runtime dependency.
  if (isDomain(file)) checkReachability(file, runtimeGraph, target => isApplication(target) && target, domain);
}
console.log("Architecture import check passed for " + graph.size + " modules.");
