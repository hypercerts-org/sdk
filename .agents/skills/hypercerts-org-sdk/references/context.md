# Context domain (`@hypercerts-org/sdk/context`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

Create functions accept `{ rkey }`, a TID for these records; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey). On your own repository, a single-record keyed create uses `putRecord` and needs both `create` and `update` OAuth permission on that collection; calls that create supporting records in one batch use `applyWrites` and need only `create`.

| Function                | Creates                                  | Returns (a field only when the input had it)                      |
| ----------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| `createAttachment`      | `org.hypercerts.context.attachment`      | `{ uri, cid, subjects?, location?, description?, tags? }`       |
| `updateAttachment`      | updates `org.hypercerts.context.attachment` | `{ uri, cid, subjects?, location?, description?, tags? }`    |
| `deleteAttachment`      | deletes `org.hypercerts.context.attachment` | `void`                                                        |
| `createMeasurement`     | `org.hypercerts.context.measurement`     | `{ uri, cid, subjects?, locations? }`                            |
| `updateMeasurement`     | updates `org.hypercerts.context.measurement` | `{ uri, cid, locations? }`                                   |
| `deleteMeasurement`     | deletes `org.hypercerts.context.measurement` | `void`                                                       |
| `createEvaluation`      | `org.hypercerts.context.evaluation`      | `{ uri, cid, subject?, measurements?, location? }`              |
| `updateEvaluation`      | updates `org.hypercerts.context.evaluation` | `{ uri, cid, measurements?, location? }`                     |
| `deleteEvaluation`      | deletes `org.hypercerts.context.evaluation` | `void`                                                       |
| `createAcknowledgement` | `org.hypercerts.context.acknowledgement` | `{ uri, cid, subject, context? }`                               |
| `updateAcknowledgement` | updates `org.hypercerts.context.acknowledgement` | `{ uri, cid }`                                          |
| `deleteAcknowledgement` | deletes `org.hypercerts.context.acknowledgement` | `void`                                                  |

None of the four create results has a top-level `created`, because the record is always new. A measurement nested in an evaluation (`evaluation.measurements[i]`) does carry `created`, because it can be reused. Each nested reference in a result is `{ uri, cid, created }`: `created: false` for an existing `{ uri }` record, with the CID it was pinned at.

All four create functions write a TID-keyed record to the signed-in account's repo (or `{ repo }`, see [org-writes.md](org-writes.md)). `createAttachment`, `createMeasurement` and `createEvaluation` also create the new locations, tags and measurements they are given, in the same write as the record. This is one `applyWrites`: all of it exists, or none. With nothing new to create, the call is a write of one record. For the location and tag fields see [location.md](location.md) and [tag.md](tag.md).

## Linking to records

| Input                                            | Meaning                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `{ uri }` in `subjects`, `subject`                | An existing record of **any** type. Read for its CID, stored as a strong reference, never modified.  |
| `{ uri }` in `location`, `locations`, `tags`, `measurements` | An existing record of that field's type (`app.certified.location`, `org.hypercerts.vocab.tag`, `org.hypercerts.context.measurement`). Another type throws `InvalidInputError`. |
| The fields of a record, in those same four       | A new record, created in the same write. Never mixed with `uri`.                                     |
| A string in `content`, an acknowledgement's `context` | A URL/URI stored as it is, never fetched, no CID.                                                |
| A `Blob`/`File` in `content`                     | Uploaded for you (any type, up to 10 MB; a `Blob` needs a `type`).                                   |
| A `TypedBlobRef` in `content` (or a nested media field) | Reused without uploading; must already exist in the target repo (same-repo only; pass the inner ref), validated against the field's limits. |

A subject is not limited to an Activity and is not changed: it does not learn about the attachment, measurement or evaluation, and nothing here links an existing record to its subject afterwards. Subject URIs must use a DID, not a handle. A bare string where `{ uri }` is required throws `InvalidInputError`.

## createAttachment

