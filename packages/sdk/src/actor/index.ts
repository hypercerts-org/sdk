// Entry point for @hypercerts-org/sdk/actor.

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
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { ProfileInput } from "./create-profile.js";
export { createProfile, ProfileAlreadyExistsError } from "./create-profile.js";
export type { DeleteProfileInput } from "./delete-profile.js";
export { deleteProfile } from "./delete-profile.js";
export type { UpdateProfileInput, UpdateProfileResult } from "./update-profile.js";
export { updateProfile } from "./update-profile.js";
