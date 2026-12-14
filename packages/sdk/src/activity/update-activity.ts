import { l } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as cel from "@hypercerts-org/lexicon/org/hypercerts/workscope/cel";
import type { SDKContext } from "../context.js";
import {
  compact,
  endsBeforeStart,
  nullableMedia,
  nullableRichTextFields,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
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
  planContributors,
  planWorkScope,
  summariseContributor,
  summariseWorkScope,
  type WorkScopePlan,
  workScopeValue,
} from "./create-activity.js";
import { type RightsInput, rightsKind } from "./create-rights.js";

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
   * a URL string stored as it is, or `null` to clear it.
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
   * Every entry is stored as given, including its `weight`: an entry without `weight` has none, even
   * when the Activity stored one for that contributor, and `weight` cannot be `null`. Nothing is
   * matched with the stored contributors. This differs from `items` in {@link updateCollection} and
   * `activities` in {@link updateProject}, where an omitted `weight` keeps the stored one: pass
   * every weight you want to keep.
   */
  contributors?: readonly ContributorInput[] | null | undefined;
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
 *   changed since it was read, except in a call that creates supporting records through CGS, which
 *   detects a change only with a `swapCommit` you pass.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Activity in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Activity's URI and new CID, plus any supporting records set by the call.
 *
 * @throws {@link TypeError} Invalid input, no fields to update, invalid blob size/type, more than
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
 *   creating supporting records) changed concurrently (through CGS, a call that creates supporting
 *   records detects this only with a `swapCommit` you pass). Nothing was written. Without a pinned
 *   `activity.cid`, call again to read afresh; a stale `activity.cid` fails again, so call again
 *   without it, or with the Activity's current CID.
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
 * atomic `applyWrites` guarded by `swapCommit` on the account's own PDS. Through CGS, a call that
 * creates supporting records is one `applyWrites` with no per-record check and no default
 * `swapCommit`: pass `swapCommit` ({@link WriteOptions}) to guard it.
 *
 * A `Blob`/`File` `image` and the files of new supporting records (for example a new location's
 * `{ blob }`) are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. The Activity is read first, and read again when the call uploads blobs or has
 * other records to read or create (a `{ uri }` reference, a new location, rights, contributor or
 * work-scope tag); a call with none of those, for example one that only changes the title, reads
 * once. `activity.cid` is checked on every read, so a change that lands during the uploads fails
 * after the blobs are uploaded. Without it, the fields you did not pass are taken from the last
 * read, and the check on the Activity itself fails only if it changes after that read. When the
 * call creates records in the account's own repository, the one atomic write is also guarded by the
 * repository's latest commit, so any write to the repository since then fails it with
 * `InvalidSwap`, even when the Activity is unchanged. Through CGS, a call that creates records has
 * no such check unless you pass `swapCommit`: a change to the Activity after the SDK's last read is
 * overwritten.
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
 */
export async function updateActivity(
  context: SDKContext,
  input: UpdateActivityInput,
  options?: WriteOptions,
): Promise<UpdateActivityResult> {
  return runRecordPatch(context, ACTIVITY_PATCH_SPEC, input, options, (build, parsed) => {
    assertDatesInOrder(build.operation, parsed, parsed, parsed.activity.uri);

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
    const contributorPlans = patch.planWhenSet(parsed.contributors, (value) =>
      planContributors(build, value, "input."),
    );

    const contributorSlots = (contributorPlans ?? [])
      .flatMap(({ identity, details }) => (details ? [identity, details] : [identity]))
      .filter((slot) => slot.choice.kind !== "inline");

    return {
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
        assertDatesInOrder(build.operation, parsed, scalars, parsed.activity.uri);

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
        const contributors = patchedContributors(
          parsed.contributors,
          current.contributors,
          contributorPlans,
          refOf,
          skipSlots,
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
          contributors: contributorPlans?.map((c) => summariseContributor(c, created, refOf)),
          description: descriptionSlot && recordRef(descriptionSlot, created, refOf),
        }),
      }),
    };
  });
}

// Fails when `result`, the dates the updated Activity would have, has an endDate before its
// startDate. The message says which date the caller gave and which one the Activity already has,
// because the stored one can be the cause.
function assertDatesInOrder(
  operation: string,
  given: {
    readonly startDate?: string | null | undefined;
    readonly endDate?: string | null | undefined;
  },
  result: { readonly startDate?: unknown; readonly endDate?: unknown },
  uri: string,
): void {
  const { startDate, endDate } = result;
  if (typeof startDate !== "string" || typeof endDate !== "string") return;
  if (!endsBeforeStart({ startDate, endDate })) return;

  const givenStart = typeof given.startDate === "string";
  const givenEnd = typeof given.endDate === "string";
  if (givenStart && givenEnd) {
    throw new TypeError(
      `${operation}: input.endDate (${endDate}) is before input.startDate (${startDate}). Pass an endDate that is not before the startDate, or null to clear it. Nothing was sent.`,
    );
  }
  if (givenEnd) {
    throw new TypeError(
      `${operation}: input.endDate (${endDate}) is before the startDate already stored on the Activity ${uri} (${startDate}). Pass an endDate that is not before it, or also pass input.startDate (or null to clear it). No record was written.`,
    );
  }
  if (givenStart) {
    throw new TypeError(
      `${operation}: input.startDate (${startDate}) is after the endDate already stored on the Activity ${uri} (${endDate}). Pass a startDate that is not after it, or also pass input.endDate (or null to clear it). No record was written.`,
    );
  }
  throw new TypeError(
    `${operation}: the Activity ${uri} already stores an endDate (${endDate}) before its startDate (${startDate}). Pass input.startDate or input.endDate to correct it, or null to clear one. No record was written.`,
  );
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

// The `contributors` of the updated record: `null` removes them, `undefined` keeps them, and a new
// list is built from its plans. Before the uploads (`skipSlots`) only the inline parts can be
// built, as a preview to validate.
function patchedContributors(
  input: unknown,
  current: activity.Main["contributors"],
  plans: readonly ContributorPlan[] | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
) {
  if (input === null) return undefined;
  if (input === undefined || plans === undefined) return current;
  if (skipSlots) return previewInlineContributors(plans);
  if (plans.length === 0) return [];
  return refOf ? plans.map((plan) => contributorEntry(plan, refOf)) : current;
}

function previewInlineContributors(
  plans: readonly {
    readonly identity: { readonly choice: { readonly kind: string; readonly value?: string } };
    readonly details:
      | { readonly choice: { readonly kind: string; readonly value?: string } }
      | undefined;
    readonly weight: string | undefined;
  }[],
): NonNullable<activity.Main["contributors"]> {
  const out: NonNullable<activity.Main["contributors"]> = [];
  for (const plan of plans) {
    const inlineIdentity =
      plan.identity.choice.kind === "inline" ? plan.identity.choice.value : undefined;
    const inlineDetails =
      plan.details?.choice.kind === "inline" ? plan.details.choice.value : undefined;
    if (inlineIdentity === undefined && inlineDetails === undefined) continue;
    out.push(
      compact({
        contributorIdentity: activity.contributorIdentity.build({
          identity: inlineIdentity ?? "preview",
        }),
        contributionDetails:
          inlineDetails === undefined
            ? undefined
            : activity.contributorRole.build({ role: inlineDetails }),
        contributionWeight: plan.weight,
      }),
    );
  }
  return out;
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
    contributors: l.optional(l.nullable(l.array(contributorShape))),
  },
});
