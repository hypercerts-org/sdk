// Packs each publishable package and installs the tarball into an isolated
// consumer project outside the workspace. This catches packaging errors
// (bad exports, missing files, leftover workspace: specifiers) that workspace
// symlinks would otherwise hide.
//
// Run after `pnpm build` (see the `check:package` script).

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build as viteBuild } from "vite";

const root = resolve(import.meta.dirname, "..");
const rootManifest = readJson(join(root, "package.json"));
const pinned = (name) => {
  const version = rootManifest.devDependencies?.[name];
  if (!version) throw new Error(`check-package: ${name} must be a root devDependency`);
  return version;
};

const packages = [{ name: "@hypercerts-org/sdk", dir: join(root, "packages/sdk") }];
const budgetsPath = join(import.meta.dirname, "size-budgets.json");

// Operation-like export prefixes used to pick a domain operation from a subpath's value exports,
// skipping shared error classes and helper functions.
const OPERATION_EXPORT_PATTERN =
  /^(create|update|delete|add|remove|list|set|upload|follow|unfollow|like|unlike|repost|unrepost|award|respond|sign|attestationCid)/;

// The SDK's @atproto/lex peer is installed in the consumer at the version the SDK is developed
// against, so the check does not depend on what the registry serves for the peer range.
const sdkManifest = readJson(join(packages[0].dir, "package.json"));
const lexVersion = sdkManifest.devDependencies?.["@atproto/lex"];
if (!lexVersion) {
  throw new Error(
    "check-package: @atproto/lex must be an exact-pinned devDependency of packages/sdk; the consumer installs that version as the peer",
  );
}

const work = mkdtempSync(join(tmpdir(), "hypercerts-sdk-consumer-"));
try {
  const tarballs = packages.map((pkg) => packPackage(pkg, work));
  const consumer = createConsumer(work, tarballs);
  checkNode(consumer);
  checkTypes(consumer);
  const totalBrowserGzipBytes = checkBrowserBuild(consumer);
  await checkSizeBudgets(tarballs, consumer, totalBrowserGzipBytes);
  console.log("check-package: all consumer checks passed");
} finally {
  rmSync(work, { recursive: true, force: true });
}

function packPackage(pkg, dest) {
  run("pnpm", ["pack", "--pack-destination", dest], pkg.dir);
  const tarball = readdirSync(dest).find(
    (file) => file.endsWith(".tgz") && file.startsWith(slug(pkg.name)),
  );
  if (!tarball) throw new Error(`check-package: no tarball produced for ${pkg.name}`);

  const extracted = join(dest, `${slug(pkg.name)}-extracted`);
  run("mkdir", ["-p", extracted], dest);
  run("tar", ["-xzf", join(dest, tarball), "-C", extracted], dest);
  const packedManifest = readFileSync(join(extracted, "package", "package.json"), "utf8");
  if (packedManifest.includes("workspace:")) {
    throw new Error(
      `check-package: packed ${pkg.name} still contains workspace: dependency specifiers`,
    );
  }
  const path = join(dest, tarball);
  return { name: pkg.name, path, bytes: statSync(path).size };
}

function createConsumer(dir, tarballs) {
  const consumer = join(dir, "consumer");
  run("mkdir", ["-p", join(consumer, "src")], dir);
  writeJson(join(consumer, "package.json"), {
    name: "consumer",
    private: true,
    type: "module",
    dependencies: {
      ...Object.fromEntries(tarballs.map((t) => [t.name, `file:${t.path}`])),
      "@atproto/lex": lexVersion,
    },
    devDependencies: { typescript: pinned("typescript"), vite: pinned("vite") },
  });
  const specifiers = packages.flatMap(entryPoints);
  const imports = specifiers.map((s, i) => `import * as entry${i} from "${s}";`).join("\n");
  const uses = specifiers.map((_, i) => `entry${i}`).join(", ");
  writeFileSync(join(consumer, "src", "main.ts"), `${imports}\nconsole.log([${uses}]);\n`);
  writeFileSync(
    join(consumer, "index.html"),
    '<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>\n',
  );
  writeJson(join(consumer, "tsconfig.json"), {
    compilerOptions: {
      target: "es2024",
      module: "nodenext",
      moduleResolution: "nodenext",
      strict: true,
      noEmit: true,
      types: [],
      lib: ["es2024", "dom"],
    },
    include: ["src"],
  });
  // A workspace file of its own makes the consumer a separate pnpm workspace root, so pnpm does not
  // treat the temp dir as part of this repo. It also answers pnpm's build-script prompt: pnpm fails
  // the install if a dependency has an unreviewed build script, and @atproto/lex pulls in
  // core-js, whose postinstall only prints a banner.
  writeFileSync(join(consumer, "pnpm-workspace.yaml"), "allowBuilds:\n  core-js: false\n");
  run("pnpm", ["install", "--no-frozen-lockfile"], consumer);
  return consumer;
}

