# Collection domain (`@hypercerts-org/sdk/collection`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling, [activity.md](activity.md) for an `activity` item, [feature.md](feature.md) for a `feature` item and [tag.md](tag.md) / [location.md](location.md) for tags and locations. Every example assumes `context` from `createSDKContext`.

`createCollection` accepts `{ rkey }`, which must be a TID; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey).

Use `createCollection`, `updateCollection` and `deleteCollection` for the whole record. Use `addCollectionItems`, `removeCollectionItems` and `addActivityToCollection` for individual changes. For endorsement lists, `addEndorsementsToCollection` and `removeAndRevokeEndorsements` can also issue or revoke the awards in the same commit.

For `type: "project"`, prefer `createProject` ([project.md](project.md)): `createCollection` can create a Project with Activities (and Features or child Collections) but also one with no Activity at all, while `createProject` guarantees it has at least one Activity at creation (`updateProject`, `updateCollection` and `removeCollectionItems` can empty it later). Use `createCollection` when a Project needs Features or child Collections. To publish work, create a project with `createProject`: an Activity on its own may not show up or work in other apps in the ecosystem, and apps expect a project that holds its activities.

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
- `avatar` (image up to 5 MB) and `banner` (image up to 10 MB): a URL string is stored as it is, a `Blob`/`File` is uploaded, and a `TypedBlobRef` reuses a blob already in the target repo without uploading (pass the inner ref; validated against the image limits; same-repo reuse only).
- The result mirrors the input: `result.items[i]`, `result.tags[i]`, `result.location` and, for a `description: { uri }`, `result.description` say what was created (`created: true`) or reused (`created: false`). Narrow an item on `created` and `type` to reach the nested results (`item.locations`, `item.items`, ...).
- One write holds at most 200 records, the Collection and every nested Activity, location and tag included. A bigger call throws a `TypeError` before anything is read or uploaded; it is never split. Create some records first and pass their `uri`.
- The session needs `create` on every collection the call writes to. On your own repository, when `rkey` is supplied and the Collection is the only new record, the write is one `putRecord`, so the OAuth session also needs `update` on `org.hypercerts.collection`.

### Order of work and failures

Validate all input and media limits and count the records, read every `{ uri }` and every new tag's key, upload files, build the records, one write. A bad item, a wrong record type, too many records, or a Blob/`TypedBlobRef` the image limits reject fails with `TypeError` before any read or upload; an unreadable `{ uri }` fails with `RecordResolutionError` before any upload. A record the lexicon rejects (a title that is too long) is only found when that record is built, so files may already be uploaded. Uploads are not rolled back if the write fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write).

