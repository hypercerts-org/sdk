# Collection domain (`@hypercerts-org/sdk/collection`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling, [activity.md](activity.md) for an `activity` item, [feature.md](feature.md) for a `feature` item and [tag.md](tag.md) / [location.md](location.md) for tags and locations. Every example assumes `context` from `createSDKContext`.

Six operations: `createCollection` creates a **new** Collection with its items; `updateCollection` updates metadata on an existing Collection; `addCollectionItems` appends a batch of items (new or existing, deduplicated by default); `removeCollectionItems` removes items by URI; `addActivityToCollection` adds a single Activity (new or existing) to an existing Collection; `deleteCollection` deletes an existing Collection.

For `type: "project"`, prefer `createProject` ([project.md](project.md)): `createCollection` can create a Project with Activities (and Features or child Collections) but also one with no Activity at all, while `createProject` guarantees it has at least one Activity. Use `createCollection` when a Project needs Features or child Collections. To publish work, create a project with `createProject`: an Activity on its own may not show up or work in other apps in the ecosystem, and apps expect a project that holds its activities.

## createCollection

`createCollection(context, input)` creates an `org.hypercerts.collection` (TID key) and every new record in it, in one `applyWrites` commit: the Collection, new Activities (with their rights, locations, contributors, ...), Features, child Collections, locations and tags. All of it exists afterwards, or none does.

```ts
import { createCollection } from "@hypercerts-org/sdk/collection";

const collection = await createCollection(context, {
  type: "portfolio",
  title: "Phobjikha valley restoration",
  description: "Everything we do in the valley.", // string | Leaflet document | { uri } of any record
  avatar: "https://example.org/valley.png", // URL string, or an image Blob/File to upload
  location: { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }, // reused
  tags: [{ category: "theme", key: "forest", name: "Forest", status: "accepted" }], // created
  items: [
    { activity: { title: "Reforestation", shortDescription: "Planting 5,000 trees." }, weight: "2" }, // created
    { feature: { type: "zone", title: "Valley floor zone" } }, // created
    { collection: { title: "Phase 2", items: [] } }, // created, can hold items too
    { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8", weight: "0.5" }, // reused
  ],
});
collection.items[0]; // { uri, cid, type: "activity", created: true, locations: [], contributors: [] }
collection.items[3]; // { uri, cid, type: "activity", created: false }
```