// Every importable subpath in a package's `exports`, such as `.` or `./blob`.
function publicSubpaths(pkg) {
  const { exports } = readJson(join(pkg.dir, "package.json"));
  return Object.keys(exports).filter((subpath) => subpath !== "./package.json");
}

// Every importable subpath in a package's `exports`, as a specifier such as `@hypercerts-org/sdk/blob`.
function entryPoints(pkg) {
  return publicSubpaths(pkg).map((subpath) => pkg.name + subpath.slice(1));
}

function checkNode(consumer) {
  const script = packages
    .flatMap(entryPoints)
    .map((specifier) => `await import(${JSON.stringify(specifier)});`)
    .join("");
  run("node", ["--input-type=module", "-e", script], consumer);
  console.log("check-package: Node resolves package entry points");
}

function checkTypes(consumer) {
  run("pnpm", ["exec", "tsc", "-p", "tsconfig.json"], consumer);
  console.log("check-package: TypeScript resolves package declarations");
}

function checkBrowserBuild(consumer) {
  run("pnpm", ["exec", "vite", "build", "--logLevel", "warn"], consumer);
  const bytes = directoryJsGzipBytes(join(consumer, "dist"));
  console.log("check-package: browser build bundles the package");
  return bytes;
}

async function checkSizeBudgets(tarballs, consumer, totalBrowserGzipBytes) {
  const budgets = readJson(budgetsPath);
  const failures = [];
  const rows = [];
  const sdk = packages[0];
  const tarball = tarballs.find((entry) => entry.name === sdk.name);
  if (!tarball) throw new Error(`check-package: no packed tarball recorded for ${sdk.name}`);

  recordSize({
    label: `tarball ${sdk.name} (.tgz, already gzip-compressed)`,
    measuredBytes: tarball.bytes,
    budgetKiB: budgets.tarballKiB,
    budgetSource: "scripts/size-budgets.json tarballKiB",
    hint: "Check what pnpm pack includes (packages/sdk/package.json `files`, dist and src). Run `pnpm pack` and inspect the tarball listing. Update scripts/size-budgets.json only when the growth is intended.",
    rows,
    failures,
  });
  recordSize({
    label: "total browser bundle (minified JS, gzip level 9)",
    measuredBytes: totalBrowserGzipBytes,
    budgetKiB: budgets.totalBrowserGzipKiB,
    budgetSource: "scripts/size-budgets.json totalBrowserGzipKiB",
    hint: "Find which subpath grew in the per-subpath rows below. Update scripts/size-budgets.json only when the growth is intended.",
    rows,
    failures,
  });

  const subpaths = publicSubpaths(sdk);
  const exportsBySpecifier = discoverValueExports(consumer, sdk, subpaths);
  const probeDir = join(consumer, "src", "size-probes");
  mkdirSync(probeDir, { recursive: true });

  for (const subpath of subpaths) {
    const specifier = sdk.name + subpath.slice(1);
    const discovered = exportsBySpecifier[specifier] ?? { functions: [], values: [] };
    const probe = pickProbe(subpath, specifier, discovered, failures);
    if (!probe) continue;

    const probeFile = join(
      probeDir,
      `${subpath === "." ? "root" : subpath.slice(2).replaceAll("/", "-")}.ts`,
    );
    writeFileSync(
      probeFile,
      `import { ${probe} } from ${JSON.stringify(specifier)};\nconsole.log(${probe});\n`,
    );
    const bundle = await viteBuild({
      root: consumer,
      configFile: false,
      logLevel: "warn",
      mode: "production",
      build: {
        write: false,
        minify: true,
        sourcemap: false,
        rollupOptions: { input: probeFile },
      },
    });
    recordSize({
      label: `${specifier} using { ${probe} } (minified JS, gzip level 9)`,
      measuredBytes: bundleJsGzipBytes(bundle),
      budgetKiB: budgets.subpathGzipKiB,
      budgetSource: "scripts/size-budgets.json subpathGzipKiB",
      hint: `This bundle imports one named export. Check whether ${specifier} grew, now pulls a new dependency, or includes modules from another public subpath. Update scripts/size-budgets.json only when the growth is intended.`,
      rows,
      failures,
    });
  }

  console.log("check-package: size budgets (KiB = 1024 bytes)");
  for (const row of rows) console.log(row);
  if (failures.length > 0) {
    console.error("check-package: size budget check failed:");
    for (const failure of failures) console.error(`  - ${failure}`);
    console.error(
      "check-package: if the growth is intended, update scripts/size-budgets.json and explain why (see docs/package-size-budgets.md)",
    );
    throw new Error(`check-package: ${failures.length} size budget check(s) failed`);
  }
  console.log(`check-package: ${rows.length} size budgets passed`);
}