Errors are as in [Handle failures](../SKILL.md#6-handle-failures). After `WriteOutcomeUnknownError`, `attempted` lists every new record, children before the records that point at them, the Collection **last**. The write is all-or-nothing, so read the Collection with `getRecord` and compare its CID with the Collection entry of `attempted`, plus every other entry in `attempted`, before treating the records as created; mere existence at the key is inconclusive when another call may have used the same `rkey`. Without `rkey`, **do not retry blindly**: it would create every record again under new keys. With a supplied `rkey`, a retry is safe while the Collection exists at that key: it either creates everything or fails with `RecordAlreadyExistsError`; if that record was deleted in between, a retry writes new supporting records too.

### `CollectionInput`

| Field                    | Type                                     | Notes                                                                           |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------- |
| `title`                  | `string`                                 | Required. At most 800 characters and 80 graphemes.                              |
| `type`                   | `string`                                 | `favorites`, `project`, `portfolio`, `program`; other values accepted.          |
| `shortDescription`       | `string`                                 | At most 300 graphemes. `shortDescriptionFacets` holds its rich-text facets.     |
| `description`            | `string \| LeafletDocument \| { uri }`   | Inline text or document, or a reference to a record of any type.                |
| `langs`                  | `string[]`                               | Up to three BCP-47 tags.                                                        |
| `avatar` / `banner`      | `string \| Blob \| TypedBlobRef`          | URL stored as is, an image uploaded, or a `TypedBlobRef` reused in the same repo (pass inner ref). |
| `location`               | `LocationInput \| { uri }`               | New or existing `app.certified.location`.                                       |
| `tags`                   | `(VocabularyTagInput \| { uri })[]`       | At most 20; vocabulary tags only (a work-scope tag URI throws).                 |
| `items`                  | `CollectionItemInput[]`                  | At most 1000. `{ activity \| feature \| collection \| uri, weight? }`.         |
| `createdAt`              | `string`                                 | ISO 8601; defaults to the time of the call, for every new record.               |

To edit an existing Collection's metadata or items, use `updateCollection`, `addCollectionItems` or `removeCollectionItems` below.

## addActivityToCollection

`addActivityToCollection(context, { collection: { uri, cid? }, activity, weight?, deduplicate? })` appends an Activity to an **existing** `org.hypercerts.collection` record in your repo, in one `applyWrites` commit. `collection` is `{ uri, cid? }` of the Collection, never a bare string. `activity` is the data of a new Activity (the same input as `createActivity`; it and its new supporting records are created) or `{ uri }` of an existing Activity (reused unchanged). All of it exists afterwards, or none of it does.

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
added.added; // 1: the Activity was appended
added.skipped; // 0

// An existing Activity. Called again with the same `{ uri }`, it is skipped: nothing is written.
const again = await addActivityToCollection(context, {
  collection,
  activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
});
again.skipped; // 1 when that Activity was already an item of the Collection (then `added` is 0)
```

- `collection.uri` must be `at://<did>/org.hypercerts.collection/<rkey>` with **your** DID. Another type of record, a handle, or another account's Collection throws `TypeError` before anything is sent. With `collection.cid` the call fails (`InvalidSwap`) unless the Collection still has that version, on both reads; a stale `cid` always fails, so pass the current one or none.
- `activity` is the Activity's own data or `{ uri }`, not wrapped in another `{ activity }`, and `uri` is never mixed with Activity fields. `weight` goes next to `activity`, not inside it, and is a positive decimal string of at most 100 characters.
- `activity: { uri }` must be an Activity (a Feature or a Collection is a `TypeError`) with a DID. It is read once for its CID, which the item stores (a strong reference), and never changed. It may belong to another account if public; the PDS is found with the context's `didResolver` ([SKILL.md](../SKILL.md#2-create-the-context-once)).
- The item is appended last. Everything else in the Collection (`createdAt`, existing items, unknown fields) is kept as it was.
- A Collection that holds 1000 items is full: `Error` that says to remove items or use another Collection, nothing written. A Collection that does not exist or is not a valid `org.hypercerts.collection` record: `RecordResolutionError` (`reason` `"not_found"` or `"invalid"`), nothing written. The repository's latest commit and the second read of the Collection come after a new Activity's uploads, so a `RecordResolutionError` from either leaves those blobs uploaded.
- Deduplication (`deduplicate`, default `true`, as in `addCollectionItems`): an `activity: { uri }` whose URI is already an item is **skipped**. The URI is compared as a string with the Collection the call reads first, so the Activity is not read, nothing is written, and the call returns `skipped: 1` (and `added: 0`) with the Collection as read. The check runs again on the read before the write, in case another writer listed it meanwhile: the Activity has been read by then, but nothing is written. A new Activity (its data) is never skipped: a second call creates a second Activity and a second item. Pass `deduplicate: false` to append an existing Activity that is already listed, which lists it twice. A full Collection (1000 items) still lets a listed Activity be skipped.
- To add multiple items, Features, child Collections, or records of any other lexicon, use `addCollectionItems` below. Adding to another account's Collection is not supported.
- The result is a flat strong reference to the **updated Collection** (`uri` unchanged, `cid` of its new version) plus `activity`, which is `created: true` with the nested results of `createActivity`, or `created: false` for a `{ uri }`, and the counts `added` and `skipped` (`1` or `0`, as in `addCollectionItems`). The Collection is the main record because the call changes it; the Activity may only be reused. When `skipped` is `1`, `uri` and `cid` are the Collection as it was read, and `activity` is the item as the Collection lists it (`created: false`; its `cid` is the one the item pins, which may be older than the Activity's current version, because the Activity is not read).
- For a Collection of type `project`, `addActivityToProject` ([project.md](project.md)) also checks the type.

### Concurrent writes (`InvalidSwap`)

A concurrent change to the Collection's `items` is never overwritten with a stale list. With `activity: { uri }` the write is conditional on the Collection's own version (`putRecord` with `swapRecord`): only a change to that Collection fails it, other writes to the account do not. With a new Activity the write is one `applyWrites` conditional on the account's latest commit, so any write to the account since the read fails it. When it did change you get `WriteRejectedError` with `code === "InvalidSwap"`: see [Concurrent changes](../SKILL.md#concurrent-changes-invalidswap) for the rule and the retry example. Through CGS the `{ uri }` case is guarded the same way; a new Activity's write has no guard unless you pass `swapCommit` ([org-writes.md](org-writes.md)).

Any other `WriteRejectedError` (4xx) is not fixed by calling again. After `WriteOutcomeUnknownError`, `attempted` lists the new records and, last, the Collection (only the Collection for a `{ uri }`, written with one `putRecord`): read the Collection's CID and compare it with the Collection entry of `attempted`. A match means the append applied: do not retry. Any other CID is inconclusive (another writer may have changed it before or after). With the default `deduplicate`, calling again with a `{ uri }` is safe: if the append applied, it returns `skipped: 1` and writes nothing (with `collection.cid` it fails with `InvalidSwap` instead: leave `cid` out). A new Activity, or `deduplicate: false`, can add a second item, so reconcile `items` by hand first.

### Uploads are outside the commit

`Blob`/`File` values are uploaded before the repository is read and are not rolled back if the write fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). A bad URI, a bad `activity`, another account's Collection, or a missing, invalid or full Collection fails before any upload, unless another writer changes it during the uploads (the Collection is read once up front, then again after the latest commit for the guarded write).

### `AddActivityToCollectionInput`

| Field           | Type                          | Notes                                                                                                         |
| --------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `collection`    | `{ uri, cid? }`               | Required. `at://<your did>/org.hypercerts.collection/<rkey>`. Must already exist and hold under 1000 items. `cid`: the version it must still have. |
| `activity`      | `ActivityInput \| { uri }`    | Required. A new Activity (the input of `createActivity`, see [activity.md](activity.md)) or `{ uri }` of an existing one. |
| `weight`        | `string`                      | Optional. Positive decimal string, at most 100 characters. Left out of the item when omitted.                 |
| `deduplicate`   | `boolean`                     | Optional, default `true`. Skips an `activity: { uri }` that is already an item; a new Activity is never skipped. |

## updateCollection

Updates an existing `org.hypercerts.collection` record (any `type`): its metadata and, with `items`, its whole list of items. Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateCollection } from "@hypercerts-org/sdk/collection";

