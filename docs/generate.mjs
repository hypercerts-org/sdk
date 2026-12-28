import { copyFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Application, Converter, DefaultTheme, ReflectionKind } from "typedoc";
import ts from "typescript";
import sdk from "../packages/sdk/package.json" with { type: "json" };
import { checkReference } from "./check-reference.mjs";

// Keep the public import path even when it differs from the source directory.
const entries = new Map();
for (const [path, target] of Object.entries(sdk.exports)) {
  if (path === "./package.json") continue;
  const file = target.types.replace("./dist/", "src/").replace(/\.d\.ts$/, ".ts");
  entries.set(resolve("../packages/sdk", file), path.replace(/^\./, sdk.name));
}

const mdn = "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects";
const external = new Map([
  ["Error", `${mdn}/Error`],
  ["TypeError", `${mdn}/TypeError`],
  ["TypedBlobRef", "https://atproto.com/specs/blob"],
]);
const guide = "https://docs.hypercerts.org/reference/sdk";
const app = await Application.bootstrap({
  name: `SDK reference · ${sdk.version}`,
  entryPoints: [...entries.keys()],
  validation: { notDocumented: true },
  requiredToBeDocumented: ["Function"],
  theme: "hypercerts",
  navigation: { includeFolders: false, excludeReferences: true },
  headings: { readme: false },
  // The global hierarchy omits SDK result types with external base classes.
  includeHierarchySummary: false,
  disableSources: true,
  readme: "none",
  customCss: "reference.css",
  favicon: "favicon.ico",
  hideGenerator: true,
  navigationLinks: {
    Docs: guide,
    GitHub: "https://github.com/hypercerts-org/sdk",
  },
  // Generic conditional types cannot be inlined. The public alias explains
  // how to clear a weight and links to the underlying CollectionItemInput.
  intentionallyNotExported: ["ClearableWeight", "JsonOf", "StoredDocument"],
});

// Only shorten module names in the sidebar. Keep the full import everywhere else.
class ReferenceTheme extends DefaultTheme {
  buildNavigation(project) {
    const items = super.buildNavigation(project);
    for (const item of items) item.text = item.text.replace(`${sdk.name}/`, "");
    return items;
  }
}
app.renderer.defineTheme("hypercerts", ReferenceTheme);

// Short TSDoc links can refer to an operation from another entry point. Resolve
// unique names across public modules, leaving ambiguities for TypeDoc to flag.
app.converter.on(Converter.EVENT_RESOLVE_BEGIN, ({ project }) => {
  const symbols = new Map();
  for (const mod of project.children) {
    for (const child of mod.children ?? []) {
      if (child.kindOf(ReflectionKind.Reference)) continue;
      symbols.set(child.name, symbols.has(child.name) ? null : child);
    }
  }
  for (const reflection of Object.values(project.reflections)) {
    const comment = reflection.comment;
    if (!comment) continue;
    for (const part of [comment.summary, ...comment.blockTags.map((tag) => tag.content)].flat()) {
      if (part.kind !== "inline-tag" || part.tag !== "@link") continue;
      if (external.has(part.text)) part.target = external.get(part.text);
      if (part.target) continue;
      const [name, ...path] = part.text.split(".");
      const symbol = symbols.get(name);
      if (symbol) part.target = path.length ? symbol.getChildByName(path) : symbol;
    }
  }
});

// Supply TypeDoc-specific hints in memory so the SDK ships standard TSDoc.
// In particular, factory-created functions would otherwise render as variables
// of private types, without the concrete parameter and return types.
const config = resolve("../packages/sdk/tsconfig.build.json");
const { options } = ts.getParsedCommandLineOfConfigFile(
  config,
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => {
      throw new Error(error.messageText);
    },
  },
);
const host = ts.createCompilerHost(options);
const read = host.readFile;
const src = resolve("../packages/sdk/src") + sep;
host.readFile = (file) => {
  const source = read(file);
  if (!resolve(file).startsWith(src)) return source;
  return source
    ?.replace(/\/\*\*.*?\*\//gs, (comment, offset) =>
      comment.includes("@returns") &&
      /^\s*export const /.test(source.slice(offset + comment.length))
        ? comment.replace(/\*\/$/, "* @function\n */")
        : comment,
    )
    .replace(/^export type (?:MediaPatch|MediaInputValue|BlobInput)\b/gm, "/** @inline */\n$&")
    .replace(/@example (.*`.*)/g, "@example\n * $1");
};
const program = ts.createProgram([...entries.keys()], options, host);
const project = app.converter.convert(
  [...entries].map(([file, displayName]) => {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) throw new Error(`Missing entry point for ${displayName}: ${file}`);
    return { displayName, program, sourceFile };
  }),
);

// Use reflection links so the index follows TypeDoc's URLs and new operations
// appear automatically, including those created by a factory.
const text = (text) => ({ kind: "text", text });
const link = (target) => ({ kind: "inline-tag", tag: "@link", target, text: target.name });
project.readme = [
  text(
    `# TypeScript SDK\n\n[Get started with the SDK](${guide}) or choose a function below for its parameters, return value, errors and examples.\n`,
  ),
];
for (const mod of project.children) {
  project.readme.push(text("\n## "), link(mod), text("\n\n"));
  for (const child of mod.children ?? []) {
    if (child.kindOf(ReflectionKind.Variable)) {
      // Without @returns a factory export can silently disappear from the function index.
      const symbol = project.getSymbolFromReflection(child);
      if (symbol && program.getTypeChecker().getTypeOfSymbol(symbol).getCallSignatures().length) {
        throw new Error(`Expected a documented function signature for ${child.getFullName()}`);
      }
    }
    if (child.kindOf(ReflectionKind.Function)) {
      if (!child.signatures?.some((signature) => signature.comment?.getTag("@example"))) {
        throw new Error(`Missing @example for ${child.getFullName()}`);
      }
      project.readme.push(text("- "), link(child), text("\n"));
    }
  }
}
app.validate(project);
await app.generateDocs(project, "dist");
if (app.logger.hasErrors() || app.logger.hasWarnings()) process.exitCode = 1;

copyFileSync("logo-horizontal.svg", "dist/assets/logo-horizontal.svg");
for (const family of ["instrument-sans", "geist-mono"]) {
  const dir = `node_modules/@fontsource-variable/${family}`;
  copyFileSync(`${dir}/files/${family}-latin-wght-normal.woff2`, `dist/assets/${family}.woff2`);
  copyFileSync(`${dir}/LICENSE`, `dist/assets/${family}-LICENSE.txt`);
}
checkReference("dist", sdk.version);
