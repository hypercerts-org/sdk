// Entry point for @hypercerts-org/sdk/tag.

export {
  InvalidInputError,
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
export type { RecordTarget } from "../internal/record-target.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type {
  CreateVocabularyTagResult,
  CreateWorkScopeTagResult,
  TagFields,
  TagPatchFields,
  VocabularyTagEntryResult,
  VocabularyTagInput,
  WorkScopeTagEntryResult,
  WorkScopeTagInput,
} from "./build-tag.js";
export { createVocabularyTag } from "./create-vocabulary-tag.js";
export { createWorkScopeTag } from "./create-work-scope-tag.js";
export type { DeleteVocabularyTagInput } from "./delete-vocabulary-tag.js";
export { deleteVocabularyTag } from "./delete-vocabulary-tag.js";
export type { DeleteWorkScopeTagInput } from "./delete-work-scope-tag.js";
export { deleteWorkScopeTag } from "./delete-work-scope-tag.js";
export type {
  UpdateVocabularyTagInput,
  UpdateVocabularyTagResult,
} from "./update-vocabulary-tag.js";
export { updateVocabularyTag } from "./update-vocabulary-tag.js";
export type {
  UpdateWorkScopeTagInput,
  UpdateWorkScopeTagResult,
} from "./update-work-scope-tag.js";
export { updateWorkScopeTag } from "./update-work-scope-tag.js";
