// Entry point for @hypercerts-org/sdk/funding.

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
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { WriteOptions } from "../write-options.js";
export {
  type CreateFundingReceiptResult,
  createFundingReceipt,
  type FundingReceiptInput,
} from "./create-funding-receipt.js";
export { type DeleteFundingReceiptInput, deleteFundingReceipt } from "./delete-funding-receipt.js";
export type { FundingParty } from "./shared.js";
export {
  type UpdateFundingReceiptInput,
  type UpdateFundingReceiptResult,
  updateFundingReceipt,
} from "./update-funding-receipt.js";
