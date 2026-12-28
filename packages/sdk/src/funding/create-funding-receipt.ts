import { l } from "@atproto/lex";
import * as receipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import { creatorWithoutCreatedOf } from "../internal/create-record.js";
import { optionalText } from "../internal/input.js";
import { type RecordKind, type Refinement, recordKind } from "../internal/record-kind.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
import {
  amountsHaveCurrencies,
  type FundingParty,
  fundingAmount,
  fundingForReference,
  fundingPartyInput,
  fundingPartyReference,
  fundingPartyTransform,
} from "./shared.js";

/** The data of a new `org.hypercerts.funding.receipt` record. */
export interface FundingReceiptInput {
  /**
   * The sender of the funds, or omitted for an anonymous donor. A {@link FundingParty} is
   * `{ text }` free text, `{ did }` for an account, or `{ uri }` of an existing record (read and
   * pinned by its CID). Name a sender only if they chose to be named: removing `from` later only
   * hides the name from the current version, and an onchain `transactionId` still reveals the
   * sending wallet.
   */
  from?: FundingParty | undefined;
  /**
   * The recipient of the funds: `{ text }` free text, `{ did }` for an account, or `{ uri }` of an
   * existing record (read and pinned by its CID). Required.
   */
  to: FundingParty;
  /**
   * An optional intermediary that facilitated or processed the payment (a funding platform,
   * payment servicer or broker): `{ text }`, `{ did }`, or `{ uri }` of an existing record (read
   * and pinned by its CID).
   */
  via?: FundingParty | undefined;
  /**
   * What the payment is: `donation` (a gift from the sender), `match` (funds a matching pool
   * allocated on the strength of other gifts) or `grant` (funds awarded through a selection
   * process). Values beyond those are accepted. At most 50 characters; omit it if unknown.
   */
  type?: string | undefined;
  /**
   * The gross amount the sender paid, before fees, as a decimal number written as a string, for
   * example `"1000.50"`. At most 50 characters; stored exactly as written. A JavaScript number is
   * rejected. Requires `currency`; omit it when unknown and set `netAmount` instead.
   */
  amount?: string | undefined;
  /**
   * The currency of `amount`: an ISO 4217 code for fiat (for example `EUR`) or a token ticker for
   * a digital asset (for example `USDC`). At most 10 characters. Required whenever `amount` is set.
   */
  currency?: string | undefined;
  /**
   * What the recipient received after fees and conversion, as a decimal number written as a string
   * in `netCurrency`. At most 50 characters; stored exactly as written. Requires `netCurrency`.
   */
  netAmount?: string | undefined;
  /**
   * The currency of `netAmount`: an ISO 4217 code for fiat or a token ticker for a digital asset.
   * At most 10 characters. Required whenever `netAmount` is set.
   */
  netCurrency?: string | undefined;
  /**
   * How the sender paid: for example `onchain`, `bank_transfer`, `card`, `direct_debit`,
   * `mobile_money`, `payment_processor`, `cash` or `check`. Other values are accepted. At most 50
   * characters. Use `payment_processor` only when the underlying method is unknown.
   */
  paymentRail?: string | undefined;
  /**
   * Where `transactionId` can be looked up: the chain for an onchain payment, preferably as a
   * CAIP-2 ID (for example `eip155:1`), otherwise the processor or scheme (for example `stripe`,
   * `sepa`). At most 50 characters. Set it whenever `transactionId` is a transaction hash.
   */
  paymentNetwork?: string | undefined;
  /**
   * The ID of the sender's payment, not of a platform's later payout: a transaction hash for an
   * onchain payment, otherwise the processor's or scheme's reference. At most 256 characters.
   * Receipts are public: prefer opaque processor IDs to bank references, and note that a hash
   * reveals the sender's wallet even when `from` is omitted.
   */
  transactionId?: string | undefined;
  /**
   * The Activity, Project or Organization the funding relates to, as `{ uri }` of an existing
   * record of any type. The SDK reads it and stores a strong reference pinned to the current CID;
   * it is never modified. Omit it when the receipt is not linked to a record.
   */
  for?: ExistingRecord | undefined;
  /** Optional notes or additional context. At most 500 characters. */
  notes?: string | undefined;
  /** An ISO 8601 date-time: when the payment occurred. */
  occurredAt?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/**
 * The result of {@link createFundingReceipt}: the new receipt's URI and CID, plus the CIDs its
 * `{ uri }` parties and `for` record were pinned at.
 *
 * @remarks
 * `from`, `to` and `via` are present only when that input was `{ uri }` of an existing record, and
 * `for` only when the input had `for`. Each has `created: false`: a funding receipt creates no
 * supporting records and never modifies the records it points at.
 */
export interface CreateFundingReceiptResult extends StrongRef {
  /** The sender when `from` was `{ uri }`, pinned by its CID. */
  from?: SupportingRecordRef;
  /** The recipient when `to` was `{ uri }`, pinned by its CID. */
  to?: SupportingRecordRef;
  /** The intermediary when `via` was `{ uri }`, pinned by its CID. */
  via?: SupportingRecordRef;
  /** The funded record, when the input had `for`, pinned by its CID. */
  for?: SupportingRecordRef;
}

const amountCurrencyRule: Refinement = {
  check: (input: FundingReceiptInput) =>
    amountsHaveCurrencies({ amount: input.amount, currency: input.currency }),
  path: "currency",
  message:
    'has an amount without a currency; pass currency together with amount (the currency of amount, for example "USD" or "USDC")',
};

const netAmountCurrencyRule: Refinement = {
  check: (input: FundingReceiptInput) =>
    amountsHaveCurrencies({ netAmount: input.netAmount, netCurrency: input.netCurrency }),
  path: "netCurrency",
  message:
    'has a netAmount without a netCurrency; pass netCurrency together with netAmount (the currency of netAmount, for example "EUR" or "USDC")',
};

const fundingReceiptKind: RecordKind<FundingReceiptInput> = recordKind(
  receipt.main,
  {
    from: l.optional(fundingPartyInput),
    to: fundingPartyInput,
    via: l.optional(fundingPartyInput),
    type: optionalText,
    amount: l.optional(fundingAmount),
    currency: optionalText,
    netAmount: l.optional(fundingAmount),
    netCurrency: optionalText,
    paymentRail: optionalText,
    paymentNetwork: optionalText,
    transactionId: optionalText,
    notes: optionalText,
    occurredAt: optionalText,
  },
  {
    from: fundingPartyTransform,
    to: fundingPartyTransform,
    via: fundingPartyTransform,
  },
  {
    refinements: [amountCurrencyRule, netAmountCurrencyRule],
    references: {
      from: fundingPartyReference,
      to: fundingPartyReference,
      via: fundingPartyReference,
      for: fundingForReference,
    },
  },
);

/**
 * Creates a funding receipt (`org.hypercerts.funding.receipt`) recording a payment from a sender to
 * a recipient.
 *
 * @remarks
 * The record key is a new TID chosen by the SDK, and `createdAt` defaults to the time of the call.
 * A receipt can represent a donation, match or grant, including an anonymous donor (omit `from`),
 * an intermediary (`via`), a gross amount with its currency and a net amount with a different
 * currency, and a link to the funded Activity, Project or Organization (`for`).
 *
 * `from`, `to` and `via` each take `{ text }` free text, `{ did }` for an account, or `{ uri }` of
 * an existing record. A `{ uri }` party and `for` are strong references: the SDK reads each record
 * to pin its current CID before writing and never modifies it. Plain `{ text }` and `{ did }`
 * values are stored as given and never looked up. `amount` and `netAmount` are decimal strings,
 * stored exactly as written, and each requires its currency (`currency` for `amount`, `netCurrency`
 * for `netAmount`).
 *
 * The receipt is written in one `applyWrites` request (one record, no supporting records), or with
 * `{ repo: orgDid }` to an organization's repository through the Certified Group Service. Because
 * the record key is a new TID, calling again after {@link WriteOutcomeUnknownError} can duplicate
 * the receipt: check `attempted` first. With OAuth, the session needs `create` on
 * `org.hypercerts.funding.receipt`; in an organization (`{ repo }`), CGS checks the member's role and
 * any API key scope and refuses the whole request on a role or scope error.
 *
 * Not supported: `signatures` in the input (the SDK adds a `createdVia` when the context has a
 * `signer`), wallet links, and standalone signature proofs.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the record is created in that account's repo unless `{ repo }` is given.
 * @param input - The funding receipt. See {@link FundingReceiptInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs
 * `cgs` on the context. `{ swapCommit }`: write only if the repository's latest commit is still
 * this one.
 * @returns The new receipt's URI and CID, and the pinned references of its `{ uri }` parties and
 * `for` record when given. See {@link CreateFundingReceiptResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field (including `signatures`), `to`
 * is missing, a party is not `{ text }`, `{ did }` or `{ uri }`, a DID is invalid, `amount` or
 * `netAmount` is not a decimal string (for example a JavaScript number), `amount` has no
 * `currency`, `netAmount` has no `netCurrency`, `for` is not `{ uri }`, a `{ uri }` is not a full
 * record URI with a DID authority, or any value the lexicon does not allow. The message names the
 * field. Nothing was written.
 * @throws {@link RecordResolutionError} If a `{ uri }` party or `for` record cannot be read.
 * `reason` says whether retrying can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is
 * not 64 bytes or, for a `did:key` signer, does not verify. Nothing was written.
 * @throws {@link Error} If the client is not authenticated. Nothing was written.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the write (HTTP 4xx). Nothing was
 * written. A CGS 403 names the missing permission or API key scope.
 * @throws {@link WriteOutcomeUnknownError} If the PDS or CGS gave no usable answer. Not safe to call
 * again: a retry can create a second receipt under a new key. Check `attempted` first.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example An anonymous donation with gross and net amounts, linked to a Project
 * ```ts
 * import { createFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * // `context` comes from createSDKContext; `project` came from createProject.
 * const receipt = await createFundingReceipt(context, {
 *   to: { did: "did:plc:recipient" },
 *   type: "donation",
 *   amount: "100.00",
 *   currency: "EUR", // gross amount paid by the donor
 *   netAmount: "96.50",
 *   netCurrency: "USDC", // what the recipient received after fees and conversion
 *   paymentRail: "card",
 *   paymentNetwork: "stripe",
 *   transactionId: "pi_123",
 *   for: { uri: project.uri }, // read and pinned by its CID
 * });
 * console.log(receipt.uri, receipt.for); // { uri, cid, created: false }
 * ```
 *
 * @example A grant from a named donor through an intermediary, linked to an Activity
 * ```ts
 * import { createFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * await createFundingReceipt(context, {
 *   from: { text: "Ananda Foundation" },
 *   to: { uri: "at://did:plc:recipient/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 *   via: { did: "did:plc:grantplatform" },
 *   type: "grant",
 *   amount: "250000",
 *   currency: "INR",
 *   paymentRail: "bank_transfer",
 *   occurredAt: "2026-06-01T10:00:00+06:00",
 *   notes: "First disbursement for the restoration programme.",
 * });
 * ```
 *
 * @example A bare string party or a number amount is rejected
 * ```ts
 * import { createFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * await createFundingReceipt(context, {
 *   // InvalidInputError: input.from must be { text: "..." }, { did: "did:..." }, or { uri } of an existing record
 *   from: "Anonymous",
 *   to: { did: "did:plc:recipient" },
 *   amount: 100, // InvalidInputError: input.amount must be a decimal number written as a string
 *   currency: "USD",
 * });
 * ```
 */
export const createFundingReceipt = creatorWithoutCreatedOf<
  FundingReceiptInput,
  CreateFundingReceiptResult
>("createFundingReceipt", fundingReceiptKind);
