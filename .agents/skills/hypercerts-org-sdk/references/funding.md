# Funding domain (`@hypercerts-org/sdk/funding`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling; see [org-writes.md](org-writes.md) for `{ repo: orgDid }` writes through the Certified Group Service. Every example assumes `context` from `createSDKContext`.

Three operations cover `org.hypercerts.funding.receipt`: `createFundingReceipt` records a payment, `updateFundingReceipt` changes it in place under the same URI (for example adding the final net amount after payout), and `deleteFundingReceipt` removes it.

| Operation | Record | Result |
| - | - | - |
| `createFundingReceipt` | creates `org.hypercerts.funding.receipt` | `{ uri, cid, from?, to?, via?, for? }` |
| `updateFundingReceipt` | updates `org.hypercerts.funding.receipt` | `{ uri, cid, from?, to?, via?, for? }` |
| `deleteFundingReceipt` | deletes `org.hypercerts.funding.receipt` | `void` |

The result references appear only when the input used `{ uri }` of an existing record (and `for` only when set); each is `{ uri, cid, created: false }`.

## Parties: `from`, `to`, `via`

A party is one of three explicit shapes, never a bare string:

| Input | Stored as | Read before writing? |
| - | - | - |
| `{ text: "Ananda Foundation" }` | `org.hypercerts.funding.receipt#text` | No; stored as given, never looked up |
| `{ did: "did:plc:abc123" }` | `app.certified.defs#did` | No; stored as given, never looked up |
| `{ uri: "at://<did>/<collection>/<rkey>" }` | `com.atproto.repo.strongRef` with `$type` | **Yes**: the record is read and pinned by its current CID; an unreadable record stops the call |

`from` is optional: omit it for an anonymous donor. It can be added later by `updateFundingReceipt`; removing it later only hides the name from the current version, and an onchain `transactionId` still reveals the sending wallet. `to` is required. `via` is an optional intermediary (funding platform, payment servicer, broker).

## createFundingReceipt

```ts
import { createFundingReceipt } from "@hypercerts-org/sdk/funding";

const receipt = await createFundingReceipt(context, {
  from: { text: "Ananda Foundation" }, // omit for an anonymous donor
  to: { did: "did:plc:recipient" },
  via: { did: "did:plc:grantplatform" },
  type: "grant", // donation | match | grant; other values are accepted
  amount: "1000.00", // gross amount paid, a decimal string
  currency: "EUR",
  netAmount: "960.00", // what arrived after fees and conversion
  netCurrency: "USDC",
  paymentRail: "card",
  paymentNetwork: "stripe",
  transactionId: "pi_123",
  for: { uri: "at://did:plc:issued/org.hypercerts.collection/3k2a4b5c6d7e8" }, // read and pinned
  notes: "First disbursement",
  occurredAt: "2026-06-12T09:30:00+06:00",
});
receipt.uri; // the new receipt
receipt.for; // { uri, cid, created: false }
```

- `for` is `{ uri }` of an existing record of any type (the funded Activity, Project or Organization). It is a strong reference: read first, pinned by its current CID, never modified. In the stored record it is `{ uri, cid }` (no `$type`). A bare string throws `InvalidInputError`.
- `amount` and `netAmount` are numeric strings (for example `"1000.50"`), stored exactly as written. JavaScript numbers (`1000`), `"1,000"` and `"1e3"` throw `InvalidInputError`.
- Each amount needs its currency: `amount` requires `currency`; `netAmount` requires `netCurrency`. Setting one without the other throws `InvalidInputError` before anything is read or written.
- `type` and `paymentRail` have known values but accept others (`donation`, `match`, `grant`; `onchain`, `bank_transfer`, `card`, `direct_debit`, `mobile_money`, `payment_processor`, `cash`, `check`).
- `createdAt` defaults to the time of the call. `signatures` is not accepted as input; a `signer` on the context adds the `createdVia` signature for you.
- Writes one record to the signed-in account's repo, or to an organization's with `{ repo: orgDid }`. Not safe to repeat after `WriteOutcomeUnknownError`: a retry creates a second receipt under a new key, so check `attempted` first.

### `FundingReceiptInput`

| Field | Type | Notes |
| - | - | - |
| `to` | `FundingParty` | Required. `{ text }`, `{ did }` or `{ uri }` of an existing record. |
| `from` | `FundingParty` | Optional. Omit for an anonymous donor. |
| `via` | `FundingParty` | Optional intermediary. |
| `type` | `string` | Optional. `donation`, `match`, `grant` (others allowed), ≤ 50 chars. |
| `amount` | `string` | Optional gross amount, decimal string, ≤ 50 chars. Requires `currency`. |
| `currency` | `string` | Optional; required with `amount`. ISO 4217 code or token ticker, ≤ 10 chars. |
| `netAmount` | `string` | Optional net amount after fees/conversion, decimal string, ≤ 50 chars. Requires `netCurrency`. |
| `netCurrency` | `string` | Optional; required with `netAmount`. ISO 4217 code or token ticker, ≤ 10 chars. |
| `paymentRail` | `string` | Optional; `onchain`, `bank_transfer`, `card`, `direct_debit`, `mobile_money`, `payment_processor`, `cash`, `check` (others allowed), ≤ 50 chars. |
| `paymentNetwork` | `string` | Optional; chain CAIP-2 ID or processor/scheme, ≤ 50 chars. |
| `transactionId` | `string` | Optional sender payment ID or transaction hash, ≤ 256 chars. |
| `for` | `{ uri }` | Optional strong reference to the funded Activity, Project or Organization. Read and pinned. |
| `notes` | `string` | Optional, ≤ 500 chars. |
| `occurredAt` | `string` | Optional ISO 8601 date-time when the payment occurred. |
| `createdAt` | `string` | Optional ISO 8601 date-time; defaults to the time of the call. |

