// Entry point for @hypercerts-org/sdk/tag.

export {
  PartialWriteError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  type RecordResolutionReason,
  ServiceAuthError,
  SignatureError,
  WriteError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { WriteOptions } from "../write-options.js";
export type {
  CreateVocabularyTagResult,
  CreateWorkScopeTagResult,
  TagFields,
  VocabularyTagEntryResult,
  VocabularyTagInput,
  WorkScopeTagEntryResult,
  WorkScopeTagInput,
} from "./build-tag.js";
export { createVocabularyTag } from "./create-vocabulary-tag.js";
export { createWorkScopeTag } from "./create-work-scope-tag.js";
