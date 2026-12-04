import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(packageRoot, "dist");
const projects = [
  "types",
  "api-client",
  "shared",
  "voice-editor",
  "frontend-core"
];

const staging = await mkdtemp(path.join(packageRoot, ".pack-"));
try {
  const aliases = new Map();
  const sources = [];
  for (const project of projects) {
    const directory = path.join(root, "packages", project);
    const source = path.join(directory, "src");
    const manifest = JSON.parse(
      await readFile(path.join(directory, "package.json"), "utf8")
    );
    const destination =
      project === "frontend-core" ? staging : path.join(staging, project);
    for (const [key, entry] of Object.entries(manifest.exports)) {
      const file = typeof entry === "string" ? entry : entry.import;
      assert.ok(file.startsWith("./src/"), file);
      aliases.set(
        key === "." ? manifest.name : manifest.name + key.slice(1),
        path.join(destination, file.slice(6))
      );
    }

    for (const file of await readdir(source, {
      recursive: true,
      withFileTypes: true
    })) {
      if (!file.isFile()) continue;
      const original = path.join(file.parentPath, file.name);
      const relative = path.relative(source, original);
      if (file.name.includes(".test.") || relative.startsWith("fixtures/"))
        continue;
      const target = path.join(destination, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(original, target);
      if (/\.tsx?$/.test(file.name) && !file.name.endsWith(".d.ts"))
        sources.push(target);
    }
  }

  // Rewrite only module specifiers in the staged sources. Workspace packages
  // keep their existing imports, while the tarball uses native ESM paths.
  for (const file of sources) {
    const source = await readFile(file, "utf8");
    const parsed = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true
    );
    const edits = [];
    function visit(node) {
      let specifier;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        specifier = node.moduleSpecifier;
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument)
      ) {
        specifier = node.argument.literal;
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        specifier = node.arguments[0];
      }
      if (specifier && ts.isStringLiteral(specifier)) {
        const alias = aliases.get(specifier.text);
        const relative = specifier.text.startsWith(".")
          ? path.resolve(path.dirname(file), specifier.text)
          : undefined;
        const target = alias ?? relative;
        if (target) {
          const resolved = [
            target,
            `${target}.ts`,
            `${target}.tsx`,
            path.join(target, "index.ts")
          ].find(
            (candidate) =>
              /\.(?:tsx?|json)$/.test(candidate) && existsSync(candidate)
          );
          assert.ok(resolved, `Unresolved module ${specifier.text} in ${file}`);
          const targetPath = path
            .relative(path.dirname(file), resolved)
            .replace(/\.tsx?$/, ".js");
          const name = JSON.stringify(
            targetPath.startsWith(".") ? targetPath : "./" + targetPath
          );
          const attributes =
            resolved.endsWith(".json") &&
            ts.isImportDeclaration(node) &&
            !node.attributes
              ? ' with { type: "json" }'
              : "";
          edits.push([
            specifier.getStart(parsed),
            specifier.end,
            name + attributes
          ]);
        } else {
          assert.ok(
            !specifier.text.startsWith("@tsz/"),
            `Unknown workspace entry ${specifier.text}`
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(parsed);
    let rewritten = source;
    for (const [start, end, replacement] of edits.reverse()) {
      rewritten =
        rewritten.slice(0, start) + replacement + rewritten.slice(end);
    }
    if (rewritten !== source) await writeFile(file, rewritten);
  }

  await rm(output, { recursive: true, force: true });
  const compiler = ts.createProgram(sources, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    jsx: ts.JsxEmit.ReactJSX,
    rootDir: staging,
    outDir: output,
    strict: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    declaration: true,
    noEmitOnError: true,
    resolveJsonModule: true
  });
  const diagnostics = ts.getPreEmitDiagnostics(compiler);
  if (diagnostics.length > 0) {
    throw new Error(
      ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (file) => file,
        getCurrentDirectory: () => packageRoot,
        getNewLine: () => "\n"
      })
    );
  }
  assert.equal(compiler.emit().emitSkipped, false);

  await cp(
    path.join(staging, "shared/fonts"),
    path.join(output, "shared/fonts"),
    { recursive: true }
  );
  await cp(
    path.join(staging, "shared/fonts.css"),
    path.join(output, "shared/fonts.css")
  );
  await cp(
    path.join(staging, "voice-editor/reader.css"),
    path.join(output, "voice-editor/reader.css")
  );
  const fonts = await readFile(
    path.join(staging, "voice-editor/fonts.css"),
    "utf8"
  );
  await writeFile(
    path.join(output, "voice-editor/fonts.css"),
    fonts.replace('"@tsz/shared/fonts.css"', '"../shared/fonts.css"')
  );

  const contracts = path.join(output, "contracts");
  await mkdir(contracts);
  for (const filename of [
    "consumer-contract.mjs",
    "web.contract.json",
    "admin.contract.json"
  ]) {
    await cp(
      path.join(root, "packages/api-client/scripts", filename),
      path.join(contracts, filename)
    );
  }
  await cp(
    path.join(staging, "api-client/openapi.snapshot.json"),
    path.join(contracts, "openapi.snapshot.json")
  );
  await cp(
    path.join(root, "packages/api-client/scripts/sync-openapi.mjs"),
    path.join(contracts, "sync-openapi.mjs")
  );
} finally {
  await rm(staging, { recursive: true, force: true });
}
