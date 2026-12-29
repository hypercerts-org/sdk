import { type DatetimeString, l, type RecordKeyString, type UriString } from "@atproto/lex";
import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import { type BuildContext, prepareChecked } from "../internal/build-context.js";
import { compact, endsBeforeStart, optionalText } from "../internal/input.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { AwardBadgeInput } from "./award-badge.js";
import {
  type DefinitionPlan,
  parseSubject,
  resolveDefinition,
  resolveSubject,
} from "./award-targets.js";

export const sharedAwardFields = {
  note: optionalText,
  url: optionalText,
  validFrom: optionalText,
  validUntil: optionalText,
  createdAt: optionalText,
};

export const awardFields = { ...sharedAwardFields, definition: l.unknown() };

type AwardFields = Omit<AwardBadgeInput, "subject" | "definition">;

function describeStart(
  start: string,
  { validFrom, createdAt }: Pick<AwardFields, "validFrom" | "createdAt">,
): string {
  if (validFrom !== undefined) return `validFrom (${start})`;
  const defaulted =
    createdAt === undefined ? " and createdAt defaults to the time of the call" : "";
  return `createdAt (${start}), which is when the badge starts to apply because validFrom is left out${defaulted}`;
}

// The effective start is the one the lexicon documents: `validFrom`, else `createdAt` (which, left
// out, is the time of the call). A date that does not parse is not judged here: the lexicon
// rejects it when the award is validated.
export function assertValidityRange(build: BuildContext, input: AwardFields): void {
  const { validFrom, validUntil, createdAt } = input;
  const start = validFrom ?? createdAt ?? build.createdAt;
  if (!endsBeforeStart({ startDate: start, endDate: validUntil })) return;
  const startsAt = describeStart(start, input);
  throw new TypeError(
    `${build.operation}: validUntil (${validUntil}) is earlier than ${startsAt}, so the badge would end before it starts. Nothing was written.`,
  );
}

export function prepareAward(
  build: BuildContext,
  parsed: AwardFields,
  badge: StrongRef,
  subject: Awaited<ReturnType<typeof resolveSubject>>,
  rkey?: RecordKeyString,
) {
  return prepareChecked(
    build,
    "the award",
    award.main,
    compact({
      badge,
      subject,
      note: parsed.note,
      url: parsed.url as UriString | undefined,
      validFrom: parsed.validFrom as DatetimeString | undefined,
      validUntil: parsed.validUntil as DatetimeString | undefined,
      createdAt: (parsed.createdAt ?? build.createdAt) as DatetimeString,
    }),
    rkey,
  );
}

export function parseSubjects(build: BuildContext, values: readonly unknown[]) {
  const seen = new Set<string>();
  return values.map((value) => {
    const subject = parseSubject(build, value);
    const key = "did" in subject ? subject.did : subject.uri;
    if (seen.has(key)) throw new TypeError(`${build.operation}: duplicate subject ${key}.`);
    seen.add(key);
    return subject;
  });
}

export async function prepareAwards(
  build: BuildContext,
  parsed: AwardFields,
  subjects: ReturnType<typeof parseSubjects>,
  plan: DefinitionPlan,
) {
  // Finish all subject reads before a new definition can upload its icon.
  const resolved = [];
  for (const subject of subjects) {
    resolved.push({ subject, value: await resolveSubject(build, subject) });
  }
  const badge = await resolveDefinition(build, plan);
  const writes = badge.created === undefined ? [] : [badge.created];
  const awards = [];
  for (const { subject, value } of resolved) {
    const record = await prepareAward(build, parsed, badge.ref, value);
    writes.push(record);
    awards.push({ subject, ...record.ref });
  }
  return {
    writes,
    result: { definition: { ...badge.ref, created: badge.created !== undefined }, awards },
  };
}
