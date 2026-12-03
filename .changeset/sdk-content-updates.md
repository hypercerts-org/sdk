---
"@hypercerts-org/sdk": minor
---

Add CAS-guarded partial update operations for content records across personal PDS repositories and organization repositories via CGS (`{ repo }`):

- `updateActivity` from `@hypercerts-org/sdk/activity` (`RecordTarget`, `UpdateActivityInput`, `UpdateActivityResult`): patches scalar, rich-text, media, work-scope and supporting-record fields on `org.hypercerts.claim.activity`, enforces `endDate >= startDate` against the stored record before uploading `image`, drops stale `shortDescriptionFacets`, and preserves `createdAt`, `signatures`, Leaflet `description`, CEL `workScope` and untouched fields.
- `updateProject` from `@hypercerts-org/sdk/project` (`RecordTarget`, `UpdateProjectInput`, `UpdateProjectResult`): verifies `type === "project"`, patches Project metadata, replaces Activity items via `activities` while preserving non-Activity items untouched and preserving existing `itemWeight`s when omitted, and refuses `type`/`items` or non-project Collections with `TypeError`.
- `updateAttachment` from `@hypercerts-org/sdk/context` (`RecordTarget`, `KeptAttachmentBlob`, `UpdateAttachmentContentItem`, `UpdateAttachmentInput`, `UpdateAttachmentResult`): patches Attachment fields and supports preserving already-uploaded `smallBlob` entries via `{ blobCid }` alongside new `Blob`/`File` uploads and URL strings in `content`.
