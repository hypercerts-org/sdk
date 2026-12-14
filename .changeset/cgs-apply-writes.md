---
"@hypercerts-org/sdk": minor
---

- Breaking: organization writes (`{ repo: orgDid }`) send all the creates and updates of a call to the Certified Group Service as one atomic request (`applyWrites`, or `putRecord` for a call that only updates one record): every record is written or none is.
- Breaking: organization writes require Certified Group Service (`group-service`) 0.8.0 or later.
- Breaking: `PartialWriteError` is removed, because a call can no longer fail with only some of its records written. Delete your `catch` branches for it and handle the other `WriteError`s: `WriteRejectedError` means nothing was written, but after `WriteOutcomeUnknownError` the whole call may have been written, so check `attempted` before calling again.
- Breaking: an OAuth session needs the scope `rpc:app.certified.group.repo.applyWrites?aud=<cgs did>%23certified_group_service` instead of the `createRecord` scope. Keep `putRecord` (a call that only updates one record), `deleteRecord` (delete and undo functions) and `uploadBlob` (uploads). A missing scope throws `ServiceAuthError` that names it.
- Breaking: through CGS, an update in a call that also creates records is one `applyWrites`, which has no `swapRecord`: a change made after the SDK read the record is not detected and is overwritten, even with a pinned `cid`. Pass `swapCommit` to guard it. A call that only updates one record keeps its `swapRecord` guard.
- Every write function accepts `swapCommit` in its options (`{ repo, swapCommit }`): the write fails with `WriteRejectedError` (`code` `"InvalidSwap"`) unless the repository's latest commit is still that CID. It replaces the commit the SDK reads itself, and `uploadBlob` does not take it.
- CGS checks the role or API-key scope of every write first, so one refused write refuses the whole call (`WriteRejectedError`, `status` 403, nothing written). An API-key refusal lists every scope the call needs.
- `createOrganization` through CGS is safe to call again after `WriteOutcomeUnknownError`.
