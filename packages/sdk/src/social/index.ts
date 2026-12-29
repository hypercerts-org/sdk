// Entry point for @hypercerts-org/sdk/social.
//
// Covers the social graph and feed records: follows and entity follows (`app.certified.graph.*`)
// and likes and reposts (`app.certified.feed.*`), with the operations that undo them.

export {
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
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type {
  ActionOptions,
  FollowAccountInput,
  RecordActionInput,
  RecordSubject,
  UndoRecord,
  UnfollowAccountInput,
  UnfollowEntityInput,
  UnlikeInput,
  UnrepostInput,
} from "./action.js";
export { like, repost, unlike, unrepost } from "./feed.js";
export { followAccount, followEntity, unfollowAccount, unfollowEntity } from "./graph.js";
