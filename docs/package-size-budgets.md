# Package size budgets

`pnpm check:package` enforces three size budgets from [`scripts/size-budgets.json`](../scripts/size-budgets.json). CI runs it for every pull request, so significant growth or tree-shaking loss is caught before release.

Sizes are reported in KiB (1 KiB = 1024 bytes). Browser bundle sizes are gzip level 9 (`node:zlib`) over minified production JavaScript.

## The three numbers

| Budget                | What it limits                                                                                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tarballKiB`          | Size of the `.tgz` produced by `pnpm --dir packages/sdk pack`. The `.tgz` is already gzip-compressed.                                                                                         |
| `totalBrowserGzipKiB` | The existing Vite production build of a consumer that imports every public entry point, as the sum of gzipped `.js` chunks.                                                                   |
| `subpathGzipKiB`      | Every public subpath probe: a minimal Vite production build that imports one named operation from that subpath, as the sum of gzipped `.js` chunks. This is one cap applied to every subpath. |

Public subpaths are discovered automatically from `packages/sdk/package.json` `exports`, excluding `./package.json`. The probe export is also discovered automatically: the first operation-like exported function, skipping shared error classes and types. Adding a public subpath needs no budget entry.

The subpath probes check that importing one operation does not drag in most of the package, and the single-subpath cap catches large bloat or tree-shaking loss. Because domains are allowed to build on each other (for example a project reusing collection or activity operations), the probes do not reject every cross-domain import; a small legitimate or accidental import can stay under the fixed budget.

## Changing a budget

The budgets are fixed numbers with modest headroom over the measured baseline, not a percentage formula, so growth is a review decision.

When `pnpm check:package` fails, read the measured value and budget in the output. Find what grew: for a subpath, check for a new dependency or a module from another domain; for the tarball, run `pnpm --dir packages/sdk pack` and inspect what is included. Fix unintentional growth, or raise the relevant number in `scripts/size-budgets.json` and explain why in the pull request.
