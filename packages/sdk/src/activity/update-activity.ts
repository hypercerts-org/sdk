import { l } from "@atproto/lex";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as cel from "@hypercerts-org/lexicon/org/hypercerts/workscope/cel";
import type { SDKContext } from "../context.js";
import {
  assertDatesInOrder,
  compact,
  nullableMedia,
  nullableRichTextFields,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
  strictObject,
} from "../internal/input.js";
import {
  type LeafletDocument,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import { type MediaPatch, resolvePatchedMedia } from "../internal/media.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  type ReferenceOf,
  recordRef,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import type { WorkScopeTagEntryResult } from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";
import {
  type CelWorkScopeInput,
  type ContributorInput,
  type ContributorPlan,
  type ContributorResult,
  contributorEntry,
  contributorShape,
  planContributor,
  planWorkScope,
  summariseContributor,
  summariseWorkScope,
  type WorkScopePlan,
  workScopeValue,
} from "./create-activity.js";
import { type RightsInput, rightsKind } from "./create-rights.js";

/** A contributor copied from the version identified by `activity.cid` in {@link updateActivity}. */
export interface KeepContributor {
  /** Zero-based index in the saved array. Each index can be kept at most once. */
  keep: number;
}

/**
 * The fields to change on an existing `org.hypercerts.claim.activity` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including non-plain `description`,
 * structured CEL `workScope`, `rights`, `locations`, `contributors`, `createdAt` and any extra
 * fields on the stored record); `null` removes an optional field.
 *
 * When `shortDescription` changes and `shortDescriptionFacets` is omitted, any existing
 * `shortDescriptionFacets` are removed so stale byte offsets are not left behind.
 */
export interface UpdateActivityInput {
  /**
   * The Activity to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }` rather
   * than the full result of {@link createActivity}.
   */
  activity: RecordTarget;
  /** The new display title (at most 256 characters). Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /**
   * The new summary (at most 3000 characters and 300 graphemes). Required on the record, so cannot
   * be `null`.
   */
  shortDescription?: string | undefined;
  /**
   * Rich-text annotations of `shortDescription`, or `null` to clear them. Omitted when
   * `shortDescription` changes: existing facets are cleared automatically.
   * Given without `shortDescription`, the facets point into the stored summary, so the update fails
   * with `InvalidSwap` if the summary changed during the uploads.
   */
  shortDescriptionFacets?: activity.Main["shortDescriptionFacets"] | null | undefined;
  /**
   * A new long description (plain text, a {@link LeafletDocument}, or `{ uri }` of an existing
   * record of any type), or `null` to clear it.
   */
  description?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /**
   * A new image: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref, for example `otherActivity.image.image`), a URL string stored as it is, or
   * `null` to clear it.
   */
  image?: MediaPatch;
  /**
   * A new work scope (free-form string or structured {@link CelWorkScopeInput}), or `null` to clear
   * it.
   */
  workScope?: string | CelWorkScopeInput | null | undefined;
  /** An ISO 8601 date-time (when the work began), or `null` to clear it. */
  startDate?: string | null | undefined;
  /**
   * An ISO 8601 date-time (when the work ended, not before the resulting `startDate`), or `null` to
   * clear it.
   */
  endDate?: string | null | undefined;
  /** A new rights record, `{ uri }` of an existing rights record, or `null` to clear it. */
  rights?: RightsInput | ExistingRecord | null | undefined;
  /**
   * Replacement locations (at most 1000, each a new location or `{ uri }` of an existing one), or
   * `null` to clear `locations`. `[]` stores an empty list; only `null` removes the field.
   */
  locations?: readonly (LocationInput | ExistingRecord)[] | null | undefined;
  /**
   * Replacement contributors (see {@link ContributorInput}), or `null` to clear `contributors`.
   * `[]` stores an empty list; only `null` removes the field.
   *
   * Pass `{ keep: i }` to copy the entire entry at index `i` of the saved Activity, including
   * its weight and pinned references, without resolving them again. Requires `activity.cid`.
   * The array sets the new order. An entry you leave out is removed. New entries are stored
   * as given, so omitting `weight` on a replacement clears the old weight.
   */
  contributors?: readonly (ContributorInput | KeepContributor)[] | null | undefined;
}

/**
 * The result of {@link updateActivity}: the updated Activity's URI and new CID, plus any
 * supporting records set by the call.
 */
export interface UpdateActivityResult extends StrongRef {
  /** Present when the call set `rights` to a new or existing rights record. */
  rights?: SupportingRecordRef;
  /** Present when the call set `workScope` to a CEL scope. */
  workScope?: { usedTags: readonly WorkScopeTagEntryResult[] };
  /** Present when the call set `locations` to an array. */
  locations?: readonly SupportingRecordRef[];
  /** Present when the call set `contributors` to an array. */
  contributors?: readonly ContributorResult[];
  /** Present when the call set `description` to `{ uri }` (`created: false`). */
  description?: SupportingRecordRef;
}

/**
 * Updates an existing `org.hypercerts.claim.activity` record in the signed-in account's repository
 * (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Activity target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read. A CGS batch creating supporting records needs an explicit
 *   `swapCommit` for this check unless it keeps contributors with `{ keep: i }`.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Activity in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Activity's URI and new CID, plus any supporting records set by the call.
 *
 * @throws {@link TypeError} Invalid input, no fields to update, a `TypedBlobRef` whose MIME type
 *   or size the field does not allow, invalid contributor indices, keeping entries without a CID, more than
 *   1,000 locations, more than 200 records in one write, `endDate` before `startDate` (including
 *   against the stored Activity's untouched date), a URI that is not an
 *   `org.hypercerts.claim.activity` record or belongs to another repository, or a resulting record
 *   that fails lexicon validation. Input, scalar and supporting-record checks run before `image`
 *   upload; nothing is written.
 * @throws {@link RecordResolutionError} The Activity, a referenced `{ uri }` record or a repository
 *   cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot read the
 *   repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the
 *   stored Activity is not a valid `org.hypercerts.claim.activity` record (`reason: "invalid"`).
 *   Nothing was written. If the read that failed is the one after an upload, the uploaded blobs
 *   are not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `activity.cid` does not match or the Activity (or repo, when also
 *   creating supporting records under a commit guard) changed concurrently. Nothing was written.
 *   When retaining contributors, read the current Activity and choose indices again before retrying.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `description`, `rights`, `locations`, `workScope.usedTags` and `contributors`
 * are strong references: each record is read to pin its current CID. URL strings in `image` are
 * stored as given and never fetched.
 *
 * When no new supporting records are created, the SDK sends a single `putRecord` guarded by
 * `swapRecord` so unrelated writes to the repository do not conflict. When new supporting records
 * are created (for example a new location, rights, contributor or work-scope tag), it sends one
 * atomic `applyWrites` guarded by `swapCommit` on the account's own PDS. Through CGS, the SDK
 * adds this guard when you retain contributors. For other CGS batches, pass `swapCommit`
 * ({@link WriteOptions}) to guard the write.
 *
 * A `Blob`/`File` `image` and the files of new supporting records (for example a new location's
 * `{ blob }`) are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. A `TypedBlobRef` `image` reuses a blob that must already exist in the
 * repository written to, is validated against the field's lexicon limits before the write, and
 * skips the upload; the same-repository rule applies to nested media fields. No cross-repository
 * fetch or copy is attempted, and a missing blob surfaces the underlying PDS/CGS write error.
 * The Activity is read first, and read again when the call uploads blobs or has
 * other records to read or create (a `{ uri }` reference, a new location, rights, contributor or
 * work-scope tag); a call with none of those, for example one that only changes the title, reads
 * once. `activity.cid` is checked on every read, so a change that lands during the uploads fails
 * after the blobs are uploaded. Without it, the fields you did not pass are taken from the last
 * read, and the check on the Activity itself fails only if it changes after that read. When the
 * call creates records in the account's own repository, the one atomic write is also guarded by the
 * repository's latest commit, so any write to the repository since then fails it with
 * `InvalidSwap`, even when the Activity is unchanged. The same applies to a guarded CGS batch.
 *
 * Updating an Activity does not rewrite any Project or Collection that references its previous CID.
 *
 * @example
 * ```ts
 * import { updateActivity } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `created` came from createActivity.
 * const updated = await updateActivity(context, {
 *   activity: { uri: created.uri, cid: created.cid },
 *   title: "Reforestation — Phase 1 (revised)",
 *   endDate: "2026-10-01T00:00:00.000Z",
 * });
 * ```
 *
 * @example Keep the second contributor at the saved version and replace the rest
 * ```ts
 * import { updateActivity } from "@hypercerts-org/sdk/activity";
 *
 * await updateActivity(context, {
 *   activity: { uri: created.uri, cid: created.cid },
 *   contributors: [{ keep: 1 }, { identity: { inline: "Alice" } }],
 * });
 * ```
 *
 * @example Reusing a stored blob reference as the new image
 * ```ts
 * import { updateActivity } from "@hypercerts-org/sdk/activity";
 *
 * // `image` is a TypedBlobRef, for example `otherActivity.image.image` from a stored record.
 * await updateActivity(context, { activity: { uri: created.uri }, image });
 * ```
 */
export async function updateActivity(
  context: SDKContext,
  input: UpdateActivityInput,
  options?: WriteOptions,
): Promise<UpdateActivityResult> {
  return runRecordPatch(context, ACTIVITY_PATCH_SPEC, input, options, (build, parsed) => {
    const target = { operation: build.operation, noun: "Activity", uri: parsed.activity.uri };
    assertDatesInOrder(target, parsed, parsed);

    const descriptionSlot = planNullableLongDescription(
      build,
      "input.description",
      parsed.description,
    );
    const workScopePlan = patch.planWhenSet(parsed.workScope, (value) =>
      planWorkScope(build, value, "input."),
    );
    const rightsSlot = patch.planPatchedSlot(build, "input.rights", parsed.rights, rightsKind);
    const locationSlots = patch.planPatchedSlots(
      build,
      "input.locations",
      parsed.locations,
      locationKind,
    );
    const selected = new Set<number>();
    const contributorPlans = parsed.contributors?.map((entry, i) => {
      if (!("keep" in entry)) return planContributor(build, entry, `input.contributors[${i}]`);
      if (parsed.activity.cid === undefined) {
        throw new TypeError("updateActivity: keeping a contributor requires activity.cid.");
      }
      if (selected.has(entry.keep)) {
        throw new TypeError(`updateActivity: contributor index ${entry.keep} was selected twice.`);
      }
      selected.add(entry.keep);
      return entry;
    });
    const contributorSlots = (contributorPlans ?? [])
      .flatMap((plan) => {
        if ("keep" in plan) return [];
        return plan.details ? [plan.identity, plan.details] : [plan.identity];
      })
      .filter((slot) => slot.choice.kind !== "inline");
    let resolved: (ContributorPlan | RetainedEntry)[] | undefined;

    return {
      guardBatch: selected.size > 0,
      slots: patch.collectSlots(
        descriptionSlot,
        workScopePlan?.kind === "cel" ? workScopePlan.usedTags : undefined,
        rightsSlot,
        locationSlots,
        contributorSlots,
      ),
      media: { image: [parsed.image, "image"] as const },
      buildRecord: (current, media, _extra, refOf, skipSlots) => {
        const scalars = patch.applyNullableFields(current, parsed, SCALAR_FIELDS);
        assertDatesInOrder(target, parsed, scalars);

        const { shortDescription, shortDescriptionFacets } = patch.resolveShortDescription(
          "updateActivity",
          "Activity",
          current,
          parsed,
        );

        const workScope = patchedWorkScope(
          parsed.workScope,
          current.workScope,
          workScopePlan,
          refOf,
          skipSlots,
        );
        resolved = contributorPlans?.map((plan) => {
          if (!("keep" in plan)) return plan;
          const entry = current.contributors?.[plan.keep];
          if (!entry) {
            throw new TypeError(
              `updateActivity: no contributor at index ${plan.keep} in the saved Activity.`,
            );
          }
          return { entry, summary: summariseKept(entry) };
        });
        const contributors = patchedContributors(
          parsed.contributors,
          current.contributors,
          resolved,
          refOf,
        );

        return compact({
          ...scalars,
          title: parsed.title ?? current.title,
          shortDescription: shortDescription ?? current.shortDescription,
          shortDescriptionFacets,
          description: patchedLongDescription(
            parsed.description,
            current.description,
            descriptionSlot,
            refOf,
            skipSlots,
          ),
          image: resolvePatchedMedia(
            parsed.image,
            current.image,
            media.image as activity.Main["image"] | undefined,
            skipSlots,
          ),
          workScope,
          rights: patch.resolvePatchedSlot(
            parsed.rights,
            current.rights,
            rightsSlot,
            refOf,
            skipSlots,
          ),
          locations: patch.resolvePatchedSlots(
            parsed.locations,
            current.locations,
            locationSlots,
            refOf,
            skipSlots,
          ),
          contributors,
        }) as Omit<activity.Main, "$type">;
      },
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          rights: rightsSlot && recordRef(rightsSlot, created, refOf),
          workScope: summariseWorkScope(workScopePlan, created, refOf),
          locations: locationSlots?.map((slot) => recordRef(slot, created, refOf)),
          contributors: resolved?.map((plan) =>
            "entry" in plan ? plan.summary : summariseContributor(plan, created, refOf),
          ),
          description: descriptionSlot && recordRef(descriptionSlot, created, refOf),
        }),
      }),
    };
  });
}

