// Entry point for @hypercerts-org/sdk/project.
export type { ActivityEntryResult } from "../activity/activity-entry.js";
export type { ActivityInput, CreateActivityResult } from "../activity/create-activity.js";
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
export type {
  AddActivityToProjectInput,
  AddActivityToProjectResult,
} from "./add-activity-to-project.js";
export { addActivityToProject } from "./add-activity-to-project.js";
export type {
  CreateProjectResult,
  ProjectActivityInput,
  ProjectActivityResult,
  ProjectInput,
} from "./build-project.js";
export { createProject } from "./create-project.js";
export type { DeleteProjectInput } from "./delete-project.js";
export { deleteProject } from "./delete-project.js";
export type {
  UpdateProjectActivityInput,
  UpdateProjectInput,
  UpdateProjectResult,
} from "./update-project.js";
export { updateProject } from "./update-project.js";
