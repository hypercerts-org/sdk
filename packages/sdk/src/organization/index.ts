// Entry point for @hypercerts-org/sdk/organization.

// The types of the inputs that `OrganizationInput` and `CreateOrganizationInput` embed, and the
// errors a write can end with.
export type { ProfileInput } from "../actor/create-profile.js";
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
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { LocationInput } from "../location/create-location.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type { OrganizationInput, OrganizationUrl } from "./build-organization.js";
export type { CreateOrganizationInput, CreateOrganizationResult } from "./create-organization.js";
export { createOrganization, OrganizationAlreadyExistsError } from "./create-organization.js";
export type { DeleteOrganizationInput } from "./delete-organization.js";
export { deleteOrganization } from "./delete-organization.js";
export type { UpdateOrganizationInput, UpdateOrganizationResult } from "./update-organization.js";
export { updateOrganization } from "./update-organization.js";
