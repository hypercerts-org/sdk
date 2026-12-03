---
"@hypercerts-org/sdk": minor
---

Add full Collection update and batch item operations, and allow arbitrary record URIs as Collection items:

- Relax `createCollection` item `{ uri }` references to accept any valid record AT-URI (`at://<did>/<collection>/<rkey>`), such as `app.certified.actor.profile`, `app.bsky.actor.profile` or `app.certified.badge.award` (reported with `type: "record"` for lexicons other than Activity, Feature or Collection).
- Add `updateCollection` to `@hypercerts-org/sdk/collection` for CAS-guarded metadata patches (`null` clears optional fields, `undefined` preserves untouched fields including `type`, `items`, `createdAt`, `signatures` and non-plain descriptions; automatically drops stale `shortDescriptionFacets` when `shortDescription` changes or is cleared).
- Add `addCollectionItems` to `@hypercerts-org/sdk/collection` for CAS-guarded batch item appends with URI deduplication (`deduplicate: true` by default) and 1,000-item cap enforcement.
- Add `removeCollectionItems` to `@hypercerts-org/sdk/collection` for CAS-guarded batch item removal preserving remaining items and weights (and omitting `items` when empty).
