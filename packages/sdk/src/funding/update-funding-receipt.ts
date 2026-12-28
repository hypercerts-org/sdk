import { l } from "@atproto/lex";
import * as receipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import type { SDKContext } from "../context.js";
import { compact, nullableText, nullableUnknown } from "../internal/input.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  recordRef,
  type SupportingRecordRef,
  toExistingSlot,
} from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import {
  assertUpdatedAmountCurrencies,
  type FundingParty,
  fundingAmount,
  fundingPartyInput,
  patchedParty,
  planPartySlot,
} from "./shared.js";

/**
 * The fields to change on an existing `org.hypercerts.funding.receipt` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values, including `createdAt` and any extra
 * fields on the stored record; `null` removes an optional field. `to` is required on the record, so
 * it cannot be `null`. A receipt is updated in place under the same record key and URI, so
 * references by URI keep resolving, and the old `createdVia` signature is replaced.
 */
export interface UpdateFundingReceiptInput {
  /**
   * The funding receipt to update: `{ uri, cid? }`. Pass
   * `{ uri: created.uri, cid: created.cid }` rather than the full result of
   * {@link createFundingReceipt}.
   */
  receipt: RecordTarget;
  /**
   * The new sender (a {@link FundingParty}: `{ text }`, `{ did }`, or `{ uri }` of an existing
   * record), or `null` to remove it. Adding a sender later names a previously anonymous donor;
   * removing it only hides the name from the current version, and an onchain `transactionId` still
   * reveals the sending wallet.
   */
  from?: FundingParty | null | undefined;
  /** The new recipient (a {@link FundingParty}). Required on the record, so cannot be `null`. */
  to?: FundingParty | undefined;
  /**
   * The new intermediary (a {@link FundingParty}: `{ text }`, `{ did }`, or `{ uri }` of an existing
   * record), or `null` to remove it.
   */
  via?: FundingParty | null | undefined;
  /**
   * The kind of payment, for example `donation`, `match` or `grant`; other values are accepted. At
   * most 50 characters, or `null` to clear it.
   */
  type?: string | null | undefined;
  /**
   * The new gross amount paid, as a decimal number written as a string (for example `"1000.50"`),
   * or `null` to clear it. At most 50 characters. Requires a currency on the receipt: together with
   * this call's `currency`, or the one the record already has.
   */
  amount?: string | null | undefined;
  /** The currency of `amount` (at most 10 characters), or `null` to clear it. */
  currency?: string | null | undefined;
  /**
   * The final amount the recipient received after fees and conversion, as a decimal number written
   * as a string in `netCurrency`, or `null` to clear it. At most 50 characters. Requires a
   * `netCurrency` on the receipt.
   */
  netAmount?: string | null | undefined;
  /** The currency of `netAmount` (at most 10 characters), or `null` to clear it. */
  netCurrency?: string | null | undefined;
  /** How the sender paid (at most 50 characters), or `null` to clear it. */
  paymentRail?: string | null | undefined;
  /** Where `transactionId` can be looked up (at most 50 characters), or `null` to clear it. */
  paymentNetwork?: string | null | undefined;
  /** The sender's payment ID (at most 256 characters), or `null` to clear it. */
  transactionId?: string | null | undefined;
  /**
   * The Activity, Project or Organization the funding relates to, as `{ uri }` of an existing
   * record (read and pinned by its CID), or `null` to clear it.
   */
  for?: ExistingRecord | null | undefined;
  /** Notes or additional context (at most 500 characters), or `null` to clear them. */
  notes?: string | null | undefined;
  /** An ISO 8601 date-time: when the payment occurred, or `null` to clear it. */
  occurredAt?: string | null | undefined;
}

/**
 * The result of {@link updateFundingReceipt}: the updated receipt's URI and new CID, plus any
 * `{ uri }` party or `{ uri }` `for` reference set by the call.
 *
 * @remarks
 * `from`, `to` and `via` are present only when the call set that field to `{ uri }` of an existing
 * record, and `for` only when the call set `for`. Each has `created: false`: an update creates no
 * supporting records.
 */