function discoverValueExports(consumer, sdk, subpaths) {
  const specifiers = subpaths.map((subpath) => sdk.name + subpath.slice(1));
  const script = `const specs = ${JSON.stringify(specifiers)};
const out = {};
for (const specifier of specs) {
  const module = await import(specifier);
  out[specifier] = {
    functions: Object.keys(module).filter((name) => typeof module[name] === "function").sort(),
    values: Object.keys(module).sort(),
  };
}
console.log(JSON.stringify(out));`;
  const output = execFileSync("node", ["--input-type=module", "-e", script], {
    cwd: consumer,
    encoding: "utf8",
  });
  return JSON.parse(output);
}

function pickProbe(subpath, specifier, discovered, failures) {
  const operationFunctions = discovered.functions.filter((name) =>
    OPERATION_EXPORT_PATTERN.test(name),
  );
  const lowerNamedFunctions = discovered.functions.filter((name) => /^[a-z]/.test(name));
  const probe =
    operationFunctions[0] ??
    lowerNamedFunctions[0] ??
    discovered.functions[0] ??
    discovered.values[0];
  if (!probe) {
    failures.push(
      `no exported value found to probe public subpath "${subpath}" (${specifier})\n    Export an operation from the subpath so the size check can cover it automatically.`,
    );
    return null;
  }
  return probe;
}

function recordSize({ label, measuredBytes, budgetKiB, budgetSource, hint, rows, failures }) {
  const validBudget =
    typeof budgetKiB === "number" && Number.isFinite(budgetKiB) && budgetKiB > 0 ? budgetKiB : null;
  if (validBudget === null) {
    rows.push(`  FAIL  ${label}: ${formatKiB(measuredBytes)} (invalid budget)`);
    failures.push(
      `${label}: invalid or missing budget ${JSON.stringify(budgetKiB)} in ${budgetSource}\n    Set it to a positive number of KiB. ${hint}`,
    );
    return;
  }

  const passed = measuredBytes <= validBudget * 1024;
  rows.push(
    `  ${passed ? "PASS" : "FAIL"}  ${label}: ${formatKiB(measuredBytes)} / ${validBudget.toFixed(1)} KiB budget`,
  );
  if (!passed) {
    failures.push(
      `${label}: ${formatKiB(measuredBytes)} exceeds ${validBudget.toFixed(1)} KiB budget by ${formatKiB(measuredBytes - validBudget * 1024)}\n    ${hint}`,
    );
  }
}

function buildChunks(buildResult) {
  const outputs = Array.isArray(buildResult) ? buildResult : [buildResult];
  return outputs.flatMap((output) => output.output.filter((item) => item.type === "chunk"));
}

function bundleJsGzipBytes(buildResult) {
  let bytes = 0;
  for (const chunk of buildChunks(buildResult)) bytes += gzipBytes(chunk.code);
  if (bytes === 0) throw new Error("check-package: Vite build produced no JS chunks to measure");
  return bytes;
}

function directoryJsGzipBytes(dir) {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    bytes += gzipBytes(readFileSync(join(entry.parentPath, entry.name)));
    files += 1;
  }
  if (files === 0) throw new Error(`check-package: no JS files found in ${dir} to measure`);
  return bytes;
}

function gzipBytes(content) {
  return gzipSync(content, { level: 9 }).byteLength;
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

function slug(name) {
  return name.replace(/^@/, "").replace("/", "-");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