## updateFundingReceipt

Updates an existing receipt in place under the **same record URI**. Omitted fields keep their value; `null` clears an optional field; `to` cannot be `null`. Adding the final net amount after payout:

```ts
import { updateFundingReceipt } from "@hypercerts-org/sdk/funding";

const updated = await updateFundingReceipt(context, {
  receipt: { uri: created.uri, cid: created.cid }, // `cid` optional: a stale one fails with InvalidSwap
  netAmount: "145.20",
  netCurrency: "EUR",
});
updated.uri === created.uri; // true, same record URI
updated.cid !== created.cid; // true, new version
```

- At least one field besides `receipt`. `receipt` is `{ uri, cid? }`, not the whole create result (`InvalidInputError`).
- `from`, `to`, `via`: a party or `null` to clear (`to` cannot be `null`). `from: { did: "..." }` can name a donor on a receipt created anonymously. `{ uri }` parties and `for` are read and pinned at their current CID.
- `type`, `amount`, `currency`, `netAmount`, `netCurrency`, `paymentRail`, `paymentNetwork`, `transactionId`, `notes`, `occurredAt`: value or `null` to clear. `amount` and `netAmount` keep the decimal-string rule.
- If the call touches an amount or currency and the resulting receipt would have `amount` without `currency` or `netAmount` without `netCurrency`, it throws `InvalidInputError`. Pass the currency, or clear the amount with `null`.
- `createdAt` and unknown fields on the stored record are preserved.
- The old `createdVia` signature is removed and, with a `signer` on the context, the new version is signed before its CID is computed. Other signature entries are kept.
- Sends one `putRecord` guarded by `swapRecord`. A stale `receipt.cid` fails with `WriteRejectedError` (`code: "InvalidSwap"`); call again with the current CID or none. Through `{ repo }`, it is the same `putRecord`; a member without permission gets `WriteRejectedError` 403.
- Not safe to repeat after `WriteOutcomeUnknownError`: a repeat reads the receipt again and applies the patch again. Check `attempted` first.

### `UpdateFundingReceiptInput`

| Field | Type | Notes |
| - | - | - |
| `receipt` | `{ uri, cid? }` | Required. `at://<did>/org.hypercerts.funding.receipt/<rkey>` in the written repo. |
| `from`, `via` | `FundingParty \| null` | Optional. `null` clears the field. |
| `to` | `FundingParty` | Optional; cannot be `null`. |
| `type`, `paymentRail`, `paymentNetwork`, `transactionId`, `notes` | `string \| null` | Optional. |
| `amount`, `netAmount` | `string \| null` | Optional decimal strings; each must keep its currency on the resulting receipt. |
| `currency`, `netCurrency` | `string \| null` | Optional. |
| `for` | `{ uri } \| null` | Optional. Read and pinned, or `null` to clear. |
| `occurredAt` | `string \| null` | Optional ISO 8601 date-time. |

## deleteFundingReceipt

```ts
import { deleteFundingReceipt } from "@hypercerts-org/sdk/funding";

await deleteFundingReceipt(context, { receipt: { uri: created.uri, cid: created.cid } }); // `cid` optional
```

- Deletes only the receipt record; Activities, Projects, Organizations and other pointed-at records are untouched.
- With `receipt.cid`, the PDS deletes only if the receipt still has that CID (`swapRecord`), failing with `InvalidSwap` otherwise. Without `cid`, it deletes whatever version is stored.
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`. Works for your own repo and an organization's with `{ repo: orgDid }`; in an organization, deleting another member's receipt needs the `admin` role (CGS 403 otherwise).
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole create or update result: `{ receipt: created }` throws `InvalidInputError` when it has `from`, `to`, `via` or `for` refs.

## Pitfalls

- `from: "Anonymous"`, `to: "did:plc:..."` or `for: "at://..."` throw `InvalidInputError`. Parties use `{ text }`, `{ did }` or `{ uri }`; `for` uses `{ uri }`.
- `amount: 100` and `netAmount: 9.5` throw. Pass strings.
- Setting `amount` without `currency`, or `netAmount` without `netCurrency`, throws `InvalidInputError` on create and update.
- `updateFundingReceipt` with `to: null` throws; `to` is required on the record.
- `deleteFundingReceipt` takes `receipt: { uri, cid? }`, not the whole create or update result.
- Not supported: `signatures` as input, wallet links, standalone signature proofs, and importing grants from external tools.
