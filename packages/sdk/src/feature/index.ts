// Entry point for @hypercerts-org/sdk/feature.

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
export type { LeafletDocument, LeafletDocumentInput } from "../internal/long-description.js";
export type { RecordTarget } from "../internal/record-target.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { LocationInput, LocationValue } from "../location/create-location.js";
export type {
  CreateVocabularyTagResult,
  VocabularyTagEntryResult,
  VocabularyTagInput,
} from "../tag/build-tag.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { CreateFeatureResult, FeatureInput } from "./create-feature.js";
export { createFeature } from "./create-feature.js";
export type { DeleteFeatureInput } from "./delete-feature.js";
export { deleteFeature } from "./delete-feature.js";
export type { UpdateFeatureInput, UpdateFeatureResult } from "./update-feature.js";
export { updateFeature } from "./update-feature.js";
