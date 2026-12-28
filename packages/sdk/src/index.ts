// Public entry point for @hypercerts-org/sdk.
// Operations are added by the domain cards and imported through their own subpath exports.
// Keep this file free of imports that pull in operations, so the root entry stays tree-shakeable.
export type {
  ApiKeyContextOptions,
  CgsAuth,
  CgsConfig,
  CreateSDKContextOptions,
  DidDocumentResolver,
  ResolvedCgsConfig,
  SDKContext,
} from "./context.js";
export { createSDKContext } from "./context.js";
export type { RecordResolutionReason } from "./errors.js";
export {
  InvalidInputError,
  PermissionError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  SignatureError,
  WriteError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "./errors.js";
export type { Signer } from "./signature/signer.js";
export type { CreateOptions, WriteOptions } from "./write-options.js";
