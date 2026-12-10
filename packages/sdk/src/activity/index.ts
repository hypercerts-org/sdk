// Entry point for @hypercerts-org/sdk/activity.

export {
  PartialWriteError,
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
export type { LocationInput, LocationValue } from "../location/create-location.js";
export type {
  CreateWorkScopeTagResult,
  WorkScopeTagEntryResult,
  WorkScopeTagInput,
} from "../tag/build-tag.js";
export type { WriteOptions } from "../write-options.js";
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
export type { UpdateActivityInput, UpdateActivityResult } from "./update-activity.js";
export { updateActivity } from "./update-activity.js";
