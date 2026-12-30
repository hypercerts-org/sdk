# Project domain (`@hypercerts-org/sdk/project`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling, [activity.md](activity.md) for an `activity` entry, [tag.md](tag.md) / [location.md](location.md) for tags and locations and [collection.md](collection.md) for Collections in general (a Project is a Collection of type `project`). Every example assumes `context` from `createSDKContext`.

`createProject` accepts `{ rkey }`, which must be a TID; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey).

Create a project with `createProject`. An Activity on its own may not show up or work in other apps in the ecosystem; apps expect a project (a collection with type `project` that holds its activities). That is why `createProject` exists.

Four operations: `createProject` creates a **new** Project with its Activities; `updateProject` updates an existing Project's metadata and/or `activities` (verifying `type: "project"`); `addActivityToProject` appends an Activity (new or existing) to a Project that **already exists**; `deleteProject` deletes an existing Project (verifying `type: "project"`). For Features, child Collections or another `type`, use `@hypercerts-org/sdk/collection`.

## createProject

`createProject(context, input)` creates an `org.hypercerts.collection` with `type: "project"` (TID key) and every new record in it, in one `applyWrites` commit: the Project, its new Activities (with their rights, locations, contributors, ...), and its location and tags. All of it exists afterwards, or none does.

A Project with no `activities` gets **one default Activity** made from the Project ([what it copies](#the-default-activity)):

```ts
import { createProject } from "@hypercerts-org/sdk/project";

const project = await createProject(context, {
  title: "Phobjikha valley restoration",
  shortDescription: "Restoring the valley's forests and wetlands.", // required without `activities`
  description: "A long text. The default Activity copies it too.",
  banner: "https://example.org/valley.jpg", // becomes the Activity's `image`
});
project.activities[0]; // { uri, cid, created: true, locations: [], contributors: [] }
```

With `activities`, you choose them, and no default Activity is created. `activities: []` is an `InvalidInputError`: omit `activities` for the default Activity. Each entry is `{ activity, weight? }`, where `activity` is the data of a new Activity or `{ uri }` of an existing one:

```ts
const project = await createProject(context, {
  title: "Phobjikha valley restoration",
  location: { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }, // reused
  tags: [{ category: "theme", key: "forest", name: "Forest", status: "accepted" }], // created
  activities: [
    { activity: { title: "Reforestation", shortDescription: "Planting 5,000 trees." }, weight: "2" }, // created
    { activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" }, weight: "0.5" }, // reused
  ],
});
project.activities[0]; // { uri, cid, created: true, locations: [], contributors: [] }
project.activities[1]; // { uri, cid, created: false }
```

- An entry is `{ activity, weight? }`. `activity` is the data of a new Activity (the same input as `createActivity`) or `{ uri }` of an existing one; `uri` is never mixed with Activity fields. The weight sits **beside** `activity`, in the entry. A bare Activity as an entry (`{ title, shortDescription }`), a bare `{ uri }` entry and `{ feature }` are an `InvalidInputError`.
- `type`, `items` and any unknown field are not accepted (`InvalidInputError`). A Project is always `type: "project"`, and its items are its `activities`.
- `activity: { uri }` must be an **Activity** with a DID (`at://<did>/org.hypercerts.claim.activity/<rkey>`); a handle is an `InvalidInputError`. A Feature or a Collection URI is an `InvalidInputError` naming the entry, unlike in `createCollection`. It is read for its CID (a strong reference) and reused unchanged; it may belong to another account if public. Another account's PDS is found with the context's `didResolver` ([SKILL.md](../SKILL.md#2-create-the-context-once)).
- `weight` is a positive decimal string (`"2"`, `"0.50"`), stored exactly as you pass it, at most 100 characters. Weights need not add up to anything.
- Order is kept. Nothing is deduplicated or searched for: the same `{ uri }` twice gives two items, the same data twice gives two records.
- `location`, `tags`, `description`, `avatar`, `banner`, `langs`, `shortDescriptionFacets` and `createdAt` work as in `createCollection` ([collection.md](collection.md)). A new tag's key is `<category>.<key>`: a taken key throws `RecordAlreadyExistsError` before anything is uploaded or written.
- The result mirrors the input: `result.activities[i]`, `result.tags[i]`, `result.location` and, for a `description: { uri }`, `result.description` say what was created (`created: true`) or reused (`created: false`). `activities[i].created` is `true` when this call created the Activity, the default one included, and `false` for an existing one passed by `uri`. Narrow an Activity on `created` to reach its nested results (`locations`, `contributors`, ...).
- One write holds at most 200 records, the Project and every nested Activity, location and tag included. A bigger call throws an `InvalidInputError` before anything is read or uploaded; it is never split. Create some records first and pass their `uri`.
- The session needs `create` on every collection the call writes to. On your own repository, when `rkey` is supplied and the Project is the only new record, the write is one `putRecord`, so the OAuth session also needs `update` on `org.hypercerts.collection`.

### The default Activity

When `activities` is omitted, the Activity copies these fields of the Project, and **only** these:

- `title`, `shortDescription` and `shortDescriptionFacets`, as they are.
- `description`, as it is: text, a Leaflet document, or `{ uri }` (the record is read once, and the Project and the Activity store the same strong reference).
- `langs`, as they are.
- `banner`, as the Activity's `image`: a URL is stored as a URL. A file of at most 5 MB is uploaded once and stored as both the Project's banner and the Activity's image, as the same blob. A `TypedBlobRef` of at most 5 MB is reused (no upload) in both. A larger banner (file or ref) is left out of the Activity, with no error: the Project's banner holds up to 10 MB, the Activity's image 5 MB, and the Project keeps its banner.

It does not copy `location`, `tags`, `avatar` or `createdAt` (the Activity's `createdAt` is the time of the call), and it sets no rights, contributors or dates.

An Activity allows less than a Project, and the SDK never shortens a value to fit:

- No `shortDescription` throws an `InvalidInputError` naming `input.shortDescription`.
- A `title` over the Activity's limit (256 bytes, where a Project's holds 800 bytes in at most 80 graphemes: emoji and many scripts use 3 or 4 bytes per character) throws an `InvalidInputError` that says the default Activity cannot hold it. Shorten it, or pass `activities` with an Activity of your own to keep a long title.
- A value over the Project's own limit (a `shortDescription` allows 3000 bytes and 300 graphemes, in the Project and the Activity alike) throws the Project's own `InvalidInputError`, whatever `activities` holds. Passing `activities` does not help: shorten it.
- A banner file or `TypedBlobRef` the Project's banner cannot be (not a JPEG, PNG or WebP, or over 10 MB) throws an `InvalidInputError` naming `input.banner`, before anything is uploaded or written. A `TypedBlobRef` must point at a blob already in the target repo (same-repo reuse only); a missing blob surfaces the PDS/CGS write error, and the SDK never falls back to uploading.

### Order of work and failures

Validate all input and media limits and count the records, read every `{ uri }` and every new tag's key, upload files, build the records, one write. A bad entry, a wrong record type, a value the default Activity cannot hold, too many records, or a Blob/`TypedBlobRef` the image limits reject fails with `InvalidInputError` before any read or upload; an unreadable `{ uri }`, or a new tag's key that cannot be checked, fails with `RecordResolutionError`. A record the lexicon rejects is only found when that record is built, so files may already be uploaded. Uploads are not rolled back if the write fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). Messages name the field as you passed it, for example `input.activities[1].activity.title`.

Errors are as in [Handle failures](../SKILL.md#6-handle-failures). After `WriteOutcomeUnknownError`, `attempted` lists every new record, children before the records that point at them, the Project **last**. The write is all-or-nothing, so read the Project with `getRecord` and compare its CID with the Project entry of `attempted`, plus every other entry in `attempted`, before treating the records as created; mere existence at the key is inconclusive when another call may have used the same `rkey`. Without `rkey`, **do not retry blindly**: it would create every record, the default Activity included, again under new keys. With a supplied `rkey`, a retry is safe while the Project exists at that key: it either creates everything or fails with `RecordAlreadyExistsError`; if that record was deleted in between, a retry writes new supporting records too.

### `ProjectInput`

| Field                    | Type                                   | Notes                                                                                                                           |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `title`                  | `string`                               | Required. At most 800 bytes and 80 graphemes. Copied into the default Activity, which holds at most 256 bytes.                  |
| `shortDescription`       | `string`                               | At most 3000 bytes and 300 graphemes. **Required** when `activities` is omitted: copied into the default Activity.     |
| `activities`             | `ProjectActivityInput[]`               | At most 1000, at least one. `{ activity: ActivityInput \| { uri }, weight? }`. Omitted: one default Activity. A non-empty array: no default Activity. `[]` throws `InvalidInputError`.   |
| `description`            | `string \| LeafletDocumentInput \| { uri }` | Inline text or document, or a strong reference to a record of any type. Copied into the default Activity as it is.              |
| `langs`                  | `string[]`                             | Up to three BCP-47 tags. Copied into the default Activity.                                                                      |
| `avatar`                 | `string \| Blob \| TypedBlobRef`       | URL stored as is, an image uploaded (up to 5 MB), or a `TypedBlobRef` reused in the same repo. Not copied into the default Activity. |
| `banner`                 | `string \| Blob \| TypedBlobRef`       | URL stored as is, an image uploaded (up to 10 MB), or a `TypedBlobRef` reused in the same repo. Copied into the default Activity as its `image` (only up to 5 MB). |
| `location`               | `LocationInput \| { uri }`             | New or existing `app.certified.location`. Not copied into the default Activity.                                                 |
| `tags`                   | `(VocabularyTagInput \| { uri })[]`    | At most 20; vocabulary tags only. Not copied into the default Activity.                                                         |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[]`            | Rich-text facets of `shortDescription`, passed as given. Copied into the default Activity.                                      |
| `createdAt`              | `string`                               | ISO 8601; defaults to the time of the call, for every new record.                                                               |

Not supported: `type` and `items` (a Project is always `type: "project"`; its items are its `activities`), Features and child Collections in a Project (use `createCollection`), adding Activities to a Project that exists (use `addActivityToProject`), changing an existing Project (use `updateProject`).

## `updateProject`

Updates metadata and/or `activities` on an existing Project (`org.hypercerts.collection` with `type: "project"`) in your repo (or an organization's with `{ repo: orgDid }`). Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateProject } from "@hypercerts-org/sdk/project";

const updated = await updateProject(context, {
  project: { uri: project.uri, cid: project.cid }, // `cid` optional: a stale one fails with InvalidSwap, also after uploads
  title: "Phobjikha valley restoration — 2026",
  shortDescription: null, // clears summary and stale shortDescriptionFacets
  activities: [
    { activity: { uri: existingActivityUri } }, // omits weight -> keeps the weight it has in the Project
    { activity: { uri: otherActivityUri }, weight: null }, // null removes the weight it has
    { activity: { title: "Wetland monitoring", shortDescription: "Water sampling" }, weight: "2" },
  ],
});
```

- At least one field besides `project`. `title` can't be `null`. `type` and `items` throw `InvalidInputError`, as does a stored Collection whose `type` is not `"project"` (use `updateCollection`). To replace every item of the Project, Activities included, pass `items` to `updateCollection` instead of `activities` (it replaces the whole list, in your order).
- `project`: `{ uri, cid? }`, not the whole result of `createProject` (`InvalidInputError`).
- `activities`: `{ activity: new data | { uri }, weight?: string | null }[]`. Replaces the Activity items, not `null`; `[]` stores `items: []` when no other items remain; at most 1000 items in all. Features and nested Collections stay: see [Where Activities go](#where-activities-go).
  - An Activity the Project already lists keeps what the Project stores for it: its weight when `weight` is omitted (`null` removes it, a string sets it), the CID its item pins, and any other fields of the item. It is not read again, so a listed Activity that was deleted since can be kept. That CID can be older than the Activity's current one, and one call cannot refresh it: to pin the current CID, remove the Activity in one call and add it again in another. Any other `{ uri }` is read and pinned at its current CID; a new Activity has no weight unless you set one.
  - An Activity listed twice stores two items and matches by occurrence: the 1st entry for a URI takes the weight, CID and fields of the 1st stored item for it (no weight if that item has none), the 2nd the 2nd's, extra entries are new. An entry with its own `weight` still counts.
  - URIs match as exact strings: a stored handle-form URI (`at://alice.example.com/...`) does not match its DID form, so nothing carries over from it. Leaving it out removes it; to keep it, pass the DID form, with `weight` if it had one.
- `shortDescription`: string | null. Changing or clearing it drops the old `shortDescriptionFacets`. Facets given without it point into the stored summary: if that changes during an upload, the update fails (`InvalidSwap`).
- `description`: text | `LeafletDocumentInput` | `{ uri }` | null. `{ uri }` names an existing record; never data for a new one.
- `location`: new data | `{ uri }` | null
- `tags`: (new vocabulary tag | `{ uri }`)[] | null. Replaces the list (at most 20); `[]` stores an empty list. A taken new tag key throws `RecordAlreadyExistsError` before any upload.
- `avatar`, `banner`: `Blob`/`File` | `TypedBlobRef` reused in the same repo (import it with `import type { TypedBlobRef } from "@atproto/lex";`; pass the inner ref, e.g. `banner: (storedActivity.image as { image: TypedBlobRef }).image`) | URL string | null. A valid ref skips `uploadBlob`, is wrapped as `smallImage`/`largeImage`; invalid MIME/size throws `InvalidInputError` naming the field/limit before any write.
- `{ uri }` values (`activities`, `description`, `location`, `tags`) are strong references: the SDK reads each record and pins its CID, so an unreadable one stops the call. The exception is an Activity the Project already lists (above). URL strings in `avatar` and `banner` are stored as given.
- Doesn't touch `type`, `createdAt`, unknown fields, or non-Activity items (beyond the order below).
- With `project.cid`: fails (`InvalidSwap`) unless the Project is that version, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read, weights included; the Project itself conflicts only if it changes right before the write. An `activities` entry that kept the CID the Project stored for it also fails (`InvalidSwap`) if another writer re-pinned or removed that Activity, or listed one the call read as not listed, while the call ran, and so does a Project that stopped being a Project: read it afresh and call again.
- New records (a new Activity, location or tag) are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Project is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the Project, a `{ uri }` you passed, a new tag's key, the repository's latest commit) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.

### `UpdateProjectInput`

| Field                    | Type                                   | Notes                                                                                                         |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `project`                | `{ uri, cid? }`                        | Required. `at://<did>/org.hypercerts.collection/<rkey>` of a Collection with `type: "project"` in the written repo. |
| `title`                  | `string`                               | Optional. At most 800 bytes and 80 graphemes; cannot be `null`.                                               |
| `shortDescription`       | `string \| null`                       | Optional. At most 3000 bytes and 300 graphemes, or `null` to clear.                                           |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[] \| null`    | Optional. Cleared automatically if `shortDescription` changes or is cleared and you pass none.                |
| `description`            | `string \| LeafletDocumentInput \| { uri } \| null` | Optional. Inline text or document, `{ uri }` strong reference, or `null` to clear.                  |
| `langs`                  | `string[] \| null`                     | Optional. Up to 3 BCP-47 tags, or `null` to clear.                                                            |
| `avatar` / `banner`      | `string \| Blob \| TypedBlobRef \| null` | Optional. URL stored as is, uploaded image (5 MB / 10 MB), `TypedBlobRef` reused in the same repo, or `null` to clear. |
| `location`               | `LocationInput \| { uri } \| null`     | Optional. New or existing `app.certified.location`, or `null` to clear.                                       |
| `tags`                   | `(VocabularyTagInput \| { uri })[] \| null` | Optional. At most 20; `[]` stores an empty list; only `null` removes the field.                         |
| `activities`             | `UpdateProjectActivityInput[]`         | Optional. Replaces the Project's Activity items; non-Activity items stay. At most 1000 in all. `{ activity, weight?: string \| null }`: a listed Activity keeps its stored weight (omitted `weight`), CID and fields; `null` removes the weight, a new Activity has none. `[]` removes the Activities and stores `items: []` if no other items remain. Not `null`. |

Not accepted: `type` and `items` (`InvalidInputError`). Omitted fields keep their stored values.

### Where Activities go

`updateProject` cannot move an Activity relative to a Feature or a nested Collection. The operations place items differently:

| Operation | Activities | Other items |
| - | - | - |
| `createProject` | In `activities` order. | None: a Project has only Activities when created. |
| `addActivityToProject` | Appended last. | Untouched. |
| `updateProject` `activities` | Take the first stored Activity's place, in your order; after all other items when there is none. | Those before the first Activity stay before; the rest, also those between Activities, follow. |
| `updateCollection` `items` | As given: the whole list is yours. | Replaced with it, so list a Feature or Collection to keep it. |
| `addCollectionItems` | Appended in order. | Untouched. |
| `removeCollectionItems` | Every matching item is removed. | Untouched. |

To put a Feature between Activities, or to move an Activity after one, replace the whole list with `updateCollection` `items`.

## addActivityToProject

`addActivityToProject(context, { project: { uri, cid? }, activity, weight?, deduplicate? })` appends an Activity to an **existing** Project in your repo (one `applyWrites` commit for a new Activity, one `putRecord` for `{ uri }`). It is [`addActivityToCollection`](collection.md#addactivitytocollection) for a Collection of type `project`: the input names it `project`, and the result has the same shape.

```ts
import { addActivityToProject } from "@hypercerts-org/sdk/project";

const project = { uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" }; // placeholder: one of your own

const added = await addActivityToProject(context, {
  project,
  activity: { title: "Wetland survey", shortDescription: "Mapping the wetlands." }, // created
  weight: "1",
});
added.activity; // { uri, cid, created: true, locations: [], contributors: [] }
added.uri; // the Project's URI, unchanged
added.cid; // the CID of the Project's new version
added.added; // 1: the Activity was appended
added.skipped; // 0

const again = await addActivityToProject(context, {
  project,
  activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" }, // reused
});
again.skipped; // 1 when that Activity was already an item of the Project (then `added` is 0): nothing was written
```

- `activity` is the data of a new Activity or `{ uri }` of an existing one, never both; `weight` goes beside it, not inside. Validation, the item's position and weight, the 1000-item limit, `deduplicate` (default `true`: an `activity: { uri }` that the first read of the Project already lists is skipped without reading it, nothing is written, and the result has `skipped: 1`; if another writer lists it only after that read, it is read, but nothing is written and the result is the same), `InvalidSwap` and uploads are all as in [addActivityToCollection](collection.md#addactivitytocollection).
- The Collection must have `type: "project"`. Any other type, or none, is an `InvalidInputError` that names `addActivityToCollection`; the check runs before anything else, so also before a listed Activity is skipped, and again on the second read, where a Collection that stopped being a Project in between fails with `InvalidSwap` (it is a conflict, not a mistake in your input). A Collection of another type: use `addActivityToCollection`.
- `project` is `{ uri, cid? }`, never a bare string, and must be your own Project, with a DID. Another account's Project is an `InvalidInputError`. With `project.cid` the call fails (`InvalidSwap`) unless the Project still has that version.
- After `WriteOutcomeUnknownError`, `attempted` lists the new records and, last, the Project (only the Project for a `{ uri }`). Compare the Project's stored CID with the Project entry of `attempted`: a match means the append applied, so do not retry; any other CID is inconclusive. With the default `deduplicate`, calling again with a `{ uri }` is safe: if the append applied, it returns `skipped: 1` and writes nothing (with `project.cid`, `InvalidSwap`: leave `cid` out). A new Activity, or `deduplicate: false`, can add a second item, so reconcile `items` by hand first.

### `AddActivityToProjectInput`

| Field        | Type                      | Notes                                                                                                  |
| ------------ | ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `project`    | `{ uri, cid? }`           | Required. `at://<your did>/org.hypercerts.collection/<rkey>` of a Collection with `type: "project"`. `cid`: the version it must still have. |
| `activity`   | `ActivityInput \| { uri }` | Required. The data of a new Activity or `{ uri }` of an existing one. See [activity.md](activity.md).   |
| `weight`     | `string`                  | Optional. Positive decimal string, at most 100 characters.                                             |
| `deduplicate` | `boolean`                | Optional, default `true`. Skips an `activity: { uri }` that is already an item; a new Activity is never skipped. |

## `deleteProject`

Deletes a Project (`org.hypercerts.collection` with `type: "project"`) from the repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteProject } from "@hypercerts-org/sdk/project";

await deleteProject(context, { project: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Reads the Collection first and verifies `type === "project"`; refuses favorites or other collection types with `InvalidInputError` (use `deleteCollection` from `@hypercerts-org/sdk/collection` for those).
- Deletes only the Project record; Activities and supporting records are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `createProject`: `{ project: created }` throws `InvalidInputError` because the result has more fields than `uri` and `cid`.
- Idempotent if the record is already gone; safe to repeat after `WriteOutcomeUnknownError`.