const MAX_LOCATIONS = 1000;
const SCALAR_FIELDS = ["langs", "startDate", "endDate"] as const;

// The `workScope` of the updated record: `null` removes it, `undefined` keeps it, and a new one is
// built from its plan. Before the uploads (`skipSlots`) the tags it points at are not resolved yet,
// so the preview carries none.
function patchedWorkScope(
  input: unknown,
  current: activity.Main["workScope"],
  plan: WorkScopePlan | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
) {
  if (input === null) return undefined;
  if (input === undefined || plan === undefined) return current;
  if (plan.kind === "text") return activity.workScopeString.build({ scope: plan.scope });
  if (skipSlots) {
    return cel.main.build({
      expression: plan.expression,
      usedTags: [],
      version: plan.version,
      createdAt: plan.createdAt as l.DatetimeString,
    });
  }
  return refOf && workScopeValue(plan, refOf);
}

interface RetainedEntry {
  entry: activity.Contributor;
  summary: ContributorResult;
}

function summariseKept({
  contributorIdentity: identity,
  contributionDetails: details,
}: activity.Contributor): ContributorResult {
  const reference = (value: unknown) => {
    if (!strongRef.main.matches(value)) {
      throw new TypeError("updateActivity: unsupported stored contributor identity or role.");
    }
    return { uri: value.uri, cid: value.cid, created: false };
  };
  return compact({
    identity: activity.contributorIdentity.isTypeOf(identity)
      ? { inline: identity.identity }
      : reference(identity),
    details:
      details &&
      (activity.contributorRole.isTypeOf(details) ? { inline: details.role } : reference(details)),
  });
}

