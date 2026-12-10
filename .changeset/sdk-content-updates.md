---
"@hypercerts-org/sdk": minor
---

Add partial update operations for content records across personal PDS repositories and organization repositories via CGS (`{ repo }`):

- `updateActivity` from `@hypercerts-org/sdk/activity` (`RecordTarget`, `UpdateActivityInput`, `UpdateActivityResult`): patches scalar, rich-text, media, work-scope and supporting-record fields on `org.hypercerts.claim.activity`, enforces `endDate >= startDate` against the stored record before uploading `image`, drops stale `shortDescriptionFacets`, and preserves `createdAt`, Leaflet `description`, CEL `workScope` and untouched fields. Fails if the record changed since it was read.
- `updateProject` from `@hypercerts-org/sdk/project` (`RecordTarget`, `UpdateProjectActivityInput`, `UpdateProjectInput`, `UpdateProjectResult`): verifies `type === "project"`, patches Project metadata, replaces Activity items via `activities` where the first Activity was (non-Activity items keep their order; those before the first Activity stay before the new ones, the rest, also those between Activities, follow them), keeps an existing `itemWeight` when `weight` is omitted and removes it with `weight: null`, and refuses `type`/`items` or non-project Collections with `TypeError`. Fails if the record changed since it was read.
- `updateAttachment` from `@hypercerts-org/sdk/context` (`RecordTarget`, `KeptAttachmentBlob`, `UpdateAttachmentContentItem`, `UpdateAttachmentInput`, `UpdateAttachmentResult`): patches Attachment fields and supports preserving already-uploaded `smallBlob` entries via `{ blobCid }` alongside new `Blob`/`File` uploads and URL strings in `content`. Fails if the record changed since it was read.
- `updateCollection` now also reports `description` in its result when it is set to `{ uri }`.
- `updateActivity`, `updateProject` and `updateAttachment` write against the version they read last, so pass the target's `cid` (`activity.cid`, `project.cid`, `attachment.cid`) to also fail if the record changed since you read it.
- Writes to an organization through CGS no longer read the repository's latest commit for an update that also creates records (CGS never receives it), so an unreadable commit no longer blocks them. `createOrganization` still reads it.
- A `Blob` or `File` with an empty `type` now throws `TypeError` ("has no MIME type") in every create and update function that takes a file (`image`, `avatar`, `banner`, `logo`, `icon`, `content`, a location's `{ blob }`). Before, the upload failed later with a generic `Error`.

Every operation that changes an existing record (the `update*` functions, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`, `addActivityToProject`) now removes the record's `signatures` instead of copying them forward: each signature covers the exact content it signed, so none is valid for the new version, and the SDK does not sign records yet.
