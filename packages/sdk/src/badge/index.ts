// Entry point for @hypercerts-org/sdk/badge.

export {
  PermissionError,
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
export {
  type DeleteRecordsInput,
  type DeleteRecordsResult,
  deleteRecords,
} from "../internal/delete-records.js";
export type { RecordTarget } from "../internal/record-target.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { AwardBadgeInput, AwardBadgeResult, AwardSubject } from "./award-badge.js";
export { awardBadge } from "./award-badge.js";
export { type AwardBadgesInput, type AwardBadgesResult, awardBadges } from "./award-badges.js";
export type { BadgeDefinitionInput } from "./create-badge-definition.js";
export { createBadgeDefinition } from "./create-badge-definition.js";
export type { DeleteBadgeAwardInput } from "./delete-badge-award.js";
export { deleteBadgeAward } from "./delete-badge-award.js";
export type { DeleteBadgeDefinitionInput } from "./delete-badge-definition.js";
export { deleteBadgeDefinition } from "./delete-badge-definition.js";
export type { DeleteBadgeResponseInput } from "./delete-badge-response.js";
export { deleteBadgeResponse } from "./delete-badge-response.js";
export { type EndorseInput, endorse } from "./endorse.js";
export type { RespondToBadgeAwardInput } from "./respond-to-award.js";
export { respondToBadgeAward } from "./respond-to-award.js";
export type { UpdateBadgeDefinitionInput } from "./update-badge-definition.js";
export { updateBadgeDefinition } from "./update-badge-definition.js";