```ts
import { createAttachment } from "@hypercerts-org/sdk/context";

const attachment = await createAttachment(context, {
  title: "Field survey, June 2026",
  contentType: "evidence", // update | comment | report | audit | evidence | testimonial | methodology, others allowed
  subjects: [{ uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" }],
  content: [reportFile, "https://example.org/survey/2026-06"], // uploaded, stored as a URL
  tags: [
    { category: "evidence-kind", key: "survey", name: "Survey", status: "accepted" }, // new
    { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/land-cover.wetland" }, // existing
  ],
  location: { lpVersion: "1.0", srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84", locationType: "coordinate-decimal", location: { string: "90.17,27.47" } },
  capturedAt: "2026-06-12T09:30:00+06:00",
});
attachment.tags?.[0]; // { uri, cid, created: true }
```

- `subjects` is optional: omit it for an attachment recorded before the claim it supports.
- `description` is a string (stored as `descriptionString`), a Leaflet document (it needs `$type: "pub.leaflet.pages.linearDocument"`; in the lexicon's own form or as JSON) or `{ uri }` of an existing record of any type (read, stored as a strong reference). The SDK never creates a document record.
- A new tag's key is `<category>.<key>`; the SDK reads it first and a taken key throws `RecordAlreadyExistsError` with nothing written. Pass `{ uri }` to reuse a tag.

## createMeasurement

```ts
import { createMeasurement } from "@hypercerts-org/sdk/context";

const measurement = await createMeasurement(context, {
  metric: "Forest area restored",
  unit: "hectares",
  value: "1234.56", // a decimal string, never a number
  subjects: [{ uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" }],
  startDate: "2026-01-01T00:00:00.000Z",
  endDate: "2026-06-30T00:00:00.000Z",
  measurers: [{ did: "did:plc:abc123" }],
  locations: [{ uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }], // or new location data
});
measurement.locations?.[0]; // { uri, cid, created: false }
```

- `value` must be a decimal string: `"1234.56"`, `"-3"`, `"0.10"`. A JavaScript number, `"1,234"` and `"1e3"` throw `InvalidInputError`. The string is stored exactly as written.
- `measurers` and an evaluation's `evaluators` are accounts (`{ did }` objects, never bare strings) stored as declared data: no proof the account took part or consents, nobody is notified.
- `endDate` before `startDate` throws. `methodURI` and `evidenceURI` entries are URIs, stored and never fetched.

## createEvaluation

```ts
import { createEvaluation } from "@hypercerts-org/sdk/context";

const evaluation = await createEvaluation(context, {
  evaluators: [{ did: "did:plc:abc123" }], // required, not defaulted to the signed-in account
  summary: "The restoration meets its stated targets.",
  subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
  score: { min: "0", max: "5", value: "4.2" },
  measurements: [
    { metric: "Forest area restored", unit: "hectares", value: "1234.56" }, // new, same fields as createMeasurement
    { uri: "at://did:plc:abc123/org.hypercerts.context.measurement/3k2a4b5c6d7e8" }, // existing
  ],
});
evaluation.measurements; // [{ uri, cid, created: true }, { uri, cid, created: false }]
```

- A new measurement may bring its own new `locations`, created in the same write and reported under `evaluation.measurements[i].locations`. A new measurement's `subjects` are not filled in from the evaluation's `subject`.
- `score` values are decimal strings and are compared exactly: `value` must be from `min` to `max` inclusive, or the call throws.
- `content` and `location` work as in `createAttachment`.

## createAcknowledgement

```ts
import { createAcknowledgement } from "@hypercerts-org/sdk/context";

await createAcknowledgement(context, {
  subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.contributorInformation/3k2a4b5c6d7e8" },
  context: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" }, // pinned by CID
  acknowledged: true, // false records a rejection
  comment: "Happy to be listed.",
});
```

- Written to the signed-in account's repo, or to an organization's with `{ repo }` (see [org-writes.md](org-writes.md)); never to a repo you do not name. The SDK does not check the account's relationship to the subject.
- `context` is optional: a string is stored as a URI with no CID (lightweight); `{ uri }` is stored as a strong reference pinned to the CID read before the write. Use `{ uri }` when the version matters.
- No `location` or `tags`. Acknowledging the same subject twice creates two records.

## Fields

| Field | Used by | Type | Notes |
| - | - | - | - |
| `title` | attachment | `string` | Required, ≤ 256. |
| `subjects` | attachment, measurement | `{ uri }[]` | ≤ 100, any record type. |
| `contentType` | attachment | `string` | ≤ 64. |
| `content` | attachment, evaluation | `(Blob \| TypedBlobRef \| string)[]` | ≤ 100. Files uploaded, `TypedBlobRef` reused in the same repo, strings are URLs. |
| `shortDescription`, `description`, `langs` | attachment | `string`, `string \| LeafletDocumentInput \| { uri }`, `string[]` | `description` is text, a Leaflet document or a reference to any record. |
| `location` | attachment, evaluation | new location or `{ uri }` | |
| `tags` | attachment | new vocabulary tags or `{ uri }`, ≤ 20 | |
| `capturedAt` | attachment | ISO 8601 with timezone | Not `createdAt`; omit if unknown. |
| `metric`, `unit`, `value` | measurement | `string` | All required; `value` is a decimal string. |
| `startDate`, `endDate` | measurement | ISO 8601 | `endDate` not before `startDate`. |
| `locations` | measurement | new locations or `{ uri }`, ≤ 100 | |
| `methodType`, `methodURI`, `evidenceURI`, `measurers`, `comment` | measurement | `string`, `string`, `string[]`, `{ did }[]`, `string` | |
| `evaluators` | evaluation | `{ did }[]` | Required, ≤ 1000. |
| `summary` | evaluation | `string` | Required, ≤ 5000. |
| `subject` | evaluation, acknowledgement | `{ uri }` | Required for an acknowledgement. |
| `measurements` | evaluation | new measurements or `{ uri }` | ≤ 100. |
| `score` | evaluation | `{ min, max, value }` decimal strings | |
| `acknowledged` | acknowledgement | `boolean` | Required. |
| `context`, `comment` | acknowledgement | `string \| { uri }`, `string` | |
| `createdAt` | all | ISO 8601 | Defaults to the time of the call. Nested new records get the call's time. |

On update, `subjects` (measurement), `subject` (evaluation, acknowledgement) and an acknowledgement's `context` are fixed (see [Updating measurements, evaluations and acknowledgements](#updating-measurements-evaluations-and-acknowledgements)), and `createdAt` is never changed.

Not supported: `shortDescriptionFacets` (on `createAttachment`) and `commentFacets` (no operation takes it; `updateMeasurement` removes stored ones when `comment` changes).

## Failures

Input errors, unresolved or wrongly typed `{ uri }` records and Blob/`TypedBlobRef` values the lexicon limits reject fail before any record is written; media-limit errors fail before any read or upload, existing `{ uri }` records are read before files upload, and files are uploaded only after those reads succeed. A record the lexicon rejects is found at build time, after files may be uploaded. See [Handle failures](../SKILL.md#6-handle-failures) for the write errors. After `WriteOutcomeUnknownError` the primary record is last in `attempted`. Without `rkey`, calling again would create new records under new keys: check the URIs first. With a supplied `rkey`, a retry is safe while the primary record exists at that key: it either creates everything or fails with `RecordAlreadyExistsError`; if that record was deleted in between, a retry writes new supporting records too. Compare the primary record's stored CID with the primary entry of `attempted` (and every other entry) before treating the records as created.

Files (`content`, a new tag's `referenceDocument`, a new location's `{ blob }`) are uploaded before the write and are not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). A `TypedBlobRef` in any media field reuses a blob already in the target repository, is validated against the field's limits, and skips the upload (same-repo reuse only; a missing blob surfaces the PDS/CGS write error). In `updateAttachment`/`updateEvaluation`, `content` entries may also be `TypedBlobRef`s; `{ blobCid }` still preserves a stored entry.

## `updateAttachment`

Updates an existing `org.hypercerts.context.attachment` record in your repo (or an organization's with `{ repo: orgDid }`). Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateAttachment } from "@hypercerts-org/sdk/context";

const updated = await updateAttachment(context, {
  attachment: { uri: attachment.uri, cid: attachment.cid }, // `cid` optional: a stale one fails with InvalidSwap, also after uploads
  title: "Field survey, June 2026 (final)",
  content: [
    { blobCid: existingBlobCid }, // keeps an existing smallBlob from the stored Attachment without re-uploading
    newReportFile, // uploads a new Blob/File (up to 10 MB)
    "https://example.org/survey/2026-06", // stored as a URI
  ],
  capturedAt: null, // `null` clears optional fields; omitted fields stay as they are
});
```

- At least one field besides `attachment`. `title` can't be `null`.
- `attachment`: `{ uri, cid? }`, not the whole result of `createAttachment` (`InvalidInputError`).
- `content`: (`Blob`/`File` | `TypedBlobRef` | URL string | `{ blobCid }`)[] | null. Replaces the list, in order (at most 100): a file you leave out is dropped. A `TypedBlobRef` reuses a blob already in the target repo without uploading (pass the inner ref; same-repo only, validated against the limits); `{ blobCid }` keeps a file already stored in this Attachment without uploading it again; a CID not stored there throws `InvalidInputError` before any upload.
- `subjects`: `{ uri }[]` | null. Replaces the list (at most 100, any record type).
- `contentType`, `capturedAt` (ISO 8601 with timezone), `langs`: value | null
- `location`: new data | `{ uri }` | null
- `tags`: (new vocabulary tag | `{ uri }`)[] | null. Replaces the list (at most 20). A taken new tag key throws `RecordAlreadyExistsError` before any upload.
- `description`: text | `LeafletDocumentInput` | `{ uri }` | null. `{ uri }` names an existing record; never data for a new one.
- `shortDescription`: string | null. Changing or clearing it drops the old `shortDescriptionFacets`. Facets given without it point into the stored summary: if that changes during an upload, the update fails (`InvalidSwap`); facets for an Attachment that would have no `shortDescription` throw `InvalidInputError`. (`createAttachment` has no facets; `updateAttachment` does.)
- For every list (`content`, `subjects`, `tags`), `[]` stores an empty list; only `null` removes the field.
- `{ uri }` values (`subjects`, `description`, `location`, `tags`) are strong references: the SDK reads each record and pins its CID, so an unreadable one stops the call. URL strings in `content` are stored as given.
- Doesn't touch `createdAt` or unknown fields.
- With `attachment.cid`: fails (`InvalidSwap`) unless the Attachment is that version, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read; the Attachment itself conflicts only if it changes right before the write. A `{ blobCid }` found on the first read but gone on a later read fails (`InvalidSwap`) with or without `cid`: read the Attachment afresh and call again.
- A new location or tags are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Attachment is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the Attachment, a `{ uri }` you passed, a new tag's key, the repository's latest commit) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.

### `UpdateAttachmentInput`

| Field                    | Type                                      | Notes                                                                                                   |
| ------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `attachment`             | `{ uri, cid? }`                           | Required. `at://<did>/org.hypercerts.context.attachment/<rkey>` in the written repo. `cid`: fail unless the record still has it. |
| `title`                  | `string`                                  | Optional. At most 256 chars; cannot be `null`.                                                          |
| `subjects`               | `{ uri }[] \| null`                       | Optional. At most 100, any record type. `[]` stores an empty list; only `null` removes the field.      |
| `contentType`            | `string \| null`                          | Optional. At most 64 chars, or `null` to clear.                                                         |
| `content`                | `(Blob \| TypedBlobRef \| string \| { blobCid })[] \| null` | Optional. At most 100, in order. `Blob`/`File` is uploaded (up to 10 MB), a `TypedBlobRef` reuses a blob already in the target repo (inner ref; same-repo only, limits validated), a string is a URL, `{ blobCid }` keeps a blob already stored in the Attachment. `[]` stores an empty list; only `null` removes the field. |
| `capturedAt`             | `string \| null`                          | Optional. ISO 8601 with timezone, or `null` to clear.                                                   |
| `location`               | `LocationInput \| { uri } \| null`        | Optional. New location, or `{ uri }` of an existing one (read, CID pinned), or `null` to clear.         |
| `tags`                   | `(VocabularyTagInput \| { uri })[] \| null` | Optional. At most 20; `{ uri }` entries are read and their CID pinned. `[]` stores an empty list; only `null` removes the field. |
| `langs`                  | `string[] \| null`                        | Optional. Up to 3 BCP-47 tags, or `null` to clear.                                                      |
| `description`            | `string \| LeafletDocumentInput \| { uri } \| null` | Optional. Inline text or document, `{ uri }` strong reference, or `null` to clear.               |
| `shortDescription`       | `string \| null`                          | Optional. At most 3000 chars and 300 graphemes, or `null` to clear.                                     |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[] \| null`       | Optional. Cleared automatically if `shortDescription` changes or is cleared and you pass none. `updateAttachment` accepts it though `createAttachment` does not. |

Omitted fields keep their stored values.

## `deleteAttachment`

Deletes an `org.hypercerts.context.attachment` record (update, comment, or supporting document) from the repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteAttachment } from "@hypercerts-org/sdk/context";

await deleteAttachment(context, { attachment: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the Attachment record; subjects, locations, and replies/reactions are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `createAttachment`: `{ attachment: created }` throws `InvalidInputError` when the result has `subjects`, `location`, `description` or `tags` (it has them when the input had them). `{ uri, cid }` always works.
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`.

## Updating measurements, evaluations and acknowledgements

`updateMeasurement`, `updateEvaluation` and `updateAcknowledgement` rewrite one record of your repo (or an organization's with `{ repo: orgDid }`) and work like `updateAttachment`: the record is `{ uri, cid? }` (not the whole create result), omitted fields keep their value, `null` clears an optional field, and a required field cannot be `null`. At least one field besides the record must be passed (passing a field's stored value is allowed). `createdAt` and fields the SDK does not know are kept. `cid` and `InvalidSwap` behave as in [`updateAttachment`](#updateattachment): a stale `cid` always fails, so pass the current one or none.

- **The subject is fixed.** `subjects` (measurement), `subject` (evaluation, acknowledgement) and an acknowledgement's `context` are not inputs of these updates: passing one throws `InvalidInputError`. They say what the record is about, so something else is a new record (create it, delete the old one if it is wrong). A pinned subject is not re-pinned to a newer version of its record.
- **Nothing that points at the record is updated.** A record that holds a strong reference to the updated one (an Evaluation's `measurements`, an Acknowledgement's `subject`) keeps the CID it had; the SDK neither finds nor warns about such records. To point an Evaluation at an updated measurement, call `updateEvaluation` with `measurements` listing it as `{ uri }`. The list replaces the stored one (pass every measurement you want to keep), and every `{ uri }` is read and pinned at its current CID, also one the Evaluation already lists.
- `{ uri }` values (`locations`, `measurements`, `location`) are strong references: read, CID pinned, an unreadable one stops the call (`RecordResolutionError`). `measurers`, `evaluators`, `methodURI` and `evidenceURI` are not references: accounts and URIs are stored as given and never looked up or fetched. New location or measurement data is created in the same `applyWrites` (guarded by the repository's latest commit on your own repo), as in `updateAttachment`. Without new records the update is one `putRecord` with `swapRecord`.

### `updateMeasurement`

```ts
import { updateMeasurement } from "@hypercerts-org/sdk/context";

const updated = await updateMeasurement(context, {
  measurement: { uri: measurement.uri, cid: measurement.cid },
  value: "1300.25", // a decimal string, never a number
  endDate: "2026-09-30T00:00:00.000Z",
  evidenceURI: null, // clears it
  locations: [{ uri: existingLocationUri }, newLocationData], // replaces the list
});
updated.locations; // [{ uri, cid, created: false }, { uri, cid, created: true }]
```

- `metric`, `unit`, `value`: replace; cannot be `null`. `value` must be a decimal string.
- `startDate`, `endDate`, `methodType`, `methodURI`, `evidenceURI`, `measurers` (`{ did }[]`), `comment`: value | `null`. An `endDate` before the record's `startDate` throws `InvalidInputError` when the call sets either date; a reversed range the record already has is not checked.
- `locations`: (new location | `{ uri }`)[] | `null`, at most 100; `[]` stores an empty list, only `null` removes the field.
- Changing or clearing `comment` removes the stored `commentFacets`, so no stale byte offsets are left.

### `updateEvaluation`

```ts
import { updateEvaluation } from "@hypercerts-org/sdk/context";

const updated = await updateEvaluation(context, {
  evaluation: { uri: evaluation.uri, cid: evaluation.cid },
  summary: "The restoration exceeds its stated targets.",
  score: { min: "0", max: "5", value: "4.6" }, // replaces the stored score; `null` clears it
  content: [{ blobCid: keptReportCid }, newReportFile, "https://example.org/report"],
  measurements: [{ uri: measurement.uri }, { metric: "Trees planted", unit: "trees", value: "500" }],
});
updated.measurements; // [{ uri, cid, created: false }, { uri, cid, created: true }]
```

- `evaluators` (`{ did }[]`) and `summary`: replace; cannot be `null`.
- `content`: (`Blob`/`File` | `TypedBlobRef` | URL string | `{ blobCid }`)[] | `null`, as in `updateAttachment`: replaces the list in order, a `TypedBlobRef` reuses a blob already in the target repo without uploading (inner ref; same-repo only, limits validated), `{ blobCid }` keeps a file already stored in this Evaluation (a CID that is not stored there throws `InvalidInputError` before any upload), `[]` stores an empty list.
- `measurements`: (new measurement | `{ uri }` of a measurement)[] | `null`, at most 100. A new measurement is created by every call; it takes the same fields as in `createEvaluation`.
- `score`: `{ min, max, value }` decimal strings, `value` from `min` to `max`, | `null`. `location`: new location | `{ uri }` | `null`.

### `updateAcknowledgement`

```ts
import { updateAcknowledgement } from "@hypercerts-org/sdk/context";

await updateAcknowledgement(context, {
  acknowledgement: { uri: acknowledgement.uri, cid: acknowledgement.cid },
  acknowledged: false, // records a rejection; `null` is not allowed
  comment: "No longer part of our collection.", // `null` clears it
});
```

Returns `{ uri, cid }`. Only `acknowledged` and `comment` can change; it reads nothing but the Acknowledgement and sends one `putRecord`. To withdraw an acknowledgement completely, delete it instead.

## Deleting measurements, evaluations and acknowledgements

```ts
import { deleteAcknowledgement, deleteEvaluation, deleteMeasurement } from "@hypercerts-org/sdk/context";

await deleteMeasurement(context, { measurement: { uri, cid } }); // `cid` optional: guards with swapRecord
await deleteEvaluation(context, { evaluation: { uri, cid } });
await deleteAcknowledgement(context, { acknowledgement: { uri, cid } });
```

- Each deletes only that record and returns `void`. Nothing cascades and nothing checks who points at it: an Evaluation that lists a deleted measurement, or an Acknowledgement of a deleted Evaluation, keeps a reference that no longer resolves. Delete or update those yourself.
- Deleting an acknowledgement removes it; `acknowledged: false` (via `updateAcknowledgement`) keeps it as a rejection.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole create result: `{ acknowledgement: created }` always throws `InvalidInputError` (the result has `subject`), and the others when the result has `subjects`, `locations`, `subject`, `measurements` or `location`.
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`. In an organization (`{ repo }`), deleting a record another member created needs the `admin` role.

## Pitfalls

- `subjects: ["at://..."]` and `subject: "at://..."` throw. Wrap it: `{ uri: "at://..." }`.
- `value: 5` and `score: { value: 3 }` throw. Pass strings.
- A new measurement inside `createEvaluation` is created every call; to attach an existing measurement pass `{ uri }`. A `{ uri }` of an Activity in `measurements` throws.
- An acknowledgement's `context` string is not read or pinned. Pass `{ uri }` to pin the version.
- `updateMeasurement`/`updateEvaluation`/`updateAcknowledgement` with `subjects`, `subject` or `context` throws; there is no way to re-point a record. Create a new one.
- A `File` with no `type` cannot be uploaded: wrap it, `new Blob([file], { type: "application/pdf" })`.