export interface UpdateFundingReceiptResult extends StrongRef {
  /** Present when the call set `from` to `{ uri }`, pinned by its CID. */
  from?: SupportingRecordRef;
  /** Present when the call set `to` to `{ uri }`, pinned by its CID. */
  to?: SupportingRecordRef;
  /** Present when the call set `via` to `{ uri }`, pinned by its CID. */
  via?: SupportingRecordRef;
  /** Present when the call set `for`, pinned by its CID. */
  for?: SupportingRecordRef;
}

const SCALAR_FIELDS = [
  "type",
  "amount",
  "currency",
  "netAmount",
  "netCurrency",
  "paymentRail",
  "paymentNetwork",
  "transactionId",
  "notes",
  "occurredAt",
] as const;

const AMOUNT_FIELDS = ["amount", "currency", "netAmount", "netCurrency"] as const;

const FUNDING_RECEIPT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateFundingReceipt",
  schema: receipt.main,
  noun: "Funding receipt",
  targetField: "receipt",
  required: ["to"],
  fields: {
    from: l.optional(l.nullable(fundingPartyInput)),
    to: l.optional(fundingPartyInput),
    via: l.optional(l.nullable(fundingPartyInput)),
    type: nullableText,
    amount: l.optional(l.nullable(fundingAmount)),
    currency: nullableText,
    netAmount: l.optional(l.nullable(fundingAmount)),
    netCurrency: nullableText,
    paymentRail: nullableText,
    paymentNetwork: nullableText,
    transactionId: nullableText,
    for: nullableUnknown,
    notes: nullableText,
    occurredAt: nullableText,
  },
});

/**
 * Updates an existing `org.hypercerts.funding.receipt` record in place in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), keeping the same record URI.
 *
 * @remarks
 * Omitted fields keep their stored values, including `createdAt` and unknown fields; `null` clears
 * an optional field. `to` is required and cannot be `null`. A call that changes `amount`,
 * `currency`, `netAmount` or `netCurrency` is refused if the resulting record would have an amount
 * without its currency.
 *
 * `{ uri }` values in `from`, `to`, `via` and `for` are strong references: each record is read and
 * its current CID pinned before writing. They are never modified. The receipt's own URI does not
 * change, so references by URI keep resolving; records that pin the earlier version by strong
 * reference keep the old CID and are not updated.
 *
 * The record's `createdVia` signature is replaced: the old one is dropped and, when the context has
 * a `signer`, the updated version is signed before its new CID is computed. Other signature entries
 * are kept as they were.
 *
 * Sends one `putRecord` guarded by `swapRecord`, so only a change to this receipt fails the write.
 * `receipt.cid`, when given, is checked on every read, before and again before the write. Through
 * CGS (`{ repo }`), an update is the same `putRecord` with `swapRecord`; a member may be refused
 * with {@link WriteRejectedError} 403 or `InvalidSwap` when the role or API key scope does not
 * allow updating the record. The SDK never retries or merges.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 * `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no client.
 * @param input - The receipt target `{ uri, cid? }` and at least one field to update or clear.
 * Fails if the record changed since it was read. See {@link UpdateFundingReceiptInput}.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a receipt in an
 * organization's repository through the Certified Group Service. `{ swapCommit }`: write only if
 * the repository's latest commit is still this one.
 * @returns The receipt's URI (unchanged) and new CID, plus any `{ uri }` party or `for` reference
 * set by the call. See {@link UpdateFundingReceiptResult}.
 * @throws {@link InvalidInputError} Invalid input, no fields to update, `to` as `null`, an unknown
 * field (including `createdAt` or `signatures`), an invalid party or DID, `amount` or `netAmount`
 * not a decimal string, a resulting record with an `amount` and no `currency` (or `netAmount` and
 * no `netCurrency`), `for` not `{ uri }`, a URI that is not an `org.hypercerts.funding.receipt`
 * record in the repository written to, or a resulting record that fails lexicon validation. Nothing
 * was written.
 * @throws {@link RecordResolutionError} The receipt or a `{ uri }` party or `for` record cannot be
 * read (`reason: "not_found"`, `"invalid"`, or `"unavailable"`), or the stored receipt is not a
 * valid `org.hypercerts.funding.receipt` record (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 * could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write, including
 * `code: "InvalidSwap"` when `receipt.cid` does not match or the receipt changed concurrently, or
 * HTTP 403 when the organization member's role or API key scope does not allow the update. Nothing
 * was written. A stale `receipt.cid` fails again: call again without it, or with the receipt's
 * current CID. With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer
 * at it.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Not safe to call again
 * blindly: a repeat reads the stored receipt again and applies the patch a second time. Check
 * `attempted` first.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is
 * not 64 bytes or, for a `did:key` signer, does not verify. Nothing was written.
 * @throws {@link Error} The client is not authenticated.
 *
 * @example Add the final net amount after payout
 * ```ts
 * import { updateFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * // `context` comes from createSDKContext; `receipt` came from createFundingReceipt with a gross
 * // amount and no netAmount yet.
 * const updated = await updateFundingReceipt(context, {
 *   receipt: { uri: receipt.uri, cid: receipt.cid }, // same record URI, new CID
 *   netAmount: "145.20", // what arrived after fees and conversion
 *   netCurrency: "EUR",
 * });
 * console.log(updated.uri === receipt.uri, updated.cid); // true, new CID
 * ```
 *
 * @example Name a previously anonymous donor and clear an optional field
 * ```ts
 * import { updateFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * await updateFundingReceipt(context, {
 *   receipt: { uri: receipt.uri },
 *   from: { did: "did:plc:donor" }, // adds the sender to an anonymous receipt
 *   notes: null, // removes the notes
 * });
 * ```
 *
 * @example An amount without its currency is refused
 * ```ts
 * import { updateFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * await updateFundingReceipt(context, {
 *   receipt: { uri: receipt.uri },
 *   // InvalidInputError when the receipt has no currency; pass currency or clear amount.
 *   netAmount: "145.20",
 * });
 * ```
 */
