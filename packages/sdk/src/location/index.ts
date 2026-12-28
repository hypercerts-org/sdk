// Entry point for @hypercerts-org/sdk/location.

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
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { LocationInput, LocationValue } from "./create-location.js";
export { createLocation } from "./create-location.js";
export type { DeleteLocationInput } from "./delete-location.js";
export { deleteLocation } from "./delete-location.js";
export type { UpdateLocationInput } from "./update-location.js";
export { updateLocation } from "./update-location.js";
