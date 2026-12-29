# Activity domain (`@hypercerts-org/sdk/activity`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

Create functions accept `{ rkey }` to choose the top-level record's key; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey). Activities use `any`; most other records use `tid`. On your own repository, a single-record keyed create uses `putRecord` and needs both `create` and `update` OAuth permission on that collection; calls that create supporting records in one batch use `applyWrites` and need only `create`.

To publish work, prefer `createProject` ([project.md](project.md)). An Activity on its own may not show up or work in other apps in the ecosystem; apps expect a project (a collection with type `project` that holds its activities). Use `createActivity` when you need the Activity record by itself.

## createActivity

`createActivity(context, input)` writes the Activity and every **new** supporting record in one `applyWrites` request. Either all of them are created or none are.

Each supporting field takes one of three shapes. The shape decides what happens, so the SDK never has to guess:

| Shape                                         | Meaning                                                      | Allowed in                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| record fields `{ ... }`                       | create a new record                                          | `rights`, `locations[]`, `contributors[].identity`, `contributors[].details`, `workScope.usedTags[]` |
| `{ uri: "at://did:.../<collection>/<rkey>" }` | reuse an existing record (read for its CID, never rewritten) | the same fields                                                                                      |
| `{ inline: "..." }`                           | store only the string in the Activity, no record             | `contributors[].identity` (DID or name), `contributors[].details` (role)                             |

### Minimal

```ts
import { createActivity } from "@hypercerts-org/sdk/activity";
import { context } from "./sdk";

const { uri, cid } = await createActivity(context, {
  title: "Community garden 2024",
  shortDescription: "Built and ran a 40-bed community garden in Thimphu.",
});
```

### Everything new in one call

```ts
import { createActivity } from "@hypercerts-org/sdk/activity";

// `cover` is a File from <input type="file">, or a Blob in Node.
const result = await createActivity(context, {
  title: "Reforestation in the Phobjikha valley",
  shortDescription: "Planting 5,000 native trees.",
  description: "## Goals\nRestore crane habitat along the valley floor.",
  langs: ["en"],
  image: cover, // uploaded by the SDK; a URL string is stored as-is instead
  workScope: "reforestation, native species", // or a CEL scope, see "CEL work scope" below
  startDate: "2024-03-01T00:00:00Z",
  endDate: "2024-11-30T00:00:00Z",
  rights: {
    rightsName: "CC BY 4.0",
    rightsType: "CC-BY",
    rightsDescription: "Free to share and adapt with attribution.",
  },
  locations: [
    {
      lpVersion: "1.0",
      srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
      locationType: "coordinate-decimal",
      location: { string: "90.17,27.47" },
      name: "Phobjikha valley",
    },
  ],
  contributors: [
    {
      identity: { identifier: "did:plc:alice123", displayName: "Alice" },
      details: { role: "Field lead", contributionDescription: "Ran the planting days." },
      weight: "2",
    },
    { identity: { displayName: "Village volunteers" }, weight: "1" },
  ],
});

result.uri; // the Activity
result.description; // { uri, cid, created: false }, only for a `description: { uri }`
result.rights; // { uri, cid, created: true }
result.locations[0]; // { uri, cid, created: true }
result.contributors[0].identity; // { uri, cid, created: true }
```

### Reuse records across Activities

Nothing is looked up or deduplicated. Calling `createActivity` twice with the same rights _data_ creates two rights records. To share one record, create it once and pass its URI:

```ts
import {
  createActivity,
  createContributorInformation,
  createRights,
} from "@hypercerts-org/sdk/activity";

const license = await createRights(context, {
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Free to share and adapt with attribution.",
  attachment: "https://creativecommons.org/licenses/by/4.0/legalcode",
});
const alice = await createContributorInformation(context, {
  identifier: "did:plc:alice123",
  displayName: "Alice",
});

for (const season of ["Spring", "Autumn"]) {
  await createActivity(context, {
    title: `Planting season: ${season}`,
    shortDescription: `Tree planting, ${season.toLowerCase()} 2024.`,
    rights: { uri: license.uri },
    contributors: [{ identity: { uri: alice.uri }, details: { inline: "Field lead" } }],
  });
}
```