export async function updateFundingReceipt(
  context: SDKContext,
  input: UpdateFundingReceiptInput,
  options?: WriteOptions,
): Promise<UpdateFundingReceiptResult> {
  return runRecordPatch(context, FUNDING_RECEIPT_PATCH_SPEC, input, options, (build, parsed) => {
    const fromSlot = planPartySlot(build, "input.from", parsed.from);
    const toSlot = planPartySlot(build, "input.to", parsed.to);
    const viaSlot = planPartySlot(build, "input.via", parsed.via);
    const forSlot = patch.planWhenSet(parsed.for, (value) =>
      toExistingSlot(build, "input.for", value),
    );
    const slots = patch.collectSlots(fromSlot, toSlot, viaSlot, forSlot);
    const touchesAmounts = AMOUNT_FIELDS.some((field) => parsed[field] !== undefined);

    return {
      slots,
      media: {},
      buildRecord: (current, _media, _extra, refOf, skipSlots) => {
        const next = compact({
          ...patch.applyNullableFields(current, parsed, SCALAR_FIELDS),
          from: patchedParty(parsed.from, current.from, fromSlot, refOf, skipSlots),
          to: patchedParty(parsed.to, current.to, toSlot, refOf, skipSlots),
          via: patchedParty(parsed.via, current.via, viaSlot, refOf, skipSlots),
          for: patch.resolvePatchedSlot(parsed.for, current.for, forSlot, refOf, skipSlots),
        }) as Omit<receipt.Main, "$type">;
        if (touchesAmounts) assertUpdatedAmountCurrencies(build.operation, next);
        return next;
      },
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          from: fromSlot && recordRef(fromSlot, created, refOf),
          to: toSlot && recordRef(toSlot, created, refOf),
          via: viaSlot && recordRef(viaSlot, created, refOf),
          for: forSlot && recordRef(forSlot, created, refOf),
        }),
      }),
    };
  });
}
