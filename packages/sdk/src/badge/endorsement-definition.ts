import * as definition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import { PermissionError, RecordResolutionError } from "../errors.js";
import type { BuildContext } from "../internal/build-context.js";
import { parseOwnTargetUri, readOwnRecord } from "../internal/record-update.js";
import { resolutionFailure } from "../internal/resolution.js";
import {
  clientForRepo,
  type StrongRef,
  tryParseRecordUri,
} from "../internal/resolve-record-ref.js";
import { type DefinitionPlan, planDefinition } from "./award-targets.js";

const convention = { title: "Endorsement", badgeType: "endorsement" };
const collection = definition.main.$type;

/** Whether the issuer can use this definition under the Endorsement convention. */
export function isEligibleEndorsement(value: definition.Main, issuer: string) {
  return (
    value.title.trim() === convention.title &&
    value.badgeType === convention.badgeType &&
    (value.allowedIssuers === undefined || value.allowedIssuers.some(({ did }) => did === issuer))
  );
}

// The caller reads the commit before discovery and guards the eventual write with that head.
export async function endorsementDefinition(
  build: BuildContext,
  uri?: string,
): Promise<DefinitionPlan> {
  if (uri !== undefined) {
    parseOwnTargetUri(build, "definition", collection, "badge definition", uri);
    const { stored, current } = await readOwnRecord(
      build,
      definition.main,
      "badge definition",
      { uri },
      { field: "definition" },
    );
    if (!isEligibleEndorsement(current, build.did))
      throw new PermissionError(
        `${build.operation}: ${uri} is no longer an eligible Endorsement definition for ${build.did}.`,
      );
    return { kind: "pinned", ref: stored.ref };
  }
  const found = await discover(build);
  return found ? { kind: "pinned", ref: found } : planDefinition(build, convention);
}

type Candidate = { ref: StrongRef; time: number };

function invalidListing({ did, operation }: BuildContext, reason: string) {
  const target = `at://${did}/${collection}`;
  return new RecordResolutionError(
    `${operation}: cannot select an endorsement definition from ${target}: ${reason}.`,
    { target, reason: "invalid" },
  );
}

type DefinitionRow = { value: unknown; uri: string; cid: string };

function selectOldest(
  build: BuildContext,
  records: readonly DefinitionRow[],
  oldest: Candidate | undefined,
) {
  if (!Array.isArray(records) || records.length > 100) throw invalidListing(build, "invalid page");
  for (const row of records) {
    const match = candidate(build, row);
    if (match && earlier(match, oldest)) oldest = match;
  }
  return oldest;
}

function candidate(build: BuildContext, row: DefinitionRow): Candidate | undefined {
  const invalid = (reason: string) => invalidListing(build, reason);
  if (!strongRef.main.matches(row)) throw invalid("invalid reference");
  const parsed = tryParseRecordUri(row.uri);
  if (parsed?.did !== build.did || parsed.collection !== collection)
    throw invalid("unexpected record URI");
  const checked = definition.main.safeValidate(row.value);
  if (!checked.success) throw invalid("invalid badge definition");
  if (!isEligibleEndorsement(checked.value, build.did)) return undefined;
  const time = Date.parse(checked.value.createdAt);
  if (!Number.isFinite(time)) throw invalid("invalid creation time");
  return { ref: { uri: row.uri, cid: row.cid }, time };
}

function earlier(match: Candidate, oldest: Candidate | undefined) {
  return (
    !oldest ||
    match.time < oldest.time ||
    (match.time === oldest.time && match.ref.uri < oldest.ref.uri)
  );
}

// Only a complete scan establishes absence or identifies the oldest eligible legacy definition.
async function discover(build: BuildContext): Promise<StrongRef | undefined> {
  const target = `at://${build.did}/${collection}`;
  const seen = new Set<string>();
  let cursor: string | undefined;
  let oldest: Candidate | undefined;
  try {
    const client = await clientForRepo(build.context, build.did);
    for (let page = 0; page < 10; page++) {
      const { body } = await client.listRecords(collection, {
        repo: build.did,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      oldest = selectOldest(build, body.records, oldest);
      cursor = body.cursor;
      if (cursor === undefined) return oldest?.ref;
      if (typeof cursor !== "string" || !cursor || seen.has(cursor))
        throw invalidListing(build, "invalid or repeated cursor");
      seen.add(cursor);
    }
    throw invalidListing(build, "search exceeded ten pages");
  } catch (error) {
    if (error instanceof RecordResolutionError) throw error;
    throw resolutionFailure(`${build.operation}: failed to list ${target}.`, error, target);
  }
}
