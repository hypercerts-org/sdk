import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import sdk from "../packages/sdk/package.json" with { type: "json" };

// Keep the root URL on beta only until the first stable AT Protocol SDK.
// In particular, never replace stable docs with a later prerelease or a stale rerun.
const tags = JSON.parse(execFileSync("npm", ["view", sdk.name, "dist-tags", "--json"]));
const channel = Number(tags.latest.split(".")[0]) >= 3 ? "latest" : "beta";
assert.equal(sdk.version, tags[channel], `Expected ${sdk.name}@${channel} on npm`);
const manifest = JSON.parse(readFileSync("docs/dist/reference.json"));
assert.equal(manifest.version, sdk.version);

// A docs-only rebuild may include TSDoc edits, but not unreleased code or exports.
const tag = `${sdk.name}@${sdk.version}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const published = JSON.parse(git("show", `${tag}:packages/sdk/package.json`));
assert.deepEqual(sdk.exports, published.exports);
const printer = ts.createPrinter({ removeComments: true });
const changed = git("diff", "--name-only", "-z", tag, "--", "packages/sdk/src");
for (const path of changed.split("\0").filter(Boolean)) {
  if (path.endsWith(".test.ts") || path.includes("/test-utils/")) continue;
  const normalize = (source) =>
    printer.printFile(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  if (normalize(git("show", `${tag}:${path}`)) !== normalize(readFileSync(path, "utf8"))) {
    throw new Error(`Unreleased SDK changes in ${path}. Publish the package first.`);
  }
}
console.log(`Verified reference for ${tag} (${channel})`);