function patchedContributors(
  input: unknown,
  current: activity.Main["contributors"],
  plans: readonly (ContributorPlan | RetainedEntry)[] | undefined,
  refOf: ReferenceOf | undefined,
) {
  if (input === null) return undefined;
  if (plans === undefined) return current;
  const out: activity.Contributor[] = [];
  for (const plan of plans) {
    if ("entry" in plan) {
      out.push(plan.entry);
      continue;
    }
    if (refOf) {
      out.push(contributorEntry(plan, refOf));
      continue;
    }
    const preview = previewContributor(plan);
    if (preview) out.push(preview);
  }
  return out;
}

function previewContributor(plan: ContributorPlan) {
  // Before resolving slots, preview the inline fields so invalid values fail before uploads.
  const inlineIdentity =
    plan.identity.choice.kind === "inline" ? plan.identity.choice.value : undefined;
  const inlineDetails =
    plan.details?.choice.kind === "inline" ? plan.details.choice.value : undefined;
  if (inlineIdentity === undefined && inlineDetails === undefined) return undefined;
  return compact({
    contributorIdentity: activity.contributorIdentity.build({
      identity: inlineIdentity ?? "preview",
    }),
    contributionDetails:
      inlineDetails === undefined
        ? undefined
        : activity.contributorRole.build({ role: inlineDetails }),
    contributionWeight: plan.weight,
  });
}

const ACTIVITY_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateActivity",
  schema: activity.main,
  noun: "Activity",
  targetField: "activity",
  required: ["title", "shortDescription"],
  fields: {
    title: optionalText,
    shortDescription: optionalText,
    ...nullableRichTextFields,
    image: nullableMedia,
    workScope: nullableUnknown,
    startDate: nullableText,
    endDate: nullableText,
    rights: nullableUnknown,
    locations: nullableUnknownArray(MAX_LOCATIONS),
    contributors: l.optional(
      l.nullable(
        l.array(l.union([strictObject({ keep: l.integer({ minimum: 0 }) }), contributorShape])),
      ),
    ),
  },
});
