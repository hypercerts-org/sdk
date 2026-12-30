# Feature domain (`@hypercerts-org/sdk/feature`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

`createFeature` accepts `{ rkey }`, any valid AT Protocol record key; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey).

`createFeature` creates an `org.hypercerts.entity.feature` (an `any` key, normally a fresh TID) together with its new vocabulary tags and locations; `updateFeature` changes one and `deleteFeature` removes one. For the tag fields see [tag.md](tag.md); for location fields see [location.md](location.md).

## createFeature

```ts
import { createFeature } from "@hypercerts-org/sdk/feature";

const feature = await createFeature(context, {
  type: "zone",
  title: "Phobjikha restoration zone",
  description: "The valley floor.", // string | Leaflet document | { uri } of any record
  tags: [
    { category: "zone-role", key: "site", name: "Site", status: "accepted" }, // new
    { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/land-cover.wetland" }, // existing
  ],
  locations: [
    { lpVersion: "1.0", srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84", locationType: "coordinate-decimal", location: { string: "90.17,27.47" } },
  ],
});
feature.tags[0]; // { uri, cid, created: true }
feature.locations[0]; // { uri, cid, created: true }
```

- `description`: a string is stored as `descriptionString`; a Leaflet document (it needs `$type: "pub.leaflet.pages.linearDocument"`; in the lexicon's own form or as JSON) inline, validated by the lexicon; `{ uri }` becomes a strong reference to that record (any type, CID read first). The SDK never creates a document record.
- `locations` are alternative representations of one subject, **most preferred first**; order is kept, empty is allowed.
- Before uploading or writing, the SDK reads each new vocabulary tag's key. A taken key throws `RecordAlreadyExistsError` naming the URI and nothing is written. Two new tags with the same key in one call are an `InvalidInputError`; create the shared tag first and pass its `uri`.
- One `applyWrites` creates everything. The session needs `create` on the Feature, vocabulary tag and location collections. On your own repository, a call with `rkey` that creates only the Feature (no new tags or locations) uses `putRecord`, so the session also needs `update` on `org.hypercerts.entity.feature`.

## updateFeature

Changes an existing Feature. Omitted fields keep their value, `createdAt` and unknown stored fields included; `null` clears an optional field.

```ts
import { updateFeature } from "@hypercerts-org/sdk/feature";

const updated = await updateFeature(context, {
  feature: { uri: feature.uri, cid: feature.cid }, // `cid` optional: a stale one fails with InvalidSwap
  title: "Phobjikha restoration zone (north)",
  tags: [{ uri: wetland.uri }, { category: "zone-role", key: "buffer", name: "Buffer", status: "accepted" }], // replaces the stored list
  type: null, // clears the type
});
// updated: { uri, cid, tags: [{ uri, cid, created: false }, { uri, cid, created: true }] }
```

- At least one field besides `feature`. `title` cannot be `null`; every other field can.
- The fields are those of `createFeature`, and `description` takes the same three forms. `tags` and `locations` **replace the whole list**, in the order given: to add one, pass the ones to keep too (`tags: [...kept, added]`). `[]` stores an empty list; only `null` removes the field.
- `tags`, `locations` and a `{ uri }` description are **strong references**: an existing record is read and its CID pinned (an unreadable one stops the call), and a new tag or location is created in the same write. `sameAs` URIs are plain strings, stored as given and never looked up.
- The result has `description`, `locations` and `tags` only when the call set them, in input order (unlike `createFeature`, where `tags` and `locations` are always arrays).
- A tag or location the Feature no longer lists is left in place: update never deletes anything.
- Records that point at the Feature (collections, measurements, evaluations) are not changed and not re-pinned: they keep the CID of the version they pinned.
- With `feature.cid`: fails (`InvalidSwap`) unless the Feature is that version, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- A call that changes only the Feature is one `putRecord` guarded by `swapRecord`. A new tag or location is written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Feature is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Not safe to repeat after `WriteOutcomeUnknownError` without reading the record first.

| Field         | Type                                              | Notes                                                    |
| ------------- | ------------------------------------------------- | -------------------------------------------------------- |
| `feature`     | `{ uri, cid? }`                                   | Required. `at://<did>/org.hypercerts.entity.feature/<tid>`. |
| `title`       | `string`                                          | Max 800 chars and 80 graphemes. Cannot be `null`.        |
| `type`        | `string \| null`                                  | `zone`, `stratum` or another value. Max 64 chars.        |
| `description` | `string \| LeafletDocumentInput \| { uri } \| null`   | As in `createFeature`.                                   |
| `langs`       | `string[] \| null`                                | Up to 3 BCP-47 tags.                                     |
| `locations`   | `(LocationInput \| { uri })[] \| null`            | At most 1000, most preferred first. Replaces the list.   |
| `tags`        | `(VocabularyTagInput \| { uri })[] \| null`       | At most 20. Replaces the list.                           |
| `sameAs`      | `string[] \| null`                                | At most 20 URIs.                                         |

## deleteFeature

```ts
import { deleteFeature } from "@hypercerts-org/sdk/feature";

await deleteFeature(context, { feature: { uri: feature.uri, cid: feature.cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the Feature record. Its tags and locations are untouched, and so are collections that list it and records about it: their strong references no longer resolve.
- Pass `{ uri: feature.uri, cid: feature.cid }`, not the whole result of `createFeature`: `{ feature: created }` throws `InvalidInputError` because the result has `tags` and `locations`.
- Idempotent if the record is already gone; safe to repeat after `WriteOutcomeUnknownError`.

## Relationships

Every field that points at a record takes either the fields of a new record or `{ uri }` of an existing one, never a mix:

| Field         | Accepts                                                  |
| ------------- | -------------------------------------------------------- |
| `tags[]`      | vocabulary tags (`org.hypercerts.vocab.tag`)             |
| `locations[]` | locations (`app.certified.location`)                     |
| `description` | `{ uri }` of any record (never created by the SDK)      |

New records nest to any depth, and the result mirrors the input (`feature.tags[0].broader[0]`). An existing `{ uri }` must be of the right collection (a work-scope tag is not a vocabulary tag) and use a DID, or the call throws an `InvalidInputError` naming the field. Order is kept and nothing is deduplicated. More than 200 new records in one call is an `InvalidInputError` (the reference PDS's `applyWrites` limit); the SDK does not split it.

## Pitfalls

- Passing a work-scope tag URI to `tags` throws; it holds vocabulary tags.
- A Leaflet document passed as `description` must carry its `$type`.
- Without `rkey`, `createFeature` is not safe to repeat after `WriteOutcomeUnknownError`: check the attempted URIs first. With a supplied `rkey`, a retry is safe while the Feature exists at that key: it either creates everything or fails with `RecordAlreadyExistsError`; if that record was deleted in between, a retry writes new supporting records too. Compare the stored CID with the Feature entry of `attempted` (and every other entry of `attempted`) before treating the records as created.
- `updateFeature`'s `tags` and `locations` replace the stored lists: passing only the new entry drops the others.