const updated = await updateCollection(context, {
  collection: { uri: created.uri, cid: created.cid }, // `cid` optional: guards against concurrent changes
  title: "Updated title",
  shortDescription: null, // `null` clears an optional field (and drops stale shortDescriptionFacets)
  description: "Long description text", // string | LeafletDocument | { uri } | null
  avatar: avatarBlob, // Blob/File (uploaded), URL string, or null
});

// Replace the items: the list you pass becomes the stored list, in that order.
const replaced = await updateCollection(context, {
  collection: { uri: created.uri, cid: updated.cid }, // each update changes the Collection: pass the CID the last call returned
  items: [
    { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" }, // omits weight -> keeps the weight it has in the Collection
    { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8", weight: "3" }, // sets a weight
    { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7f1", weight: null }, // removes the weight it has
    { activity: { title: "New project", shortDescription: "Created in the same write." } }, // new, no weight
  ], // any other item is removed
});
```

- At least one field besides `collection`. `title` can't be `null`. `type` can't be changed.
- `collection`: `{ uri, cid? }`, not the whole result of `createCollection` (`TypeError`).
- `shortDescription`: string | null. Changing or clearing it drops the old `shortDescriptionFacets`; keeping the same text keeps them. Facets given without it point into the stored summary: if that changes during an upload, the update fails (`InvalidSwap`).
- `description`: text | `LeafletDocument` | `{ uri }` | null. `{ uri }` names an existing record; never data for a new one.
- `location`: new data | `{ uri }` | null
- `tags`: (new vocabulary tag | `{ uri }`)[] | null. Replaces the list (at most 20); `[]` stores an empty list. A taken new tag key throws `RecordAlreadyExistsError` before any upload.
- `items`: `{ activity | feature | collection | uri, weight?: string | null }[] | null`, the entries of `createCollection` (at most 1000). Replaces the whole list, in the given order: reorder, reweight, add and remove in one call. An item you leave out is removed. Omitted keeps the items, `null` removes the field, `[]` stores an empty list (`items: []`). Nothing is deduplicated: the same `{ uri }` twice gives two items. A Collection cannot list itself. `addCollectionItems`, `removeCollectionItems` and `addActivityToCollection` add or remove items without sending the list. On a Project this replaces all its items, Activities included; `updateProject` `activities` replaces only the Activities.
  - A `{ uri }` the Collection already lists keeps what the Collection stores for it: its weight when `weight` is omitted (`null` removes it, a string sets it), the CID its item pins, and any other fields of the item (a field the SDK does not know, such as a `note`, survives a reorder). It is not read again, so a listed record that was deleted since can be kept. A new Activity, Feature or Collection, and a `{ uri }` the Collection does not list, have an identifier and the weight you give, nothing else.
  - A record listed twice stores two items and matches by occurrence: the 1st entry for a URI takes the weight, CID and fields of the 1st stored item with that URI (no weight if that item has none), the 2nd entry the 2nd's. Entries beyond the stored count are new: read to pin their CID, no weight. An entry with its own `weight` still counts.
  - URIs match as exact strings: a stored handle-form URI (`at://alice.example.com/...`) does not match its DID form, so nothing carries over from it. `removeCollectionItems` can remove it by that URI, and leaving it out of `items` removes it; to keep it, pass the DID form, with `weight` if it had one.
- `avatar`, `banner`: `Blob`/`File` | `TypedBlobRef` reused in the same repo (inner ref) | URL string | null
- `{ uri }` values (`description`, `location`, `tags`, `items`) are strong references: the SDK reads each record and pins its CID, so an unreadable one stops the call. The exception is an item `{ uri }` the Collection already lists (above). URL strings in `avatar` and `banner` are stored as given.
- With `items` set, the result also has `items`: one entry per input item, in order, as in `createCollection` (`created`, `type`). It is absent when the call did not set `items`. The CID of an item that was already listed is the one the Collection stores for it, which can be older than the record's current CID. One call cannot refresh it: to pin the current CID, remove the item in one call and add it again in another.
- Doesn't touch `type`, `createdAt` or unknown fields.
- With `collection.cid`: fails (`InvalidSwap`) unless the Collection is that version, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read, `items` weights included; the Collection itself conflicts only if it changes right before the write. An `items` entry that kept the CID the Collection stored for it also fails (`InvalidSwap`) if another writer re-pinned or removed that item, or listed a record the call read as not listed, while the call ran; read the Collection afresh and call again.
- New records (a new location, tag or inline item) are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Collection is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the Collection, a `{ uri }` you passed, a new tag's key, the repository's latest commit) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.

### `UpdateCollectionInput`

| Field | Type | Notes |
| --- | --- | --- |
| `collection` | `{ uri, cid? }` | Required. `at://<did>/org.hypercerts.collection/<rkey>` in the written repo. |
| `title` | `string` | Optional. At most 800 characters and 80 graphemes; cannot be `null`. |
| `shortDescription` | `string \| null` | Optional. At most 300 graphemes, or `null` to clear. |
| `shortDescriptionFacets` | `Facet[] \| null` | Optional. Cleared automatically if `shortDescription` changes or is cleared. |
| `description` | `string \| LeafletDocument \| { uri } \| null` | Optional. Inline text/document, `{ uri }` strongRef, or `null` to clear. |
| `langs` | `string[] \| null` | Optional. Up to 3 BCP-47 tags, or `null` to clear. |
| `avatar` / `banner` | `string \| Blob \| TypedBlobRef \| null` | Optional. URL string, uploaded image (`5 MB` / `10 MB`), `TypedBlobRef` reused in the same repo, or `null` to clear. |
| `location` | `LocationInput \| { uri } \| null` | Optional. New or existing `app.certified.location`, or `null` to clear. |
| `tags` | `(VocabularyTagInput \| { uri })[] \| null` | Optional. At most 20 vocabulary tags, `[]` to store empty, or `null` to clear. |
| `items` | `UpdateCollectionItemInput[] \| null` | Optional. Replaces the whole list (at most 1000): `{ activity \| feature \| collection \| uri, weight?: string \| null }`. An omitted `weight` on `{ uri }` keeps the stored one, `null` removes it. `[]` stores an empty list, `null` removes the field. |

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

- `collection`: `{ uri, cid? }`. `items`: `CollectionItemInput[]`, at least one: `{ activity | feature | collection | uri, weight? }`. All entries are validated before any request, so a bad URI or weight throws `TypeError` even for an entry that would be skipped.
- `deduplicate` (default `true`): a `{ uri }` item already in the Collection, or listed earlier in `items`, is skipped without being read. Nothing is written when every item is skipped (`added: 0`). New inline items are never skipped; `deduplicate: false` appends duplicates.
- Each `{ uri }` item that is appended is a strong reference: the SDK reads the record and pins its CID, so an unreadable one stops the call.
- At most 1000 items after deduplication and 200 new records per call, checked before any upload.
- Doesn't touch the Collection's other fields.
- With `collection.cid`: fails (`InvalidSwap`) unless the Collection is that version, even if it changes during an upload of a new item's files; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read; the Collection itself conflicts only if it changes right before the write.
- New inline items and their supporting records are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Collection is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the Collection, a `{ uri }` item, a new tag's key, the repository's latest commit) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`. A taken new tag key throws `RecordAlreadyExistsError` before any upload.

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

- `items`: `{ uri }[]`, at least one, strictly `{ uri }`: `{ uri, cid }` (for example `item.itemIdentifier`) throws `TypeError`; pass `{ uri: item.itemIdentifier.uri }`. Any AT-URI works, handle form included (`updateCollection` and `addCollectionItems` take DIDs only, so this is how to remove an item another app stored with a handle). URIs are compared with the stored `itemIdentifier.uri` strings; the referenced records are not read or deleted.
- Removes every matching entry. Returns `removed: 0` without writing when none match. Removing the last item stores `items: []`.
- Doesn't touch the Collection's other fields or the records the items point at.
- With `collection.cid`: fails (`InvalidSwap`) unless the Collection is that version. A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read; the Collection itself conflicts only if it changes right before the write.
- Read failures (the Collection) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.
- Safe to repeat after `WriteOutcomeUnknownError`: a repeat finds the items gone and writes nothing. If you passed `collection.cid` and the first attempt did apply, the repeat fails (`InvalidSwap`): leave `cid` out or pass the current one.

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
- Idempotent if the record is already gone; safe to repeat after `WriteOutcomeUnknownError`.
- Use `deleteProject` from `@hypercerts-org/sdk/project` if you want to guard against deleting non-project collections.

## Endorsement lists

Use these operations on an existing Collection of type `list:endorsements`. Each call guards the repository commit on both a personal PDS and CGS (`{ repo: orgDid }`). It can fail on any intervening write. On `InvalidSwap`, refresh the list before confirming another edit. On `WriteOutcomeUnknownError`, check the list and each award in `attempted` before deciding what remains to do.

| Field | What to supply |
| --- | --- |
| `collection` | Exactly `{ uri, cid }` for the list version the user saw. |
| `items` for adding | Each entry has either `subject` or `award`, plus an optional positive decimal string `weight`. Each subject may appear once per call. |
| `subject` | `{ did }` stores the DID as given. `{ uri }` reads the record and pins its CID. Both issue a new award. |
| `award` | `{ uri, cid? }` reuses an existing award, reading its current CID and checking any supplied CID and the issuer's pinned Endorsement definition. Already listed URIs fail. |
| `definitionUri` | Optional cached URI for new awards. The SDK checks it or discovers the issuer's definition as in [endorse](badge.md#endorse). |
| `awards` for revocation | One to 199 distinct `{ uri, cid }` pairs. Each must still be listed, current, eligible and owned by the writing repository. |

### addEndorsementsToCollection

Supply a known award explicitly to reuse it. The SDK does not search for an earlier award for a subject. The 200-write limit includes the list, each new award and any new definition. Reused awards count toward the 1,000-item list limit only.

```ts
import { addEndorsementsToCollection } from "@hypercerts-org/sdk/collection";

const updated = await addEndorsementsToCollection(context, {
  collection: { uri: list.uri, cid: list.cid },
  items: [
    { award: { uri: existing.uri }, weight: "2" },
    { subject: { did: recipientDid } },
  ],
});
// updated.added is 2. updated.awards holds { uri, cid, created } in input order.
```

### removeAndRevokeEndorsements

For ordinary removal, `removeCollectionItems` leaves the award public. Only use revocation when the user explicitly wants to delete the award itself. This removes every matching occurrence from the target list and leaves other lists untouched. References in those other lists may stop resolving.

```ts
import { removeCollectionItems, removeAndRevokeEndorsements } from "@hypercerts-org/sdk/collection";

const collection = { uri: list.uri, cid: list.cid };
if (revokeConfirmed) {
  const result = await removeAndRevokeEndorsements(context, {
    collection,
    awards: [{ uri: award.uri, cid: award.cid }],
  });
  // result.removed counts entries. result.revoked lists the deleted versions.
} else {
  await removeCollectionItems(context, { collection, items: [{ uri: award.uri }] });
}
```
