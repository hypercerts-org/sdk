# Tag domain (`@hypercerts-org/sdk/tag`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

| Function              | Creates                                            |
| --------------------- | -------------------------------------------------- |
| `createVocabularyTag` | `org.hypercerts.vocab.tag`, key `<category>.<key>` |
| `createWorkScopeTag`  | `org.hypercerts.workscope.tag`, TID key            |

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

- The record key is `<category>.<key>` exactly as given. No lowercasing or trimming. Both parts must be record keys **without dots** (a dot is a `TypeError`).
- It only creates. A taken key throws `RecordAlreadyExistsError` and changes nothing; there is no update.
- Only this tag (no new nested tags): `putRecord` with `swapRecord: null`, race-safe, checked against the reference PDS only. An OAuth session needs **both** `create` and `update` on `org.hypercerts.vocab.tag` (for example `repo:org.hypercerts.vocab.tag?action=create&action=update`); with only `create` the PDS answers 403 and you get `WriteRejectedError`.
- With new nested tags: one `applyWrites`, after the SDK has read each new key and found none taken. Only `create` is needed.
- After `WriteOutcomeUnknownError` calling again cannot create duplicates, but `RecordAlreadyExistsError` only means one key is taken, and a retry racing the first write can throw `WriteOutcomeUnknownError` again. Check each attempted URI before treating the tags as created.
- Fields: `description`, `aliases` (≤ 50), `sameAs` (URIs, ≤ 20), `referenceDocument` (`Blob` up to 10 MB, uploaded, or a URL), `broader[]` (≤ 20), `supersededBy`, `createdAt`.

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

TID key, so two calls create two tags, also with the same `key`. Optional fields: `category`, `parent`, `status`, `supersededBy`, `description`, `aliases` (≤ 50), `sameAs` (URIs, ≤ 20), `referenceDocument` (`Blob` up to 10 MB, uploaded, or a URL) and `createdAt`. There is no `broader`; use `parent` for hierarchy.

## Relationships

Every field that points at a record takes either the fields of a new record or `{ uri }` of an existing one, never a mix:

| Record         | Field                       | Accepts         |
| -------------- | --------------------------- | --------------- |
| Vocabulary tag | `broader[]`, `supersededBy` | vocabulary tags |
| Work-scope tag | `parent`, `supersededBy`    | work-scope tags |

The result is `{ uri, cid }` of the new tag, with no `created` (the tag is always new), plus the results for the tags it points at. New records nest to any depth, and the result mirrors the input (`result.broader[0].broader[0]`); each nested entry is `{ uri, cid, created }`, with `created: false` for an existing `{ uri }`. An existing `{ uri }` must be of the right collection (a work-scope tag is not a vocabulary tag) and use a DID, or the call throws a `TypeError` naming the field. Order is kept and nothing is deduplicated. More than 200 new records in one call is a `TypeError` (the reference PDS's `applyWrites` limit); the SDK does not split it.

## Pitfalls

- A dot in a vocabulary tag's `category` or `key` throws; the key is `<category>.<key>`.
- Passing a work-scope tag URI to `broader` (or a vocabulary tag URI to `parent`) throws.
- Do not expect an update: `createVocabularyTag` on an existing key is `RecordAlreadyExistsError`.
