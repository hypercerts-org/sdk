import { type DidString, isDidString, l } from "@atproto/lex";
import * as certifiedDefs from "@hypercerts-org/lexicon/app/certified/defs";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import * as receipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import { InvalidInputError } from "../errors.js";
import type { BuildContext } from "../internal/build-context.js";
import { decimalString } from "../internal/input.js";
import type { FieldTransform, ReferenceField } from "../internal/record-kind.js";
import {
  type ExistingRecord,
  isExistingRecord,
  isInputObject,
  type ReferenceOf,
  type Slot,
  toExistingSlot,
} from "../internal/slots.js";

/**
 * A party of a funding receipt: its sender (`from`), recipient (`to`) or intermediary (`via`).
 *
 * @remarks
 * - `{ text }` is free text such as a name or wallet address, stored as the lexicon's
 *   `org.hypercerts.funding.receipt#text` value. At most 2048 characters.
 * - `{ did }` is an account DID, stored as `app.certified.defs#did` and never looked up.
 * - `{ uri }` is `{ uri }` of an existing record of any type. The SDK reads it and stores a strong
 *   reference pinned to its current CID; it is never modified.
 */
export type FundingParty =
  | {
      /** Free text, stored as `org.hypercerts.funding.receipt#text`. At most 2048 characters. */
      text: string;
    }
  | {
      /** An account DID, stored as `app.certified.defs#did` and never looked up. */
      did: string;
    }
  | ExistingRecord;

/** A party value as stored in the record. */
export type FundingPartyValue = NonNullable<receipt.Main["to"]>;

const isFundingParty = (value: unknown): value is FundingParty => {
  if (!isInputObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const record = value as Record<string, unknown>;
  const [key] = keys;
  if (key === "text") return typeof record.text === "string" && record.text.length <= 2048;
  if (key === "did") return typeof record.did === "string" && isDidString(record.did);
  if (key === "uri") return typeof record.uri === "string";
  return false;
};

/** Input schema of a party union: `{ text }`, `{ did }` or `{ uri }` of an existing record. */
export const fundingPartyInput = l.custom<FundingParty>(
  isFundingParty,
  'must be { text: "..." } for free text (at most 2048 characters), { did: "did:..." } for an account DID, or { uri: "at://<did>/<collection>/<rkey>" } of an existing record',
);

/** The lexicon's `maxLength` for a funding receipt amount. */
export const FUNDING_AMOUNT_MAX_LENGTH = 50;

/** A funding amount: a decimal string of at most 50 characters, kept as written. */
export const fundingAmount = l.refine(decimalString, {
  check: (value: string) => value.length <= FUNDING_AMOUNT_MAX_LENGTH,
  message: `must be at most ${FUNDING_AMOUNT_MAX_LENGTH} characters`,
});

/** The stored lexicon value of a text or DID party. */
export function partyValue(party: Exclude<FundingParty, ExistingRecord>): FundingPartyValue {
  if ("text" in party) return receipt.text.build({ value: party.text }) as FundingPartyValue;
  return certifiedDefs.did.build({ did: party.did as DidString }) as FundingPartyValue;
}

/**
 * The `recordKind` transform of a party: a `{ text }` or `{ did }` becomes its typed lexicon value,
 * and a `{ uri }` arrives here already replaced by its typed strong reference.
 */
export const fundingPartyTransform: FieldTransform = (_build, _field, value) => {
  const party = value as FundingParty | FundingPartyValue;
  if ("$type" in party) return Promise.resolve(party);
  return Promise.resolve(partyValue(party as Exclude<FundingParty, ExistingRecord>));
};

/** A party that holds an existing record: only `{ uri }` is a reference, stored with its `$type`. */
export const fundingPartyReference: ReferenceField = {
  kind: undefined,
  many: false,
  when: isExistingRecord,
  typed: true,
};

/** The `for` field's reference: a plain strong reference to an Activity, Project or Organization. */
export const fundingForReference: ReferenceField = { kind: undefined, many: false };

/** Plans the slot of a party only when it is `{ uri }`; text, DID, omitted and `null` need no read. */
export function planPartySlot(
  build: BuildContext,
  field: string,
  value: FundingParty | null | undefined,
): Slot | undefined {
  if (value === undefined || value === null || !isExistingRecord(value)) return undefined;
  return toExistingSlot(build, field, value);
}

/**
 * Resolves a nullable patched party field for the pre-read validation preview (`skipSlots: true`,
 * keeping the stored value for `{ uri }`) and for the final record build (`skipSlots: false`).
 */
export function patchedParty(
  input: FundingParty | null | undefined,
  current: FundingPartyValue | undefined,
  slot: Slot | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
): FundingPartyValue | undefined {
  if (input === undefined) return current;
  if (input === null) return undefined;
  if (isExistingRecord(input)) {
    if (skipSlots) return current;
    if (slot === undefined || refOf === undefined) {
      throw new Error(
        "updateFundingReceipt: no prepared reference was found for a party { uri }. This is a bug in the SDK.",
      );
    }
    return strongRef.main.build(refOf(slot)) as FundingPartyValue;
  }
  return partyValue(input);
}

/** Whether `record` has every currency its gross or net amount needs. */
export function amountsHaveCurrencies(record: {
  readonly amount?: string | undefined;
  readonly currency?: string | undefined;
  readonly netAmount?: string | undefined;
  readonly netCurrency?: string | undefined;
}): boolean {
  return (
    (record.amount === undefined || record.currency !== undefined) &&
    (record.netAmount === undefined || record.netCurrency !== undefined)
  );
}

/** Refuses an updated receipt whose amount or netAmount would have no matching currency. */
export function assertUpdatedAmountCurrencies(
  operation: string,
  record: {
    readonly amount?: string | undefined;
    readonly currency?: string | undefined;
    readonly netAmount?: string | undefined;
    readonly netCurrency?: string | undefined;
  },
): void {
  if (record.amount !== undefined && record.currency === undefined) {
    throw new InvalidInputError(
      `${operation}: the updated funding receipt would have an amount (${record.amount}) without a currency. Pass currency together with amount (the currency of amount, for example "USD" or "USDC"), or clear amount with null. No record was written.`,
    );
  }
  if (record.netAmount !== undefined && record.netCurrency === undefined) {
    throw new InvalidInputError(
      `${operation}: the updated funding receipt would have a netAmount (${record.netAmount}) without a netCurrency. Pass netCurrency together with netAmount (the currency of netAmount, for example "EUR" or "USDC"), or clear netAmount with null. No record was written.`,
    );
  }
}
