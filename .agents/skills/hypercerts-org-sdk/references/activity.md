# Activity domain (`@hypercerts-org/sdk/activity`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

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

`createRights`, `createContribution` and `createContributorInformation` take `(context, input)` and return `{ uri, cid }`. A location is created on its own with `createLocation`; see [location.md](location.md).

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
- Not supported yet: `signatures`. Every update operation removes a record's existing `signatures`: each covers the exact content it signed, so none is valid for the new version, and the SDK does not sign.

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
| `image`                  | `Blob \| string`                       | JPEG/PNG/WebP up to 5 MB (uploaded), or a URL.                                                |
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
| `attachment`        | `Blob \| string` | Up to 10 MB (uploaded), or a URL.             |

### `ContributorInformationInput` (`org.hypercerts.claim.contributorInformation`)

| Field         | Type             | Notes                               |
| ------------- | ---------------- | ----------------------------------- |
| `identifier`  | `string`         | DID or profile URI, max 2048 chars. |
| `displayName` | `string`         | Max 100 chars.                      |
| `image`       | `Blob \| string` | JPEG/PNG/WebP up to 5 MB, or a URL. |

### `ContributionInput` (`org.hypercerts.claim.contribution`)

| Field                     | Type     | Notes                                                              |
| ------------------------- | -------- | ------------------------------------------------------------------ |
| `role`                    | `string` | Max 100 chars.                                                     |
| `contributionDescription` | `string` | Max 1000 chars.                                                    |
| `startDate`, `endDate`    | `string` | `endDate` ≥ `startDate`. Not checked against the Activity's dates. |

### `LocationInput` (`app.certified.location`)

See [location.md](location.md#locationinput-appcertifiedlocation) for the fields and the three `location` shapes.

## `updateActivity`

Updates an existing `org.hypercerts.claim.activity` record in your repository (or an organization's with `{ repo: orgDid }`), preserving `createdAt`, Leaflet `description`, CEL `workScope`, untouched fields and any unknown/open fields (existing `signatures` are removed):

```ts
import { updateActivity } from "@hypercerts-org/sdk/activity";

const updated = await updateActivity(context, {
  activity: { uri: created.uri, cid: created.cid }, // `cid` optional: a stale one fails with InvalidSwap, also after uploads
  title: "Reforestation — Phase 1 (revised)",
  endDate: "2024-12-15T00:00:00Z", // checked against startDate (including stored startDate) before image upload
  langs: null, // `null` clears optional fields; `undefined`/omitted keeps them
});
```

- Required fields (`title`, `shortDescription`) cannot be set to `null`. At least one patchable field must be provided.
- When `shortDescription` changes and `shortDescriptionFacets` is omitted, stale facets are dropped automatically. Facets given without `shortDescription` point into the stored summary: if it changes during the uploads, the update fails with `InvalidSwap`.
- Supporting fields: `rights` accepts new record data, `{ uri }` of an existing record, or `null` to clear; `locations` is an array of new location data or `{ uri }` entries (for example `[{ uri }, newLocation]`), or `null` to clear; `contributors` accepts `{ identity, details?, weight? }` entries (with new record data, `{ uri }`, or `{ inline }`) or `null` to clear; `workScope` accepts a string, a CEL scope (`{ expression, usedTags, version?, createdAt? }`), or `null` to clear; `description` accepts plain text, a Leaflet document, `{ uri }` of an existing record (never new document data), or `null` to clear. When no new supporting records are created, the SDK sends a single `putRecord` + `swapRecord`; when creating new supporting records it sends one atomic `applyWrites` + `swapCommit` (or sequential CGS requests with `PartialWriteError` on `{ repo }`).
- Updating an Activity does not rewrite Projects or Collections that reference its previous CID.
- The Activity is read before the first upload and again before the write. With `activity.cid`, both reads must still have that CID, so a change that lands during an upload fails with `InvalidSwap` after the blobs are uploaded, and uploaded blobs are not rolled back; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). Without `cid`, the fields you did not pass are taken from the second read, and the write fails only if the Activity changes after that read. A stale `cid` fails every time: pass the current CID, or none.
- An Activity or `{ uri }` that cannot be read, a new tag's key the SDK cannot check, or an unreadable latest commit throws `RecordResolutionError` (`reason` `"unavailable"`, `"not_found"` or `"invalid"`), nothing written.

### `UpdateActivityInput`

| Field                    | Type                                   | Notes                                                                                                         |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `activity`               | `{ uri, cid? }`                        | Required. `at://<did>/org.hypercerts.claim.activity/<rkey>` in the written repo. `cid`: fail unless the record still has it. |
| `title`                  | `string`                               | Optional. Max 256 chars; cannot be `null`.                                                                    |
| `shortDescription`       | `string`                               | Optional. Max 3000 chars and 300 graphemes; cannot be `null`.                                                 |
| `shortDescriptionFacets` | `app.bsky.richtext.facet[] \| null`    | Optional. Cleared automatically if `shortDescription` changes and you pass none.                              |
| `description`            | `string \| LeafletDocument \| { uri } \| null` | Optional. Inline text or document, `{ uri }` strong reference, or `null` to clear.                  |
| `langs`                  | `string[] \| null`                     | Optional. Up to 3 BCP-47 tags, or `null` to clear.                                                            |
| `image`                  | `Blob \| string \| null`               | Optional. Uploaded JPEG/PNG/WebP up to 5 MB, a URL stored as is, or `null` to clear.                          |
| `workScope`              | `string \| CelWorkScopeInput \| null`  | Optional. Free-form string or a CEL scope, or `null` to clear.                                                |
| `startDate`, `endDate`   | `string \| null`                       | Optional. ISO 8601 date-times; the resulting `endDate` must not be before the resulting `startDate`, stored dates included. `null` clears. |
| `rights`                 | `RightsInput \| { uri } \| null`       | Optional. New or existing rights record, or `null` to clear.                                                  |
| `locations`              | `(LocationInput \| { uri })[] \| null` | Optional. At most 1000; replaces the list. `[]` stores an empty list; only `null` removes the field.         |
| `contributors`           | `ContributorInput[] \| null`           | Optional. Replaces the list. `[]` stores an empty list; only `null` removes the field.                        |

Omitted fields keep their stored values. `createdAt` and unknown stored fields cannot be changed.

## `deleteActivity`

Deletes an Activity record (`org.hypercerts.claim.activity`) from the repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteActivity } from "@hypercerts-org/sdk/activity";

await deleteActivity(context, { activity: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the Activity record; supporting records and Projects/Collections pointing at it are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `createActivity`: `{ activity: created }` throws `TypeError` because the result has more fields than `uri` and `cid`.
- Idempotent if the record is already gone (including CGS 403-on-absent verification); safe to repeat after `WriteOutcomeUnknownError`.
- Passing a URI of another collection or another repository throws `TypeError` before anything is sent.
