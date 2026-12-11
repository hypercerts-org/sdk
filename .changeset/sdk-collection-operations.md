---
"@hypercerts-org/sdk": minor
---

Add full Collection update and batch item operations, and allow arbitrary record URIs as Collection items:

- Relax `createCollection` item `{ uri }` references to accept any valid record AT-URI (`at://<did>/<collection>/<rkey>`), such as `app.certified.actor.profile`, `app.bsky.actor.profile` or `app.certified.badge.award` (reported with `type: "record"` for lexicons other than Activity, Feature or Collection).
- Add `updateCollection` to `@hypercerts-org/sdk/collection` for metadata patches and, with `items`, replacing the whole item list (`null` clears optional fields, `undefined` preserves untouched fields including `type`, `items`, `createdAt`, other `signatures` and non-plain descriptions; automatically drops stale `shortDescriptionFacets` when `shortDescription` changes or is cleared). Fails if the record changed since it was read.
- Add `addCollectionItems` to `@hypercerts-org/sdk/collection` for batch item appends with URI deduplication (`deduplicate: true` by default) and 1,000-item cap enforcement. Fails if the record changed since it was read.
- `addActivityToCollection` and `addActivityToProject` take `deduplicate` (default `true`), as `addCollectionItems` does. An `activity: { uri }` that is already an item is no longer added a second time: nothing is written and the result has `skipped: 1` (and `added: 0`) with the Collection or Project as read. The Activity is not read when the first read of the Collection or Project already lists it. Their results gain `added` and `skipped` as `1 | 0` counts, as `addCollectionItems` has. A new Activity is never skipped. **Behaviour change:** these functions used to list an existing Activity twice; pass `deduplicate: false` for that.
- Add `removeCollectionItems` to `@hypercerts-org/sdk/collection` for batch item removal preserving remaining items and weights (and storing `items: []` when the last item is removed). Fails if the record changed since it was read.
- `updateCollection`, `addCollectionItems` and `removeCollectionItems` write against the version they read last, so pass `collection.cid` to also fail if the Collection changed since you read it. When there is nothing to add or remove, they write nothing.
