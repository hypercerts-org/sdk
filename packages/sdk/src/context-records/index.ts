// Entry point for @hypercerts-org/sdk/context.

export {
  PartialWriteError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  type RecordResolutionReason,
  ServiceAuthError,
  WriteError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
export type { DeleteRecord } from "../internal/delete-record.js";
export type { LeafletDocument } from "../internal/long-description.js";
export type { RecordTarget } from "../internal/record-update.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { LocationInput } from "../location/create-location.js";
export type {
  CreateVocabularyTagResult,
  VocabularyTagEntryResult,
  VocabularyTagInput,
} from "../tag/build-tag.js";
export type { WriteOptions } from "../write-options.js";
export {
  type AcknowledgementInput,
  type CreateAcknowledgementResult,
  createAcknowledgement,
} from "./create-acknowledgement.js";
export {
  type AttachmentInput,
  type CreateAttachmentResult,
  createAttachment,
} from "./create-attachment.js";
export {
  type CreateEvaluationResult,
  createEvaluation,
  type EvaluationInput,
} from "./create-evaluation.js";
export {
  type CreateMeasurementResult,
  createMeasurement,
  type MeasurementEntryResult,
  type MeasurementInput,
} from "./create-measurement.js";
export { type DeleteAttachmentInput, deleteAttachment } from "./delete-attachment.js";
export type { EvaluationScore } from "./score.js";
export {
  type KeptAttachmentBlob,
  type UpdateAttachmentContentItem,
  type UpdateAttachmentInput,
  type UpdateAttachmentResult,
  updateAttachment,
} from "./update-attachment.js";
