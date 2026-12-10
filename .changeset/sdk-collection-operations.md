---
"@hypercerts-org/sdk": minor
---

Add full Collection update and batch item operations, and allow arbitrary record URIs as Collection items. The update and item operations fail with `WriteRejectedError` (`InvalidSwap`) if the Collection changed since the SDK read it, so a concurrent edit is never overwritten:

- Relax `createCollection` item `{ uri }` references to accept any valid record AT-URI (`at://<did>/<collection>/<rkey>`), such as `app.certified.actor.profile`, `app.bsky.actor.profile` or `app.certified.badge.award` (reported with `type: "record"` for lexicons other than Activity, Feature or Collection).
- Add `updateCollection` to `@hypercerts-org/sdk/collection` for metadata patches (`null` clears optional fields, `undefined` preserves untouched fields including `type`, `items`, `createdAt`, `signatures` and non-plain descriptions; automatically drops stale `shortDescriptionFacets` when `shortDescription` changes or is cleared).
- Add `addCollectionItems` to `@hypercerts-org/sdk/collection` for batch item appends with URI deduplication (`deduplicate: true` by default) and 1,000-item cap enforcement.
- `addActivityToCollection` and `addActivityToProject` take `deduplicate` (default `true`), as `addCollectionItems` does. An `activity: { uri }` that is already an item is no longer added a second time: nothing is written, the Activity is not read, and the result has `skipped: true` with the Collection or Project as read. Their results gain `skipped: boolean` (`false` when the Activity was appended). A new Activity is never skipped. **Behaviour change:** these functions used to list an existing Activity twice; pass `deduplicate: false` for that.
- Add `removeCollectionItems` to `@hypercerts-org/sdk/collection` for batch item removal preserving remaining items and weights (and omitting `items` when empty).
