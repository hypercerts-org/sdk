import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Check the final URLs emitted by the theme, including links in Markdown examples.
export function checkReference(root, version) {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .filter((file) => file !== "reference.json")
    .sort();
  const digest = createHash("sha256");
  const anchors = new Map();
  const links = [];
  for (const file of files) {
    const data = readFileSync(join(root, file));
    digest.update(`${file}\0${data.length}\0`).update(data);
    if (!file.endsWith(".html")) continue;
    const html = data.toString();
    anchors.set(file, new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1])));
    for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      const target = new URL(href, `https://sdk.hypercerts.dev/${file}`);
      if (target.origin !== "https://sdk.hypercerts.dev") continue;
      const path = decodeURIComponent(target.pathname.slice(1)) || "index.html";
      links.push({ file, href, path, id: decodeURIComponent(target.hash.slice(1)) });
    }
  }
  if (!anchors.has("index.html")) throw new Error("Missing SDK reference index");
  for (const { file, href, path, id } of links) {
    if (!anchors.has(path) || (id && !anchors.get(path).has(id))) {
      throw new Error(`Broken SDK link in ${file}: ${href}`);
    }
  }
  const manifest = { version, sha256: digest.digest("hex") };
  writeFileSync(join(root, "reference.json"), `${JSON.stringify(manifest)}\n`);
}
