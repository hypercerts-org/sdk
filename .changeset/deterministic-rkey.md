---
"@hypercerts-org/sdk": minor
---

- Add optional `rkey` to every create call's options (`CreateOptions`) to choose the new top-level record's key.
- Validate a supplied `rkey` against the record's lexicon key rule before any request (`any` accepts any valid AT Protocol record key, `tid` requires a canonical TID, fixed-key records such as `createProfile` and `createOrganization` reject it).
- Surface a taken `rkey` as `RecordAlreadyExistsError` without overwriting the existing record, for personal and organization (`{ repo }`) writes.
