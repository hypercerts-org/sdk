import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import { RecordResolutionError } from "../errors.js";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";
import { readRecord } from "../internal/resolve-record-ref.js";
import { assertIsProject } from "./assert-is-project.js";

const OPERATION = "deleteProject";

/** The input of {@link deleteProject}: the Project (`org.hypercerts.collection` with `type: "project"`) to delete. */
export interface DeleteProjectInput {
  /**
   * The project record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateProjectResult} object from {@link createProject}, which carries extra fields and
   * is rejected with `InvalidInputError`).
   */
  project: RecordTarget;
}

async function ensureProject(
  build: { readonly context: SDKContext },
  { uri }: { uri: string },
): Promise<"delete" | "absent"> {
  let stored: Awaited<ReturnType<typeof readRecord>>;
  try {
    stored = await readRecord(build.context, uri, OPERATION);
  } catch (error) {
    if (
      error instanceof RecordResolutionError &&
      error.reason === "not_found" &&
      error.target === uri
    ) {
      return "absent";
    }
    throw error;
  }
  assertIsProject(OPERATION, "input.project", uri, stored.value.type, {
    verb: "delete",
    operation: "deleteCollection",
  });
  return "delete";
}

/**
 * Deletes a Project (an `org.hypercerts.collection` record with `type: "project"`) from the
 * repository written to.
 *
 * @remarks
 * Reads the collection first to confirm its `type` is `"project"`; a collection of another type
 * (such as favorites or a portfolio) is refused with an `InvalidInputError` and left untouched. Use
 * `deleteCollection` from `@hypercerts-org/sdk/collection` to delete any collection. Without
 * `project.cid`, that pre-read is not atomic with the delete (a concurrent edit changing `type` in
 * between is only blocked when `cid` is given).
 *
 * Deletes only the Project record itself. Activities, locations, tags, updates and other records
 * referenced by or pointing at the Project are left untouched.
 *
 * With `project.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds: if the pre-read gets `RecordNotFound` the call
 * returns without sending a delete (and on CGS without requesting a service-auth token); if the
 * record disappears between the pre-read and the delete, that counts as done too. Calling again
 * after {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete`
 * permission on `org.hypercerts.collection`; in an organization (`{ repo }`), deleting a record
 * created by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The project record to delete. See {@link DeleteProjectInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `project.uri` is not an `org.hypercerts.collection` URI in
 * the repository written to, points at a Collection whose `type` is not `"project"`, `project.cid`
 * is not a valid CID, or `input` or `input.project` has unknown fields (such as passing a full
 * {@link CreateProjectResult}). Nothing was deleted.
 * @throws {@link RecordResolutionError} If the record or its PDS could not be read before
 * checking its `type` (other than `RecordNotFound` on the record itself, which succeeds as a
 * no-op). `reason` says whether retrying can help (`"unavailable"`) or not. Nothing was deleted.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 * `"InvalidSwap"` when `cid` no longer matches or the repository is no longer at the `swapCommit`
 * you passed. Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` comes from createSDKContext; `created` came from createProject.
 * await deleteProject(context, { project: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Refusing a non-project Collection
 * ```ts
 * import { deleteProject } from "@hypercerts-org/sdk/project";
 *
 * // Throws InvalidInputError when the collection's type is not "project" (use deleteCollection instead):
 * await deleteProject(context, { project: { uri: favoritesUri } });
 * ```
 */
export const deleteProject = deleterOf<DeleteProjectInput>(
  OPERATION,
  collection.main.$type,
  "project",
  { beforeDelete: ensureProject },
);
