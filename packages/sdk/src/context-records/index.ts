// Entry point for @hypercerts-org/sdk/context.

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
export type { LocationInput } from "../location/create-location.js";
export type {
  CreateVocabularyTagResult,
  VocabularyTagEntryResult,
  VocabularyTagInput,
} from "../tag/build-tag.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { KeptContentBlob, UpdateContentItem } from "./content-patch.js";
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
export {
  type DeleteAcknowledgementInput,
  deleteAcknowledgement,
} from "./delete-acknowledgement.js";
export { type DeleteAttachmentInput, deleteAttachment } from "./delete-attachment.js";
export { type DeleteEvaluationInput, deleteEvaluation } from "./delete-evaluation.js";
export { type DeleteMeasurementInput, deleteMeasurement } from "./delete-measurement.js";
export type { EvaluationScore } from "./score.js";
export {
  type UpdateAcknowledgementInput,
  updateAcknowledgement,
} from "./update-acknowledgement.js";
export {
  type KeptAttachmentBlob,
  type UpdateAttachmentContentItem,
  type UpdateAttachmentInput,
  type UpdateAttachmentResult,
  updateAttachment,
} from "./update-attachment.js";
export {
  type UpdateEvaluationInput,
  type UpdateEvaluationResult,
  updateEvaluation,
} from "./update-evaluation.js";
export {
  type UpdateMeasurementInput,
  type UpdateMeasurementResult,
  updateMeasurement,
} from "./update-measurement.js";
