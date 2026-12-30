// Entry point for @hypercerts-org/sdk/activity.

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
  CreateWorkScopeTagResult,
  WorkScopeTagEntryResult,
  WorkScopeTagInput,
} from "../tag/build-tag.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type {
  ActivityInput,
  CelWorkScopeInput,
  ContributorInput,
  ContributorResult,
  CreateActivityResult,
  InlineValue,
} from "./create-activity.js";
export { createActivity } from "./create-activity.js";
export type { ContributionInput } from "./create-contribution.js";
export { createContribution } from "./create-contribution.js";
export type { ContributorInformationInput } from "./create-contributor-information.js";
export { createContributorInformation } from "./create-contributor-information.js";
export type { RightsInput } from "./create-rights.js";
export { createRights } from "./create-rights.js";
export type { DeleteActivityInput } from "./delete-activity.js";
export { deleteActivity } from "./delete-activity.js";
export type { DeleteContributionInput } from "./delete-contribution.js";
export { deleteContribution } from "./delete-contribution.js";
export type { DeleteContributorInformationInput } from "./delete-contributor-information.js";
export { deleteContributorInformation } from "./delete-contributor-information.js";
export type { DeleteRightsInput } from "./delete-rights.js";
export { deleteRights } from "./delete-rights.js";
export type { UpdateActivityInput, UpdateActivityResult } from "./update-activity.js";
export { updateActivity } from "./update-activity.js";
export type { UpdateContributionInput } from "./update-contribution.js";
export { updateContribution } from "./update-contribution.js";
export type { UpdateContributorInformationInput } from "./update-contributor-information.js";
export { updateContributorInformation } from "./update-contributor-information.js";
export type { UpdateRightsInput } from "./update-rights.js";
export { updateRights } from "./update-rights.js";
