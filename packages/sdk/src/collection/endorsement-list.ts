import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import * as definition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import * as defs from "@hypercerts-org/lexicon/app/certified/defs";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import { isEligibleEndorsement } from "../badge/endorsement-definition.js";
import { PermissionError } from "../errors.js";
import type { BuildContext } from "../internal/build-context.js";
import { cidString, strictObject } from "../internal/input.js";
import { recordUri } from "../internal/record-target.js";
import {
  assertExpectedRecordCid,
  type ParsedRecordTarget,
  validateStoredRecord,
} from "../internal/record-update.js";
import {
  assertRecordUriOfType,
  type PdsClients,
  parseRecordUri,
  readRecord,
} from "../internal/resolve-record-ref.js";
import { readOwnCollection } from "./collection-record.js";

export const pinned = strictObject({ uri: recordUri, cid: cidString });

export async function readEndorsementList(build: BuildContext, target: ParsedRecordTarget) {
  const swapCommit = build.swapCommit ?? (await build.target.readHead());
  const { current, stored } = await readOwnCollection(build, target);
  if (current.type !== "list:endorsements")
    throw new TypeError(`${build.operation}: expected a list:endorsements collection.`);
  return { current, items: current.items ?? [], cid: stored.ref.cid, swapCommit };
}

// Verify a supplied award against its pinned definition. Do not infer eligibility from list membership.
export function endorsementReader(build: BuildContext) {
  const clients: PdsClients = new Map();
  const checked = new Map<string, string>();
  return async (target: ParsedRecordTarget) => {
    const { operation, context } = build;
    assertRecordUriOfType(
      operation,
      "award.uri",
      target.uri,
      [award.main.$type],
      "expected a badge award",
    );
    const issuer = parseRecordUri(target.uri, operation).did;
    const record = await readRecord(context, target.uri, operation, clients);
    assertExpectedRecordCid(build, "award", target.uri, record, target.cid);
    const { badge, subject } = validateStoredRecord(build, award.main, "award", record);
    const owner = parseRecordUri(badge.uri, operation);
    if (owner.did !== issuer || owner.collection !== definition.main.$type)
      throw new TypeError(`${operation}: expected the issuer's own badge definition.`);
    if (checked.get(badge.uri) !== badge.cid) {
      const stored = await readRecord(context, badge.uri, operation, clients);
      assertExpectedRecordCid(build, "badge definition", badge.uri, stored, badge.cid);
      const value = validateStoredRecord(build, definition.main, "badge definition", stored);
      if (!isEligibleEndorsement(value, issuer))
        throw new PermissionError(`${operation}: ${target.uri} is not an eligible endorsement.`);
      checked.set(badge.uri, badge.cid);
    }
    const key = defs.did.isTypeOf(subject)
      ? subject.did
      : strongRef.main.isTypeOf(subject)
        ? subject.uri
        : undefined;
    if (!key) throw new TypeError(`${operation}: unsupported award subject.`);
    return { ref: record.ref, key };
  };
}