Store those URIs (in your DB, for example) so later calls can reuse them.

### Inline contributors (no extra records)

```ts
await createActivity(context, {
  title: "Beach clean-up",
  shortDescription: "Removed 300 kg of plastic.",
  contributors: [
    { identity: { inline: "did:plc:bob456" }, details: { inline: "Organiser" }, weight: "1" },
    { identity: { inline: "Jane Doe" } },
  ],
});
```

### Reading the result

`locations[i]` and `contributors[i]` match the input entry at the same index, whatever its shape. Inline entries come back as `{ inline }`. To get only the records this call created:

```ts
const createdLocations = result.locations.filter((ref) => ref.created);
```

## Supporting records on their own

`createRights`, `createContribution` and `createContributorInformation` take `(context, input)` and return `{ uri, cid }`. A location is created on its own with `createLocation`; see [location.md](location.md). To edit or delete one of the three later, see [Updating and deleting supporting records](#updating-and-deleting-supporting-records).

```ts
import { createContribution } from "@hypercerts-org/sdk/activity";

const details = await createContribution(context, {
  role: "Field coordinator",
  contributionDescription: "Organised the planting days.",
  startDate: "2024-03-01T00:00:00Z",
  endDate: "2024-06-30T00:00:00Z",
});
```

## CEL work scope

`workScope` takes a string, or a CEL scope:

```ts
import { createActivity } from "@hypercerts-org/sdk/activity";

const result = await createActivity(context, {
  title: "Mangrove restoration in Kenya",
  shortDescription: "Replanting 20 hectares.",
  workScope: {
    expression: "scope.hasAll(['mangrove_restoration', 'environmental_education'])",
    usedTags: [
      { key: "mangrove_restoration", name: "Mangrove restoration" }, // created in the same write
      { uri: "at://did:plc:abc123/org.hypercerts.workscope.tag/3k2a4b5c6d7e8" }, // existing
    ],
    // version defaults to "v1", createdAt to the time of the call
  },
});
result.workScope?.usedTags[0]; // { uri, cid, created: true }
```

Each `usedTags` entry is a new work-scope tag or `{ uri }` of an existing one; see [tag.md](tag.md#work-scope-tags) for its fields. The expression is stored exactly as written; the SDK does not parse or evaluate it and does not check that `usedTags` matches the tags it names.

## Activity pitfalls

- A `{ uri }` must use a DID authority, not a handle, and point at the right collection (`org.hypercerts.claim.rights` for `rights`, `app.certified.location` for locations, `org.hypercerts.claim.contributorInformation` for `identity`, `org.hypercerts.claim.contribution` for `details`). Do not mix `uri` with other fields.
- `weight` is a positive decimal **string** (`"0.5"`), not a number. At most 100 characters. Weights don't have to add up to anything.
- A location's `location: { uri }` is a link to external data (e.g. a GeoJSON file). That is different from a whole location given as `{ uri }`, which reuses an existing location record.
- Dates are ISO 8601 date-times (`"2024-03-01T00:00:00Z"`), not bare dates. `endDate` must not be before `startDate`.
- A `description` is a string, a Leaflet document (it needs its `$type`, `"pub.leaflet.pages.linearDocument"`) or `{ uri }` of an existing record of any type. A `{ uri }` is read once and stored as a strong reference; the SDK never creates the document record, and a handle instead of a DID throws a `TypeError`.

## Field reference

Dates are ISO 8601 date-times. `createdAt` is optional on every record and defaults to the time of the call. If the installed `.d.ts` disagrees, trust the `.d.ts`.

### `ActivityInput` (`org.hypercerts.claim.activity`)

| Field                    | Type                                   | Notes                                                                                         |
| ------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------- |
| `title`                  | `string`                               | Required. Max 256 chars.                                                                      |
| `shortDescription`       | `string`                               | Required. Max 300 chars.                                                                      |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[]`            | Rich-text facets of `shortDescription`, passed as given.                                      |
| `description`            | `string \| LeafletDocument \| { uri }` | Plain text or Markdown, a Leaflet document, or an existing record as a strong reference.      |
| `langs`                  | `string[]`                             | BCP-47 tags of the text's languages, up to 3. Usually one; more only for mixed-language text. |
| `image`                  | `Blob \| TypedBlobRef \| string`       | JPEG/PNG/WebP up to 5 MB (uploaded), a `TypedBlobRef` reused in the same repo (pass inner ref, e.g. `other.image.image`), or a URL. |
| `workScope`              | `string \| CelWorkScopeInput`          | Free-form, or a CEL scope (see below).                                                        |
| `startDate`, `endDate`   | `string`                               | `endDate` ≥ `startDate`.                                                                      |
| `rights`                 | `RightsInput \| { uri }`               |                                                                                               |
| `locations`              | `(LocationInput \| { uri })[]`         |                                                                                               |
| `contributors`           | `ContributorInput[]`                   | See below.                                                                                    |

### `ContributorInput`

| Field      | Type                                                           | Notes                                   |
| ---------- | -------------------------------------------------------------- | --------------------------------------- |
| `identity` | `ContributorInformationInput \| { uri } \| { inline: string }` | Required. Inline is a DID or a name.    |
| `details`  | `ContributionInput \| { uri } \| { inline: string }`           | Inline is a role.                       |
| `weight`   | `string`                                                       | Positive decimal, e.g. `"1"`, `"0.25"`. |

### `RightsInput` (`org.hypercerts.claim.rights`)

| Field               | Type             | Notes                                         |
| ------------------- | ---------------- | --------------------------------------------- |
| `rightsName`        | `string`         | Required. Max 100 chars, e.g. `CC BY-SA 4.0`. |
| `rightsType`        | `string`         | Required. Max 10 chars, e.g. `CC-BY-SA`.      |
| `rightsDescription` | `string`         | Required. Max 1000 chars.                     |
| `attachment`        | `Blob \| TypedBlobRef \| string` | Up to 10 MB (uploaded), a `TypedBlobRef` reused in the same repo, or a URL. |

### `ContributorInformationInput` (`org.hypercerts.claim.contributorInformation`)

| Field         | Type             | Notes                               |
| ------------- | ---------------- | ----------------------------------- |
| `identifier`  | `string`         | DID or profile URI, max 2048 chars. |
| `displayName` | `string`         | Max 100 chars.                      |
| `image`       | `Blob \| TypedBlobRef \| string` | JPEG/PNG/WebP up to 5 MB, a `TypedBlobRef` reused in the same repo, or a URL. |

### `ContributionInput` (`org.hypercerts.claim.contribution`)

| Field                     | Type     | Notes                                                              |
| ------------------------- | -------- | ------------------------------------------------------------------ |
| `role`                    | `string` | Max 100 chars.                                                     |
| `contributionDescription` | `string` | Max 1000 chars.                                                    |
| `startDate`, `endDate`    | `string` | `endDate` ≥ `startDate`. Not checked against the Activity's dates. |

### `LocationInput` (`app.certified.location`)

See [location.md](location.md#locationinput-appcertifiedlocation) for the fields and the three `location` shapes.

## `updateActivity`

Updates an existing `org.hypercerts.claim.activity` record in your repository (or an organization's with `{ repo: orgDid }`). Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateActivity } from "@hypercerts-org/sdk/activity";

const updated = await updateActivity(context, {
  activity: { uri: created.uri, cid: created.cid }, // `cid` optional: a stale one fails with InvalidSwap, also after uploads
  title: "Reforestation — Phase 1 (revised)",
  endDate: "2024-12-15T00:00:00Z", // checked against startDate (including stored startDate) before image upload
  langs: null, // `null` clears optional fields; `undefined`/omitted keeps them
});
```

- At least one field besides `activity`. `title` and `shortDescription` can't be `null`.
- `activity`: `{ uri, cid? }`, not the whole result of `createActivity` (`TypeError`).
- `shortDescription`: changing it drops the old `shortDescriptionFacets`. Facets given without it point into the stored summary: if that changes during an upload, the update fails (`InvalidSwap`).
- `startDate`, `endDate`: ISO 8601 | null. `endDate` can't be before `startDate`, stored dates included.
- `image`: `Blob`/`File` (JPEG/PNG/WebP, up to 5 MB) | `TypedBlobRef` reused in the same repo (pass the inner ref) | URL string | null. A `TypedBlobRef` is validated against the image limits before the write; invalid MIME/size throws `TypeError`, a missing blob surfaces the PDS/CGS write error, and no cross-repo fetch/copy is attempted.
- `description`: text | `LeafletDocument` | `{ uri }` | null. `{ uri }` names an existing record; never data for a new one.
- `workScope`: string | `{ expression, usedTags, version?, createdAt? }` | null. `usedTags` entries: new work-scope tag | `{ uri }`.
- `rights`: new data | `{ uri }` | null
- `locations`: (new data | `{ uri }`)[] | null. Replaces the list; `[]` stores an empty list, only `null` removes the field.
- `contributors` accepts a list of replacements and `{ keep: index }` selectors, or `null`. Replaces the list, like `locations`. `identity`, `details`: new data | `{ uri }` | `{ inline }`. Each replacement is stored **as given**, `weight` included: an entry without `weight` has none, even if the Activity stored one for that contributor, and `weight` cannot be `null`. Pass every weight you want to keep. This differs from `updateCollection` `items` and `updateProject` `activities`, where an omitted `weight` keeps the stored one.
- `{ uri }` values (`description`, `rights`, `locations`, `usedTags`, `contributors`) are strong references: the SDK reads each record and pins its CID, so an unreadable one stops the call. URL strings in `image` are stored as given.
- Doesn't touch `createdAt`, unknown fields, or Projects and Collections that point at the old version.
- A `{ uri }` record (`rights`, a contributor's `identity` or `details`) is pinned, never edited. To change that record itself, see [Updating and deleting supporting records](#updating-and-deleting-supporting-records).
- With `activity.cid`: fails (`InvalidSwap`) unless the Activity is that version, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or none.
- Without `cid`: builds on the latest read; the Activity itself conflicts only if it changes right before the write.
- New supporting records (a new location, rights, contributor or work-scope tag) are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the Activity is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the Activity, a `{ uri }` you passed, a new tag's key, the repository's latest commit) → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.

### Keep selected contributors when editing

Suppose the first entry references a contributor and role on another account. The second is an inline name you want to change. Rebuilding the first entry from its URIs would fetch both records and pin their latest versions.

```ts
// Before, rebuilding the list requires two reads for the unchanged contributor.
const replacements = [
  { identity: { uri: personUri }, details: { uri: roleUri }, weight: "2" },
  { identity: { inline: "Alex" } },
];

// After, copy the first entry from the version you loaded.
await updateActivity(context, {
  activity: { uri: saved.uri, cid: saved.cid },
  contributors: [{ keep: 0 }, { identity: { inline: "Alex" } }],
});
```

Indices start at zero in the saved list. Use each index once, in the desired output order. The SDK copies the entire saved entry, including the original CIDs, weight and extra fields. Retained references have `created: false` in the result. A selector cannot carry replacement fields. Supply the entire new entry to change it. After `InvalidSwap`, reload the Activity and select the indices again. If the edit also creates records, the SDK guards the whole commit, including through CGS.

### `UpdateActivityInput`

| Field                    | Type                                   | Notes                                                                                                         |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `activity`               | `{ uri, cid? }`                        | Required. `at://<did>/org.hypercerts.claim.activity/<rkey>` in the written repo. `cid`: fail unless the record still has it. |
| `title`                  | `string`                               | Optional. Max 256 chars; cannot be `null`.                                                                    |
| `shortDescription`       | `string`                               | Optional. Max 3000 chars and 300 graphemes; cannot be `null`.                                                 |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[] \| null`    | Optional. Cleared automatically if `shortDescription` changes and you pass none.                              |
| `description`            | `string \| LeafletDocument \| { uri } \| null` | Optional. Inline text or document, `{ uri }` strong reference, or `null` to clear.                  |
| `langs`                  | `string[] \| null`                     | Optional. Up to 3 BCP-47 tags, or `null` to clear.                                                            |
| `image`                  | `Blob \| TypedBlobRef \| string \| null` | Optional. Uploaded JPEG/PNG/WebP up to 5 MB, a `TypedBlobRef` reused in the same repo (inner ref), a URL stored as is, or `null` to clear. |
| `workScope`              | `string \| CelWorkScopeInput \| null`  | Optional. Free-form string or a CEL scope, or `null` to clear.                                                |
| `startDate`, `endDate`   | `string \| null`                       | Optional. ISO 8601 date-times; the resulting `endDate` must not be before the resulting `startDate`, stored dates included. `null` clears. |
| `rights`                 | `RightsInput \| { uri } \| null`       | Optional. New or existing rights record, or `null` to clear.                                                  |
| `locations`              | `(LocationInput \| { uri })[] \| null` | Optional. At most 1000; replaces the list. `[]` stores an empty list; only `null` removes the field.         |
| `contributors`           | `ContributorInput[] \| null`           | Optional. Replaces the list, each entry as given: an omitted `weight` is no weight (nothing carries over from the stored list). `[]` stores an empty list; only `null` removes the field. |

Omitted fields keep their stored values. `createdAt` and unknown stored fields cannot be changed.

## `deleteActivity`

Deletes an Activity record (`org.hypercerts.claim.activity`) from the repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteActivity } from "@hypercerts-org/sdk/activity";

await deleteActivity(context, { activity: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the Activity record; supporting records and Projects/Collections pointing at it are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `createActivity`: `{ activity: created }` throws `TypeError` because the result has more fields than `uri` and `cid`.
- Idempotent if the record is already gone; safe to repeat after `WriteOutcomeUnknownError`.
- Passing a URI of another collection or another repository throws `TypeError` before anything is sent.

## Updating and deleting supporting records

A rights, contribution or contributor-information record you created with `createRights`, `createContribution` or `createContributorInformation` can be edited or deleted on its own. `updateActivity` does not do this: a `{ uri }` it is given is read and pinned, never changed.

| Record                                                  | Update                         | Delete                         | Key in the input         |
| ------------------------------------------------------- | ------------------------------ | ------------------------------ | ------------------------ |
| `org.hypercerts.claim.rights`                           | `updateRights`                 | `deleteRights`                 | `rights`                 |
| `org.hypercerts.claim.contribution`                     | `updateContribution`           | `deleteContribution`           | `contribution`           |
| `org.hypercerts.claim.contributorInformation`           | `updateContributorInformation` | `deleteContributorInformation` | `contributorInformation` |

Updates take `(context, { <key>: { uri, cid? }, ...fields }, options?)` and deletes `(context, { <key>: { uri, cid? } }, options?)`, like `updateActivity` and `deleteActivity` ([above](#updateactivity)); an update returns `{ uri, cid }`, the new version at the same URI, and the delete returns `void`.

```ts
import {
  deleteContribution,
  updateContributorInformation,
  updateRights,
} from "@hypercerts-org/sdk/activity";

// `license`, `alice` and `details` came from createRights, createContributorInformation and createContribution.
const revised = await updateRights(context, {
  rights: { uri: license.uri, cid: license.cid }, // `cid` optional: a stale one fails with InvalidSwap
  rightsDescription: "Free to share and adapt with attribution, including commercially.",
  attachment: null, // `null` clears an optional field; leave it out to keep it
});

await updateContributorInformation(context, {
  contributorInformation: alice,
  displayName: "Alice Smith",
  image: avatarFile, // a File or Blob that carries its type is uploaded; a URL string is stored as given
});

await deleteContribution(context, { contribution: { uri: details.uri } });
```

- Updates are partial, like `updateActivity`: omitted fields keep their value, `null` clears an optional field, and `createdAt` and unknown stored fields are never changed. At least one field besides the target is required.
- `updateRights`: `rightsName`, `rightsType` and `rightsDescription` are required on the record, so `null` throws `TypeError`; only `attachment` can be `null`.
- `updateContribution`: the resulting `endDate` cannot be before the resulting `startDate`, the stored one included. Moving only one date past the stored other one throws `TypeError`: pass both, or `null` for the one in the way.
- `{ uri, cid }`, not a whole create result with other fields (`TypeError`). `createRights`, `createContribution` and `createContributorInformation` return exactly `{ uri, cid }`, so they can be passed as they are.
- A URI of another collection or another repository throws `TypeError` before anything is sent. With `{ repo: orgDid }` (through CGS) the URI must be in that organization's repository.
- None of the three records holds a strong reference, so the SDK reads and writes nothing but the record: one read, then one `putRecord` guarded by `swapRecord`. `identifier` (a DID or profile URI) is a plain value, stored as given and never looked up. A URL in `image` or `attachment` is stored as given and never fetched.
- **Activities that point at the record are not touched.** An Activity stores the CID it pinned, so after an update it still holds the old version's CID, and after a delete it points at a record that is gone. The SDK does not look for Activities that use the record. Editing a shared rights record changes it for every Activity that uses it. To point one Activity at other records, or to drop the reference, call `updateActivity` (`rights: null`, or the `contributors` it should have).
- A file in `image` or `attachment` is uploaded before the write and not rolled back if the write fails; a delete does not remove it, and a PDS usually drops blobs that no record uses.
- Deleting is idempotent: a record that is already gone succeeds, so calling again after `WriteOutcomeUnknownError` is safe. With `cid`, a record that changed is not deleted (`InvalidSwap`).
- Updating or deleting someone else's record in an organization needs the `admin` role ([org-writes.md](org-writes.md)).

### `UpdateRightsInput`

| Field               | Type             | Notes                                                                   |
| ------------------- | ---------------- | ----------------------------------------------------------------------- |
| `rights`            | `{ uri, cid? }`  | Required. `at://<did>/org.hypercerts.claim.rights/<rkey>` in the written repo. |
| `rightsName`        | `string`         | Optional. Max 100 chars; cannot be `null`.                              |
| `rightsType`        | `string`         | Optional. Max 10 chars; cannot be `null`.                               |
| `rightsDescription` | `string`         | Optional. Max 1000 chars; cannot be `null`.                             |
| `attachment`        | `Blob \| TypedBlobRef \| string \| null` | Optional. File up to 10 MB (uploaded), a `TypedBlobRef` reused in the same repo, a URL stored as given, or `null` to clear. |

### `UpdateContributorInformationInput`

| Field                    | Type                       | Notes                                                                 |
| ------------------------ | -------------------------- | --------------------------------------------------------------------- |
| `contributorInformation` | `{ uri, cid? }`            | Required. `at://<did>/org.hypercerts.claim.contributorInformation/<rkey>` in the written repo. |
| `identifier`             | `string \| null`           | Optional. DID or profile URI, max 2048 chars, stored as given; `null` clears. |
| `displayName`            | `string \| null`           | Optional. Max 100 chars; `null` clears.                               |
| `image`                  | `Blob \| TypedBlobRef \| string \| null` | Optional. JPEG/PNG/WebP up to 5 MB (uploaded), a `TypedBlobRef` reused in the same repo, a URL stored as given, or `null` to clear. |

### `UpdateContributionInput`

| Field                     | Type             | Notes                                                                                     |
| ------------------------- | ---------------- | ----------------------------------------------------------------------------------------- |
| `contribution`            | `{ uri, cid? }`  | Required. `at://<did>/org.hypercerts.claim.contribution/<rkey>` in the written repo.      |
| `role`                    | `string \| null` | Optional. Max 100 chars; `null` clears.                                                   |
| `contributionDescription` | `string \| null` | Optional. Max 1000 chars; `null` clears.                                                  |
| `startDate`, `endDate`    | `string \| null` | Optional. ISO 8601 date-times; the resulting `endDate` must not be before the resulting `startDate`. Not compared with any Activity's dates. `null` clears. |
