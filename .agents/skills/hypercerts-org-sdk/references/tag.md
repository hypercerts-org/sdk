# Tag domain (`@hypercerts-org/sdk/tag`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

Create functions accept `{ rkey }`: `createVocabularyTag` accepts any valid record key (overriding `<category>.<key>`), and `createWorkScopeTag` requires a TID; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey). On your own repository, a create-only tag write (one record, with or without `rkey`) uses `putRecord` and needs both `create` and `update` OAuth permission on that collection; a create that includes new nested tags uses `applyWrites` and needs only `create`.

| Kind           | Collection                    | Record key              | Create                | Update                | Delete                |
| -------------- | ----------------------------- | ----------------------- | --------------------- | --------------------- | --------------------- |
| Vocabulary tag | `org.hypercerts.vocab.tag`    | `<category>.<key>` by default; `rkey` overrides | `createVocabularyTag` | `updateVocabularyTag` | `deleteVocabularyTag` |
| Work-scope tag | `org.hypercerts.workscope.tag` | TID by default; `rkey` must be a TID | `createWorkScopeTag`  | `updateWorkScopeTag`  | `deleteWorkScopeTag`  |

Features use vocabulary tags ([feature.md](feature.md)); CEL work scopes of an Activity use work-scope tags ([activity.md](activity.md#cel-work-scope)).

## Vocabulary tags

```ts
import { createVocabularyTag, RecordAlreadyExistsError } from "@hypercerts-org/sdk/tag";

try {
  const tag = await createVocabularyTag(context, {
    category: "land-cover",
    key: "mangrove",
    name: "Mangrove",
    status: "accepted", // required; the SDK does not pick a governance status
    broader: [{ category: "land-cover", key: "forest", name: "Forest", status: "accepted" }], // created too
  });
  tag.uri; // at://<did>/org.hypercerts.vocab.tag/land-cover.mangrove
} catch (error) {
  if (!(error instanceof RecordAlreadyExistsError)) throw error;
  error.uri; // the tag already there; use it as { uri } instead
}
```

- Without `rkey`, the record key is `<category>.<key>` exactly as given; a supplied `rkey` replaces the record key while the tag's `category` and `key` fields stay unchanged. No lowercasing or trimming. Both parts must be record keys **without dots** (a dot is an `InvalidInputError`).
- It only creates. A taken key throws `RecordAlreadyExistsError` and changes nothing; an identical keyed retry on the reference PDS (same content/CID) is a harmless no-op returning the existing record instead. To change a tag, use [`updateVocabularyTag`](#updatevocabularytag).
- Only this tag (no new nested tags): `putRecord` with `swapRecord: null`, race-safe, checked against the reference PDS only. An OAuth session needs **both** `create` and `update` on `org.hypercerts.vocab.tag` (for example `repo:org.hypercerts.vocab.tag?action=create&action=update`); with only `create` the PDS answers 403 and you get `WriteRejectedError`.
- With new nested tags: one `applyWrites`, after the SDK has read each new key and found none taken. Only `create` is needed.
- After `WriteOutcomeUnknownError`, calling again with the same input (and the same supplied `rkey`, if any) cannot create duplicates, because every tag it creates has a chosen key; `RecordAlreadyExistsError` only means one key is taken, and a retry racing the first write can throw `WriteOutcomeUnknownError` again. Compare each attempted URI's stored CID with `attempted` before treating the tags as created.
- Fields: `description`, `aliases` (≤ 50), `sameAs` (URIs, ≤ 20), `referenceDocument` (`Blob` up to 10 MB uploaded, `TypedBlobRef` reused in the same repo, or a URL), `broader[]` (≤ 20), `supersededBy`, `createdAt`.

## Work-scope tags

```ts
import { createWorkScopeTag } from "@hypercerts-org/sdk/tag";

const tag = await createWorkScopeTag(context, {
  key: "mangrove_restoration", // lowercase, underscore-separated; CEL names the tag by it
  name: "Mangrove restoration",
  category: "topic",
  parent: { uri: "at://did:plc:abc123/org.hypercerts.workscope.tag/3k2a4b5c6d7e8" }, // or new fields
});
```

The key is a new TID by default (or a supplied TID `rkey`), so two calls create two tags, also with the same `key`; a taken supplied `rkey` throws `RecordAlreadyExistsError`. Optional fields: `category`, `parent`, `status`, `supersededBy`, `description`, `aliases` (≤ 50), `sameAs` (URIs, ≤ 20), `referenceDocument` (`Blob` up to 10 MB uploaded, `TypedBlobRef` reused in the same repo, or a URL) and `createdAt`. There is no `broader`; use `parent` for hierarchy.

## updateVocabularyTag

Changes an existing vocabulary tag at its own record key. Omitted fields keep their value, `createdAt` and unknown stored fields included; `null` clears an optional field.

```ts
import { updateVocabularyTag } from "@hypercerts-org/sdk/tag";

const updated = await updateVocabularyTag(context, {
  tag: { uri: mangrove.uri, cid: mangrove.cid }, // `cid` optional: a stale one fails with InvalidSwap
  status: "deprecated",
  supersededBy: { uri: redMangrove.uri }, // an existing tag (read, CID pinned) or the fields of a new one
  aliases: null, // clears the aliases
});
// updated: { uri, cid, supersededBy: { uri, cid, created: false } }
```

- At least one field besides `tag`. `name` and `status` cannot be `null`; `description`, `aliases`, `sameAs`, `referenceDocument`, `broader` and `supersededBy` can.
- `category` and `key` cannot change on an existing tag: passing them throws `InvalidInputError` (its record key is fixed at update time; by default it is `<category>.<key>`, or the `rkey` supplied when it was created). To rename a term, create the tag under its new key with `createVocabularyTag` and set `supersededBy` on the old one.
- `broader` replaces the whole list (at most 20): pass the tags to keep too. `[]` stores an empty list; only `null` removes the field.
- `broader` and `supersededBy` are **strong references**: an existing `{ uri }` is read and its CID pinned (an unreadable one stops the call), and a new tag is created in the same write. A tag cannot point at itself (`InvalidInputError`). `sameAs` URIs and a `referenceDocument` URL are plain strings, stored as given and never looked up.
- `referenceDocument`: a `Blob`/`File` (up to 10 MB, uploaded before the write, not rolled back if it fails), a `TypedBlobRef` reused in the same repo without uploading (validated against the field's limits; pass the inner ref; no cross-repo fetch/copy), a URL string, or `null`.
- Records that point at the tag (features, attachments, collections, projects, other tags) are not changed and not re-pinned: they keep the CID of the version they pinned. The SDK does not check that a `deprecated` tag has a `supersededBy`.
- With `tag.cid`: fails (`InvalidSwap`) unless the tag is that version, even if it changes during a `referenceDocument` upload; the uploaded blob stays ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- A call that changes only this tag is one `putRecord` guarded by `swapRecord`. A new tag is written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the tag is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Not safe to repeat after `WriteOutcomeUnknownError` without reading the record first.

| Field               | Type                                        | Notes                                                                 |
| ------------------- | ------------------------------------------- | --------------------------------------------------------------------- |
| `tag`               | `{ uri, cid? }`                             | Required. `at://<did>/org.hypercerts.vocab.tag/<rkey>` (default `<category>.<key>`). |
| `name`              | `string`                                    | Max 200 chars. Cannot be `null`.                                      |
| `status`            | `string`                                    | `proposed`, `accepted`, `deprecated` or another value. Max 20 chars. Cannot be `null`. |
| `description`       | `string \| null`                            | Max 10000 chars and 1000 graphemes.                                   |
| `aliases`           | `string[] \| null`                          | At most 50, each at most 200 chars.                                   |
| `sameAs`            | `string[] \| null`                          | At most 20 URIs.                                                      |
| `referenceDocument` | `Blob \| TypedBlobRef \| string \| null`    | File to upload, `TypedBlobRef` reused in the same repo, or a URL.     |
| `broader`           | `(VocabularyTagInput \| { uri })[] \| null` | At most 20. Replaces the list.                                        |
| `supersededBy`      | `VocabularyTagInput \| { uri } \| null`     | The replacement of a deprecated term.                                 |

## updateWorkScopeTag

The same for a work-scope tag. Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateWorkScopeTag } from "@hypercerts-org/sdk/tag";

const updated = await updateWorkScopeTag(context, {
  tag: { uri: tag.uri, cid: tag.cid },
  name: "Mangrove restoration and care",
  status: "accepted",
  category: null, // clears the category
  parent: { uri: ecosystem.uri }, // an existing work-scope tag (read, CID pinned) or the fields of a new one
});
```

- At least one field besides `tag`. Only `name` cannot be `null`.
- `key` cannot change: CEL expressions name the tag by it, so a record with another key would no longer match the expressions written for it. Passing it throws `InvalidInputError`. To rename a scope, create the tag under its new key and set `supersededBy` on the old one.
- `parent` and `supersededBy` are **strong references**, as `broader` and `supersededBy` of a vocabulary tag are, and cannot be the tag itself. Everything else works as in `updateVocabularyTag`.
- Activities that list the tag in the `usedTags` of their work scope are not changed and not re-pinned.

| Field                                              | Type                                       | Notes                                              |
| -------------------------------------------------- | ------------------------------------------ | -------------------------------------------------- |
| `tag`                                              | `{ uri, cid? }`                            | Required. `at://<did>/org.hypercerts.workscope.tag/<tid>`. |
| `name`                                             | `string`                                   | Max 200 chars. Cannot be `null`.                   |
| `category`, `status`                               | `string \| null`                           | `category` max 50 chars, `status` max 20 chars.    |
| `description`, `aliases`, `sameAs`, `referenceDocument` | as for a vocabulary tag               |                                                    |
| `parent`, `supersededBy`                           | `WorkScopeTagInput \| { uri } \| null`     | Each a new tag's fields or an existing tag.        |

## deleteVocabularyTag and deleteWorkScopeTag

```ts
import { deleteVocabularyTag, deleteWorkScopeTag } from "@hypercerts-org/sdk/tag";

await deleteVocabularyTag(context, { tag: { uri: mangrove.uri, cid: mangrove.cid } }); // `cid` optional
await deleteWorkScopeTag(context, { tag: { uri: scope.uri, cid: scope.cid } });
```

- Both take `{ tag: { uri, cid? } }`; each accepts only its own collection, so a work-scope URI passed to `deleteVocabularyTag` throws `InvalidInputError`.
- Deletes only the tag record. Nothing is checked about who uses it: features, attachments, collections, activities and other tags that point at it are left as they are, and their strong references no longer resolve. To retire a tag but keep references working, set `status: "deprecated"` with `updateVocabularyTag` or `updateWorkScopeTag` instead.
- A deleted vocabulary tag's record key (by default `<category>.<key>`, or the supplied `rkey`) is free again.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole create result: `{ tag: created }` throws `InvalidInputError` when the result has `broader`, `parent` or `supersededBy` (it has them when the input had them).
- Idempotent if the record is already gone; safe to repeat after `WriteOutcomeUnknownError`.

## Relationships

Every field that points at a record takes either the fields of a new record or `{ uri }` of an existing one, never a mix:

| Record         | Field                       | Accepts         |
| -------------- | --------------------------- | --------------- |
| Vocabulary tag | `broader[]`, `supersededBy` | vocabulary tags |
| Work-scope tag | `parent`, `supersededBy`    | work-scope tags |

The result is `{ uri, cid }` of the new tag, with no `created` (the tag is always new), plus the results for the tags it points at. New records nest to any depth, and the result mirrors the input (`result.broader[0].broader[0]`); each nested entry is `{ uri, cid, created }`, with `created: false` for an existing `{ uri }`. An existing `{ uri }` must be of the right collection (a work-scope tag is not a vocabulary tag) and use a DID, or the call throws an `InvalidInputError` naming the field. Order is kept and nothing is deduplicated. More than 200 new records in one call is an `InvalidInputError` (the reference PDS's `applyWrites` limit); the SDK does not split it.

## Pitfalls

- A dot in a vocabulary tag's `category` or `key` throws. Without `rkey`, the key is `<category>.<key>`; a supplied `rkey` overrides it while the fields stay unchanged.
- Passing a work-scope tag URI to `broader` (or a vocabulary tag URI to `parent`) throws.
- `createVocabularyTag` on an existing key is `RecordAlreadyExistsError`, not an update: use `updateVocabularyTag`.
- `updateVocabularyTag` and `updateWorkScopeTag` do not accept `category` or `key` (`key` for a work-scope tag): create a new tag and set `supersededBy`.
- Passing the whole result of `createVocabularyTag` or `createWorkScopeTag` as `{ tag }` to a delete function throws when it has `broader`, `parent` or `supersededBy`: pass `{ uri, cid }`.
