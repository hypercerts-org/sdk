---
"@hypercerts-org/sdk": minor
---

- `createMeasurement`, `createVocabularyTag` and `createWorkScopeTag` no longer return a top-level `created`, which was always `true`. Their result is `{ uri, cid }` plus the nested results; nested entries keep `created`.
- Add `MeasurementEntryResult`, `VocabularyTagEntryResult` and `WorkScopeTagEntryResult`, the types of those records inside another result (a Feature's, Attachment's, Collection's or Project's `tags`, an Evaluation's `measurements`, an Activity's `workScope.usedTags`). Use them in place of `CreateMeasurementResult`, `CreateVocabularyTagResult` and `CreateWorkScopeTagResult` for nested entries.
- `CreateActivityResult` and `CreateFeatureResult` extend `StrongRef`; their shape is unchanged.