- An item is **exactly one** of `{ activity }`, `{ feature }`, `{ collection }` (the data of a new record, same input as `createActivity`, `createFeature` and `createCollection`) or `{ uri }`, plus an optional `weight`. The SDK never guesses from the fields: a bare Activity (`{ title, shortDescription }`) is a `TypeError`.
- `{ uri }` may point to a record of **any** lexicon (`at://<did>/<collection>/<rkey>` with a DID, not a handle) — for example an Activity, Feature, Collection, profile (`app.certified.actor.profile` / `app.bsky.actor.profile`) or badge award (`app.certified.badge.award`). It is read for its CID and reused unchanged; it may belong to another account if public. Another account's PDS is found with the context's `didResolver` ([SKILL.md](../SKILL.md#2-create-the-context-once)). Results report `type: "activity" | "feature" | "collection"` for those lexicons and `type: "record"` for any other lexicon. A handle or malformed URI is a `TypeError` naming the item.
- `weight` is a positive decimal string (`"2"`, `"0.50"`), stored exactly as you pass it, at most 100 characters. Weights need not add up to anything.
- Order is kept. Nothing is deduplicated or searched for: the same `{ uri }` twice gives two items, the same data twice gives two records.
- `location` and `tags` take new records or `{ uri }` like in `createFeature`. A new tag's key is `<category>.<key>`: a taken key throws `RecordAlreadyExistsError` before anything is uploaded or written, and two new tags with the same key anywhere in the call are a `TypeError` (create it first and pass its `uri`).
- `description`: a string and a Leaflet document (it needs `$type: "pub.leaflet.pages.linearDocument"`) stay inline in the Collection; `{ uri }` becomes a strong reference. The SDK never creates a document record.
- `avatar` (image up to 5 MB) and `banner` (image up to 10 MB): a URL string is stored as it is, a `Blob`/`File` is uploaded.
- The result mirrors the input: `result.items[i]`, `result.tags[i]` and `result.location` say what was created (`created: true`) or reused (`created: false`). Narrow an item on `created` and `type` to reach the nested results (`item.locations`, `item.items`, ...).
- One write holds at most 200 records, the Collection and every nested Activity, location and tag included. A bigger call throws a `TypeError` before anything is read or uploaded; it is never split. Create some records first and pass their `uri`.
- The session needs `create` on every collection the call writes to.

### Order of work and failures

Validate all input and count the records, read every `{ uri }` and every new tag's key, upload files, build the records, one write. A bad item, a wrong record type, or too many records fails with `TypeError`, and an unreadable `{ uri }` with `RecordResolutionError`, before any upload. A file the image limits reject, or a record the lexicon rejects (a title that is too long), is only found when that record is built, so files of other records may already be uploaded. Uploads are not rolled back if the write fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write).

Errors are as in [Handle failures](../SKILL.md#6-handle-failures). After `WriteOutcomeUnknownError`, `attempted` lists every new record, children before the records that point at them, the Collection **last**. The write is all-or-nothing, so check the Collection with `getRecord`; if it exists, everything does. **Do not retry blindly**: it would create every record again under new keys.

### `CollectionInput`

| Field                    | Type                                     | Notes                                                                           |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------- |
| `title`                  | `string`                                 | Required. At most 800 characters and 80 graphemes.                              |
| `type`                   | `string`                                 | `favorites`, `project`, `portfolio`, `program`; other values accepted.          |
| `shortDescription`       | `string`                                 | At most 300 graphemes. `shortDescriptionFacets` holds its rich-text facets.     |
| `description`            | `string \| LeafletDocument \| { uri }`   | Inline text or document, or a reference to a record of any type.                |
| `langs`                  | `string[]`                               | Up to three BCP-47 tags.                                                        |
| `avatar` / `banner`      | `string \| Blob`                          | URL stored as is, or an image uploaded.                                         |
| `location`               | `LocationInput \| { uri }`               | New or existing `app.certified.location`.                                       |
| `tags`                   | `(VocabularyTagInput \| { uri })[]`       | At most 20; vocabulary tags only (a work-scope tag URI throws).                 |
| `items`                  | `CollectionItemInput[]`                  | At most 1000. `{ activity \| feature \| collection \| uri, weight? }`.         |
| `createdAt`              | `string`                                 | ISO 8601; defaults to the time of the call, for every new record.               |

Not supported: `signatures`. To edit an existing Collection's metadata or items, use `updateCollection`, `addCollectionItems` or `removeCollectionItems` below.

## addActivityToCollection

`addActivityToCollection(context, { collection: { uri }, activity, weight?, deduplicate? })` appends an Activity to an **existing** `org.hypercerts.collection` record in your repo, in one `applyWrites` commit. `collection` is `{ uri }` of the Collection, never a bare string. `activity` is the data of a new Activity (the same input as `createActivity`; it and its new supporting records are created) or `{ uri }` of an existing Activity (reused unchanged). All of it exists afterwards, or none of it does.

```ts
import { addActivityToCollection } from "@hypercerts-org/sdk/collection";

const collection = { uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" }; // placeholder: one of your own

// A new Activity, with its own rights record reused.
const added = await addActivityToCollection(context, {
  collection,
  activity: {
    title: "Reforestation in the Phobjikha valley",
    shortDescription: "Planting 5,000 native trees.",
    rights: { uri: "at://did:plc:abc123/org.hypercerts.claim.rights/3k2a4b5c6d7e8" }, // reused
  },
  weight: "2", // optional positive decimal string, like a contributor's weight
});
added.activity; // { uri, cid, created: true, locations: [], contributors: [] }
added.uri; // the Collection's URI, unchanged
added.cid; // the CID of the Collection's new version
added.skipped; // false: the Activity was appended

// An existing Activity. Called again with the same `{ uri }`, it is skipped: nothing is written.
const again = await addActivityToCollection(context, {
  collection,
  activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
});
again.skipped; // true when that Activity was already an item of the Collection
```

- `collection.uri` must be `at://<did>/org.hypercerts.collection/<rkey>` with **your** DID. Another type of record, a handle, or another account's Collection throws `TypeError` before anything is sent.
- `activity` is the Activity's own data or `{ uri }`, not wrapped in another `{ activity }`, and `uri` is never mixed with Activity fields. `weight` goes next to `activity`, not inside it, and is a positive decimal string of at most 100 characters.
- `activity: { uri }` must be an Activity (a Feature or a Collection is a `TypeError`) with a DID. It is read once for its CID, which the item stores (a strong reference), and never changed. It may belong to another account if public; the PDS is found with the context's `didResolver` ([SKILL.md](../SKILL.md#2-create-the-context-once)).
- The item is appended last. Everything else in the Collection (`createdAt`, existing items, unknown fields) is kept as it was. Existing `signatures` are removed: after the append they no longer match the content, and the SDK does not sign.
- A Collection that holds 1000 items is full: `Error`, nothing written. A Collection that does not exist or is not a valid `org.hypercerts.collection` record: `RecordResolutionError` (`reason` `"not_found"` or `"invalid"`), nothing written. The repository's latest commit and the second read of the Collection come after a new Activity's uploads, so a `RecordResolutionError` from either leaves those blobs uploaded.
- Deduplication (`deduplicate`, default `true`, as in `addCollectionItems`): an `activity: { uri }` whose URI is already an item is **skipped**. The URI is compared as a string with the Collection the call reads first, so the Activity is not read, nothing is written, and the call returns `skipped: true` with the Collection as read. The check runs again on the read before the write, in case another writer listed it meanwhile: the Activity has been read by then, but nothing is written. A new Activity (its data) is never skipped: a second call creates a second Activity and a second item. Pass `deduplicate: false` to append an existing Activity that is already listed, which lists it twice. A full Collection (1000 items) still lets a listed Activity be skipped.
- To add multiple items, Features, child Collections, or records of any other lexicon, use `addCollectionItems` below. Adding to another account's Collection is not supported.
- The result is a flat strong reference to the **updated Collection** (`uri` unchanged, `cid` of its new version) plus `activity`, which is `created: true` with the nested results of `createActivity`, or `created: false` for a `{ uri }`, and `skipped`. The Collection is the main record because the call changes it; the Activity may only be reused. When `skipped` is `true`, `uri` and `cid` are the Collection as it was read, and `activity` is the item as the Collection lists it (`created: false`; its `cid` is the one the item pins, which may be older than the Activity's current version, because the Activity is not read).
- For a Collection of type `project`, `addActivityToProject` ([project.md](project.md)) also checks the type.

### Concurrent writes (`InvalidSwap`)

A concurrent change to the Collection's `items` is never overwritten with a stale list. With `activity: { uri }` the write is conditional on the Collection's own version (`putRecord` with `swapRecord`): only a change to that Collection fails it, other writes to the account do not. With a new Activity the write is one `applyWrites` conditional on the account's latest commit, so any write to the account since the read fails it. When it did change you get `WriteRejectedError` with `code === "InvalidSwap"`: see [Concurrent changes](../SKILL.md#concurrent-changes-invalidswap) for the rule and the retry example.

Any other `WriteRejectedError` (4xx) is not fixed by calling again. After `WriteOutcomeUnknownError`, `attempted` lists the new records and, last, the Collection (only the Collection for a `{ uri }`, written with one `putRecord`): read the Collection's CID and compare it with the Collection entry of `attempted`. A match means the append applied: do not retry. Any other CID is inconclusive (another writer may have changed it before or after). With the default `deduplicate`, calling again with a `{ uri }` is safe: if the append applied, it returns `skipped: true` and writes nothing. A new Activity, or `deduplicate: false`, can add a second item, so reconcile `items` by hand first.

### Uploads are outside the commit

`Blob`/`File` values are uploaded before the repository is read and are not rolled back if the write fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). A bad URI, a bad `activity`, another account's Collection, or a missing, invalid or full Collection fails before any upload, unless another writer changes it during the uploads (the Collection is read once up front, then again after the latest commit for the guarded write).

### `AddActivityToCollectionInput`

| Field           | Type                          | Notes                                                                                                         |
| --------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `collection`    | `{ uri }`                     | Required. `at://<your did>/org.hypercerts.collection/<rkey>`. Must already exist and hold under 1000 items.  |
| `activity`      | `ActivityInput \| { uri }`    | Required. A new Activity (the input of `createActivity`, see [activity.md](activity.md)) or `{ uri }` of an existing one. |
| `weight`        | `string`                      | Optional. Positive decimal string, at most 100 characters. Left out of the item when omitted.                 |
| `deduplicate`   | `boolean`                     | Optional, default `true`. Skips an `activity: { uri }` that is already an item; a new Activity is never skipped. |

## updateCollection

Updates metadata on an existing `org.hypercerts.collection` record while preserving `type`, `items`, `createdAt` and any untouched fields (existing `signatures` are removed, because they do not cover the new content):

```ts
import { updateCollection } from "@hypercerts-org/sdk/collection";

const updated = await updateCollection(context, {
  collection: { uri: created.uri, cid: created.cid }, // `cid` optional: guards against concurrent changes
  title: "Updated title",
  shortDescription: null, // `null` clears an optional field (and drops stale shortDescriptionFacets)
  description: "Long description text", // string | LeafletDocument | { uri } | null
  avatar: avatarBlob, // Blob/File (uploaded), URL string, or null
});
```

- Pass `{ uri, cid? }` — passing the full `CreateCollectionResult` throws `TypeError` because of its extra keys.
- At least one patchable field is required (`{ collection }` alone throws `TypeError`). Omitted (`undefined`) fields keep their existing values; `null` removes optional fields. `type` cannot be changed.
- Changing or clearing `shortDescription` without passing `shortDescriptionFacets` clears stale facets automatically; keeping the same `shortDescription` preserves existing facets. Facets given without `shortDescription` point into the stored summary: if it changes during the uploads, the update fails with `InvalidSwap`.
- `{ uri }` in `description`, `location` and `tags` are strong references (read to pin their CID); URL strings in `avatar`/`banner` are stored as given. Supporting-record checks and `{ uri }` reads run before `avatar`/`banner` blobs are uploaded.
- A Collection that does not exist or is not a valid `org.hypercerts.collection` record, an unreadable `{ uri }`, a new tag's key the SDK cannot check, or an unreadable latest commit throws `RecordResolutionError` (`reason` `"not_found"`, `"invalid"` or `"unavailable"`), nothing written. A taken tag key throws `RecordAlreadyExistsError` before anything is uploaded.
- `Blob`/`File` values are uploaded before the write and are not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). The Collection is read before the uploads and again before the write, and a pinned `collection.cid` is checked both times: a change during the uploads fails with `InvalidSwap` after the blobs are uploaded. A stale `cid` fails every time, so pass the current CID or none.
- Sends a single `putRecord` + `swapRecord` when no new `location`/`tags` are created, or one atomic `applyWrites` + `swapCommit` when creating them (on CGS, writes go record by record with `swapRecord` on the Collection and no `swapCommit`).

### `UpdateCollectionInput`

| Field | Type | Notes |
| --- | --- | --- |
| `collection` | `{ uri, cid? }` | Required. `at://<did>/org.hypercerts.collection/<rkey>` in the written repo. |
| `title` | `string` | Optional. At most 800 characters and 80 graphemes; cannot be `null`. |
| `shortDescription` | `string \| null` | Optional. At most 300 graphemes, or `null` to clear. |
| `shortDescriptionFacets` | `Facet[] \| null` | Optional. Cleared automatically if `shortDescription` changes or is cleared. |
| `description` | `string \| LeafletDocument \| { uri } \| null` | Optional. Inline text/document, `{ uri }` strongRef, or `null` to clear. |
| `langs` | `string[] \| null` | Optional. Up to 3 BCP-47 tags, or `null` to clear. |
| `avatar` / `banner` | `string \| Blob \| null` | Optional. URL string, uploaded image (`5 MB` / `10 MB`), or `null` to clear. |
| `location` | `LocationInput \| { uri } \| null` | Optional. New or existing `app.certified.location`, or `null` to clear. |
| `tags` | `(VocabularyTagInput \| { uri })[] \| null` | Optional. At most 20 vocabulary tags, `[]` to store empty, or `null` to clear. |

## addCollectionItems

Appends one or more items (`CollectionItemInput` — new Activity, Feature, child Collection, or `{ uri }` of any lexicon) to an existing Collection:

```ts
import { addCollectionItems } from "@hypercerts-org/sdk/collection";

const res = await addCollectionItems(context, {
  collection: { uri: list.uri, cid: list.cid },
  items: [
    { uri: "at://did:plc:alice/app.certified.actor.profile/self" },
    { uri: "at://did:plc:bob/app.certified.badge.award/3k2a4b5c6d7e8", weight: "2" },
  ],
  deduplicate: true, // default: true
});
// res: { uri, cid, added, skipped, items }
```

- All entries in `items` are validated before any network call (malformed URIs, invalid weights or unknown fields throw `TypeError` even if they would have been deduplicated).
- With `deduplicate: true` (the default), `{ uri }` items already in the Collection or repeated earlier in `items` are skipped without fetching them. If every item is skipped, no write is sent and `added` is `0`. Pass `deduplicate: false` to append duplicates.
- Enforces the 1,000-item lexicon cap after deduplication and the 200-record per-write cap before uploads.
- A Collection that does not exist or is not a valid `org.hypercerts.collection` record, an unreadable `{ uri }` item, a new tag's key the SDK cannot check, or an unreadable latest commit throws `RecordResolutionError` (`reason` `"not_found"`, `"invalid"` or `"unavailable"`), nothing written. A taken tag key throws `RecordAlreadyExistsError` before anything is uploaded.
- Files of new inline items are uploaded before the write and are not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). The Collection is read before the uploads and again before the write, and the pinned `collection.cid` and the 1,000-item cap are checked both times, so a change during the uploads fails after the blobs are uploaded. A stale `cid` fails every time, so pass the current CID or none.
- Uses `putRecord` + `swapRecord` for `{ uri }`-only batches, or `applyWrites` + `swapCommit` when creating inline new items.

### `AddCollectionItemsInput`

| Field | Type | Notes |
| --- | --- | --- |
| `collection` | `{ uri, cid? }` | Required. `at://<did>/org.hypercerts.collection/<rkey>` in the written repo. |
| `items` | `CollectionItemInput[]` | Required, non-empty. `{ activity \| feature \| collection \| uri, weight? }`. |
| `deduplicate` | `boolean` | Optional, default `true`. Skips duplicate `{ uri }` items; new inline items are never skipped. |

## removeCollectionItems

Removes one or more items by `{ uri }` from an existing Collection, preserving remaining items, their weights, and all other metadata:

```ts
import { removeCollectionItems } from "@hypercerts-org/sdk/collection";

const res = await removeCollectionItems(context, {
  collection: { uri: list.uri, cid: list.cid },
  items: [{ uri: "at://did:plc:alice/app.certified.actor.profile/self" }],
});
// res: { uri, cid, removed }
```

- Each entry in `items` must be strictly `{ uri }` (any AT-URI, including one with a handle, since it is only compared with what is stored) — passing `{ uri, cid }` (for example `item.itemIdentifier` directly) throws `TypeError`. Pass `{ uri: item.itemIdentifier.uri }`.
- URIs are matched directly against stored `itemIdentifier.uri` values without fetching or deleting the referenced records.
- Omits `items` from the stored record when the last item is removed; returns `removed: 0` without writing when none of the URIs are present.
- Uses a single `putRecord` + `swapRecord`. Safe to call again after `WriteOutcomeUnknownError`: a retry writes nothing if the items are already gone, and its error message says so. If you passed `collection.cid` and the first attempt did apply, the retry fails with `InvalidSwap`; leave `cid` out or pass the current one.
- A Collection that does not exist or is not a valid `org.hypercerts.collection` record throws `RecordResolutionError` (`reason` `"not_found"`, `"invalid"` or `"unavailable"`), nothing written.

### `RemoveCollectionItemsInput`

| Field | Type | Notes |
| --- | --- | --- |
| `collection` | `{ uri, cid? }` | Required. `at://<did>/org.hypercerts.collection/<rkey>` in the written repo. |
| `items` | `{ uri }[]` | Required, non-empty. Strictly `{ uri }` (no `cid` or extra keys). |

## deleteCollection

Deletes any Collection (`org.hypercerts.collection` — favorites, portfolio, program, or project) from the repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteCollection } from "@hypercerts-org/sdk/collection";

await deleteCollection(context, { collection: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the Collection record; items and supporting records are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `createCollection`: `{ collection: created }` throws `TypeError` because the result has more fields than `uri` and `cid`.
- Idempotent if the record is already gone (including CGS 403-on-absent verification); safe to repeat after `WriteOutcomeUnknownError`.
- Use `deleteProject` from `@hypercerts-org/sdk/project` if you want to guard against deleting non-project collections.
