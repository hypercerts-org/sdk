---
"@hypercerts-org/sdk": minor
---

- Media fields now accept a `TypedBlobRef` (`uploadBlob` result or a stored blob reference, passed as the inner ref) to reuse an existing blob in the same repository without uploading it again; invalid MIME/size throws `TypeError` before any write, and a missing blob surfaces the PDS/CGS write error.
