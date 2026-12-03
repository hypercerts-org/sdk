---
"@hypercerts-org/sdk": minor
---

Add CAS-guarded partial update operations for content records across personal PDS repositories and organization repositories via CGS (`{ repo }`):

- `updateActivity` from `@hypercerts-org/sdk/activity` (`RecordTarget`, `UpdateActivityInput`, `UpdateActivityResult`): patches scalar, rich-text, media, work-scope and supporting-record fields on `org.hypercerts.claim.activity`, enforces `endDate >= startDate` against the stored record before uploading `image`, drops stale `shortDescriptionFacets`, and preserves `createdAt`, Leaflet `description`, CEL `workScope` and untouched fields.
- `updateProject` from `@hypercerts-org/sdk/project` (`RecordTarget`, `UpdateProjectActivityInput`, `UpdateProjectInput`, `UpdateProjectResult`): verifies `type === "project"`, patches Project metadata, replaces Activity items via `activities` where the first Activity was (non-Activity items keep their order and place), keeps an existing `itemWeight` when `weight` is omitted and removes it with `weight: null`, and refuses `type`/`items` or non-project Collections with `TypeError`.
- `updateAttachment` from `@hypercerts-org/sdk/context` (`RecordTarget`, `KeptAttachmentBlob`, `UpdateAttachmentContentItem`, `UpdateAttachmentInput`, `UpdateAttachmentResult`): patches Attachment fields and supports preserving already-uploaded `smallBlob` entries via `{ blobCid }` alongside new `Blob`/`File` uploads and URL strings in `content`.

Every operation that changes an existing record (the `update*` functions, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`, `addActivityToProject`) now removes the record's `signatures` instead of copying them forward: each signature covers the exact content it signed, so none is valid for the new version, and the SDK does not sign records yet.
