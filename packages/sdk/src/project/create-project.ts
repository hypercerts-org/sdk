import type { SDKContext } from "../context.js";
import { createBuildContext } from "../internal/build-context.js";
import { RKEY_RETRY_SAFE_REASON } from "../internal/create-record.js";
import { submitCreateOnly, submitWrites } from "../internal/submit-writes.js";
import type { CreateOptions } from "../write-options.js";
import { type CreateProjectResult, type ProjectInput, prepareProject } from "./build-project.js";

const OPERATION = "createProject";

/**
 * Creates a Project (a Collection of type `project`) with its Activities in one atomic write.
 *
 * @remarks
 * Use this to publish work. An Activity on its own may not show up in other apps; they expect a
 * Project that holds its Activities.
 *
 * The input is {@link createCollection}'s without `type` and `items`, plus `activities`: each entry
 * is `{ activity, weight? }`, where `activity` is the data of a new Activity or `{ uri }` of an
 * existing one, and `weight` is kept as written.
 *
 * With `activities` omitted, one Activity is created from the Project. It copies the title,
 * `shortDescription` (and its facets), description and langs, and uses the banner as its image (a
 * file is uploaded once and reused, a `TypedBlobRef` is reused without uploading, and either is
 * skipped if over 5 MB). A missing `shortDescription`, or a
 * title too long for an Activity, throws: the SDK never shortens a value. `activities: []` also
 * throws; omit `activities` for the default Activity.
 *
 * Each `{ uri }` is read once for its CID and never changed. Everything is created in one
 * `applyWrites` request, which the PDS commits as a whole: all the records exist afterwards, or
 * none do. It holds at most 200 records, the Project and every nested Activity, location and tag
 * included, and is never split: a larger call throws before anything is read or uploaded. Create
 * some records first and pass them as `{ uri }`.
 *
 * A new tag's record key is `<category>.<key>`, so the SDK checks first that no such tag exists and
 * throws {@link RecordAlreadyExistsError} if one does; use the existing tag's `uri` instead.
 *
 * A `TypedBlobRef` in `banner`, `avatar` or a nested media field reuses a blob that must already
 * exist in the repository written to, is validated against the field's lexicon limits, and skips
 * the upload. Same-repository reuse only: no cross-repository fetch or copy is attempted, and a
 * missing blob surfaces the underlying PDS/CGS write error.
 *
 * The Project's record key is a new TID chosen by the SDK, or `options.rkey` when supplied. A
 * Project's lexicon key rule is `tid`, so a supplied key must be a valid TID; the Activities and
 * other records it creates keep their own keys. An invalid key throws `InvalidInputError` before
 * any request; a taken key throws {@link RecordAlreadyExistsError} without overwriting the existing
 * record. With a supplied `rkey`, calling again after {@link WriteOutcomeUnknownError} is safe
 * while the record at that key exists (see {@link CreateOptions}). On your own repository, a call
 * with `rkey` that creates only the Project uses `putRecord`, so the OAuth session also needs
 * `update` on `org.hypercerts.collection`.
 *
 * Order: validate input, count records, read existing records and tag keys, upload blobs, build,
 * write. Input, media-limit and read errors stop before any upload; a lexicon rule that rejects a
 * record is found at build time, after files may have uploaded. Uploaded blobs are not rolled
 * back; see {@link uploadBlob}.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client.
 * @param input - The Project and its Activities. See {@link ProjectInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the Project's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new Project's URI and CID, and what was created or reused. See
 * {@link CreateProjectResult}.
 * @throws {@link InvalidInputError} If the input is not valid (the message names the field),
 * including an empty `activities`, a `TypedBlobRef` whose MIME type or size the target field does
 * not allow, or an invalid `rkey`. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` or a new tag's key is taken. A
 * confirmed refusal writes nothing and leaves the existing record unchanged; an identical keyed
 * retry on your own repository (same content/CID) is a no-op returning the existing record instead.
 * After an uncertain CGS answer, this error can be raised after records were written: check
 * `attempted`.
 * @throws {@link RecordResolutionError} If an existing record the input points at cannot be read,
 * or the SDK cannot check whether a new record's chosen key is free. `reason` says whether retrying
 * can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link WriteRejectedError} If the PDS rejected the write. Nothing was created.
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records. `attempted` lists the new records, Project last.
 *
 * @example A Project with the default Activity
 * ```ts
 * import { createProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` comes from createSDKContext.
 * const project = await createProject(context, {
 *   title: "Phobjikha valley restoration",
 *   shortDescription: "Restoring the valley's forests and wetlands.",
 * });
 * console.log(project.uri, project.activities[0].uri);
 * ```
 *
 * @example Setting the Project's record key
 * ```ts
 * import { createProject } from "@hypercerts-org/sdk/project";
 *
 * const project = await createProject(
 *   context,
 *   { title: "Phobjikha valley restoration", shortDescription: "Restoring forests." },
 *   { rkey: "3k2a4b5c6d7ef" }, // a TID; any other key throws InvalidInputError
 * );
 * console.log(project.uri); // at://<did>/org.hypercerts.collection/3k2a4b5c6d7ef
 * ```
 *
 * @example New and existing Activities, with weights
 * ```ts
 * import { createProject } from "@hypercerts-org/sdk/project";
 *
 * await createProject(context, {
 *   title: "Phobjikha valley restoration",
 *   activities: [
 *     { activity: { title: "Reforestation", shortDescription: "Planting trees." }, weight: "2" },
 *     {
 *       activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 *       weight: "0.5",
 *     },
 *   ],
 * });
 * ```
 */
export async function createProject(
  context: SDKContext,
  input: ProjectInput,
  options?: CreateOptions,
): Promise<CreateProjectResult> {
  const build = createBuildContext(context, OPERATION, options);
  const { writes, result, createOnly } = await prepareProject(build, input, options?.rkey);
  const [only] = writes;
  const topLevel = writes[writes.length - 1];
  if (createOnly && only !== undefined && writes.length === 1) {
    await submitCreateOnly(
      build,
      only,
      options?.rkey === undefined
        ? undefined
        : { retrySafe: true, retrySafeReason: RKEY_RETRY_SAFE_REASON },
    );
  } else {
    await submitWrites(
      build,
      writes,
      options?.rkey === undefined || topLevel === undefined
        ? undefined
        : {
            retrySafe: true,
            retrySafeReason: RKEY_RETRY_SAFE_REASON,
            suppliedKey: topLevel,
          },
    );
  }
  return result;
}
