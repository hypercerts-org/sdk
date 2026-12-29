import type { CidString, DidString, NsidString, RecordKeyString } from "@atproto/lex";
import * as organization from "@hypercerts-org/lexicon/app/certified/actor/organization";
import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext } from "../context.js";
import {
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
import {
  CGS_AUD,
  type CgsRequest,
  fakeCgs,
  fakeServiceToken,
  ORG,
  writesOf,
} from "../test-utils/fake-cgs.js";
import { DID, json } from "../test-utils/fake-pds.js";
import { HEAD, OTHER_HEAD } from "../test-utils/fake-repo.js";
import { cgsTarget } from "./cgs-target.js";
import { type PreparedRecord, prepareRecord } from "./prepare-record.js";

const APPLY = "app.certified.group.repo.applyWrites";
const PUT = "app.certified.group.repo.putRecord";
const APPLY_SCOPE = `rpc:${APPLY}?aud=did:web:cgs.test%23certified_group_service`;

afterEach(() => {
  vi.unstubAllGlobals();
});

let counter = 0;
// A rights record in the org repo with a distinct key and value.
async function rec(name = `Rights ${counter++}`, rkey?: string): Promise<PreparedRecord> {
  return prepareRecord(
    ORG as DidString,
    rights.main,
    {
      rightsName: name,
      rightsType: "CC-BY",
      rightsDescription: "Share with credit",
      createdAt: "2024-01-01T00:00:00.000Z",
    },
    rkey as RecordKeyString | undefined,
  );
}

// An organization record: only an admin may write it.
const orgRecord = () =>
  prepareRecord(ORG as DidString, organization.main, {
    legalName: "Acme",
    createdAt: "2024-01-01T00:00:00.000Z",
  });

function target(cgs: ReturnType<typeof fakeCgs>) {
  return cgsTarget(cgs.context, cgs.cgsConfig, ORG as DidString, "op");
}

describe("cgsTarget.submit", () => {
  it("sends the creates then the updates as one applyWrites with one token, and stores them", async () => {
    const existing = await rec("Old", "2222222222222");
    const cgs = fakeCgs({ records: { [existing.ref.uri]: existing.value } });
    const [a, b, updated] = [await rec("A"), await rec("B"), await rec("New", "2222222222222")];

    await target(cgs).submit({
      creates: [a, b],
      updates: [{ record: updated, swapRecord: existing.ref.cid, noun: "Rights" }],
      createOnly: false,
    });

    const [request, ...others] = cgs.requests as [CgsRequest, ...CgsRequest[]];
    expect(others).toEqual([]);
    expect(request.method).toBe(APPLY);
    expect(request.params).toEqual({ repo: ORG });
    expect(request.body).toMatchObject({ repo: ORG });
    // Creates carry their rkey; an update has no per-record check to carry, so no swapRecord.
    expect(writesOf(request).map((w) => [w.$type.split("#")[1], w.rkey])).toEqual([
      ["create", a.rkey],
      ["create", b.rkey],
      ["update", "2222222222222"],
    ]);
    expect(JSON.stringify(request.body)).not.toContain("swapRecord");
    expect(request.body?.swapCommit).toBeUndefined();
    expect(cgs.tokens.map(({ aud, lxm }) => [aud, lxm])).toEqual([[CGS_AUD, APPLY]]);
    expect(cgs.store.get(a.ref.uri)?.cid).toBe(a.ref.cid);
    expect(cgs.store.get(updated.ref.uri)?.cid).toBe(updated.ref.cid);
  });

  it("sends one update with a swapRecord as a putRecord, and refuses a stale swapRecord with nothing written", async () => {
    const original = await rec("Old", "2222222222222");
    const cgs = fakeCgs({ records: { [original.ref.uri]: original.value } });
    const t = target(cgs);
    const [first, second] = [
      await rec("First", "2222222222222"),
      await rec("Second", "2222222222222"),
    ];
    const update = (record: PreparedRecord, swapRecord: CidString) =>
      t.submit({
        creates: [],
        updates: [{ record, swapRecord, noun: "Rights" }],
        createOnly: false,
      });

    await update(first, original.ref.cid);

    const [request, ...others] = cgs.requests as [CgsRequest, ...CgsRequest[]];
    expect(others).toEqual([]);
    expect(request.method).toBe(PUT);
    expect(request.params).toEqual({ repo: ORG });
    expect(request.body).toMatchObject({
      repo: ORG,
      collection: first.collection,
      rkey: first.rkey,
      swapRecord: original.ref.cid,
    });
    expect(request.body?.swapCommit).toBeUndefined();
    expect(cgs.tokens.map(({ aud, lxm }) => [aud, lxm])).toEqual([[CGS_AUD, PUT]]);
    expect(cgs.store.get(first.ref.uri)?.cid).toBe(first.ref.cid);

    // Someone else's change since the caller read `original`: CGS passes the PDS's InvalidSwap on.
    const error = await update(second, original.ref.cid).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(error.message).toContain("Rights changed since it was read");
    expect(cgs.store.get(first.ref.uri)?.cid).toBe(first.ref.cid);
  });

  it("words a member's InvalidSwap on a record CGS has no author row for so it does not promise that calling again works, and leaves it unwritten", async () => {
    const original = await rec("Old", "2222222222222");
    const updated = await rec("New", "2222222222222");
    const submit = (cgs: ReturnType<typeof fakeCgs>) =>
      target(cgs)
        .submit({
          creates: [],
          updates: [{ record: updated, swapRecord: original.ref.cid, noun: "Rights" }],
          createOnly: false,
        })
        .catch((e) => e);
    const records = { [original.ref.uri]: original.value };

    // CGS takes a member's putRecord on a record with no author row for a create, which the PDS refuses.
    const noAuthorRow = fakeCgs({ member: true, records });
    const error = await submit(noAuthorRow);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(error.message).toContain(
      "either because the Rights changed since it was read or because the caller may not replace it",
    );
    expect(error.message).toContain("ask a group admin");
    expect(error.message).not.toContain("Call again");
    expect(noAuthorRow.store.get(original.ref.uri)?.cid).toBe(original.ref.cid);

    // A record another member wrote through CGS has an author row: a plain 403.
    const otherMember = fakeCgs({ member: true, records, writtenByOthers: [original.ref.uri] });
    expect(await submit(otherMember)).toMatchObject({ status: 403 });
  });

  it("sends the caller's swapCommit with a putRecord, and names the putRecord scope when no token is issued", async () => {
    const original = await rec("Old", "2222222222222");
    const cgs = fakeCgs({ records: { [original.ref.uri]: original.value } });
    const updated = await rec("New", "2222222222222");
    const plan = (swapCommit: CidString) => ({
      creates: [],
      updates: [{ record: updated, swapRecord: original.ref.cid }],
      createOnly: false,
      swapCommit,
      swapCommitFromCaller: true,
    });

    await target(cgs).submit(plan(HEAD));
    const stale = await target(cgs)
      .submit(plan(OTHER_HEAD))
      .catch((e) => e);

    expect(cgs.requests.map((r) => [r.method, r.body?.swapCommit])).toEqual([
      [PUT, HEAD],
      [PUT, OTHER_HEAD],
    ]);
    expect(stale).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(stale.message).toContain("the commit passed as `swapCommit`");
    expect(stale.message).toContain("or the caller may not replace it");

    const refusing = fakeCgs({
      refuseServiceAuth: () => json(400, { error: "InvalidRequest", message: "no scope" }),
    });
    const error = await target(refusing)
      .submit(plan(HEAD))
      .catch((e) => e);
    expect(error).toBeInstanceOf(ServiceAuthError);
    expect(error.lxm).toBe(PUT);
    expect(error.message).toContain(`rpc:${PUT}?aud=did:web:cgs.test%23certified_group_service`);
    expect(refusing.requests).toEqual([]);
  });

  it("does not read a guarded update back: its outcome stays unknown and calling again is not advised", async () => {
    const original = await rec("Old", "2222222222222");
    const cgs = fakeCgs({
      records: { [original.ref.uri]: original.value },
      answer: () => json(500, { error: "InternalServerError", message: "boom" }),
    });

    const error = await target(cgs)
      .submit({
        creates: [],
        updates: [{ record: await rec("New", "2222222222222"), swapRecord: original.ref.cid }],
        createOnly: false,
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.message).not.toContain("is safe");
    expect(cgs.requests.map((r) => r.method)).toEqual([PUT]);
    expect(cgs.calls.some((call) => call.startsWith("org"))).toBe(false);
  });

  it("applies none of the writes when CGS refuses one: a refused write refuses all", async () => {
    const cgs = fakeCgs({ member: true });
    const [location, organization] = [await rec("Location"), await orgRecord()];

    const error = await target(cgs)
      .submit({ creates: [location, organization], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.status).toBe(403);
    expect(error.attempted).toEqual([location.ref, organization.ref]);
    expect(error.message).toContain("refuses all of them");
    expect(error.message).toContain("nothing was written");
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.store.size).toBe(0);
  });

  it("sends a swapCommit only when the plan has one, and refuses a stale one with nothing written", async () => {
    const cgs = fakeCgs();
    const t = target(cgs);

    await t.submit({ creates: [await rec()], updates: [], createOnly: false });
    await t.submit({ creates: [await rec()], updates: [], createOnly: false, swapCommit: HEAD });
    const stale = await rec();
    const error = await t
      .submit({ creates: [stale], updates: [], createOnly: false, swapCommit: OTHER_HEAD })
      .catch((e) => e);

    expect(cgs.requests.map((r) => r.body?.swapCommit)).toEqual([undefined, HEAD, OTHER_HEAD]);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(cgs.store.has(stale.ref.uri)).toBe(false);
  });

  it("throws before sending anything when the plan holds more than 200 writes, and never splits it", async () => {
    const cgs = fakeCgs();
    const creates = await Promise.all(Array.from({ length: 201 }, () => rec()));

    const error = await target(cgs)
      .submit({ creates, updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("would write 201 records, but one write holds at most 200");
    expect(error.message).toContain("Nothing was written");
    expect(cgs.requests).toEqual([]);
    expect(cgs.calls).toEqual([]);
  });

  const claims = { iss: DID, aud: CGS_AUD, lxm: APPLY };
  it.each([
    ["a different issuer", fakeServiceToken({ ...claims, iss: ORG })],
    ["an issuer with a fragment", fakeServiceToken({ ...claims, iss: `${DID}#atproto` })],
    ["no issuer", fakeServiceToken({ aud: CGS_AUD, lxm: APPLY })],
    ["a different audience", fakeServiceToken({ ...claims, aud: "did:web:other.test" })],
    ["a different service", fakeServiceToken({ ...claims, aud: "did:web:cgs.test#other" })],
    ["a different method", fakeServiceToken({ ...claims, lxm: PUT })],
    ["a missing signature", fakeServiceToken(claims).split(".").slice(0, 2).join(".")],
    ["invalid base64url", fakeServiceToken(claims).replace(".", ".!")],
    ["invalid JSON", "a.bm90LWpzb24.b"],
    ["a null payload", fakeServiceToken(null)],
  ])("rejects a service token with %s before contacting CGS", async (_, token) => {
    const cgs = fakeCgs({ refuseServiceAuth: () => json(200, { token }) });
    const error = await target(cgs)
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ServiceAuthError);
    expect(error.lxm).toBe(APPLY);
    expect(error.message).not.toContain(token);
    expect(cgs.requests).toEqual([]);
  });

  it("throws ServiceAuthError and sends nothing when the account's PDS refuses a service-auth token, naming the scope to add", async () => {
    const cgs = fakeCgs({
      refuseServiceAuth: () => json(400, { error: "InvalidRequest", message: "no scope" }),
    });

    const error = await target(cgs)
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ServiceAuthError);
    expect(error.lxm).toBe(APPLY);
    expect(error).not.toBeInstanceOf(WriteRejectedError);
    expect(error.message).toContain("cannot get a service-auth token");
    expect(error.message).toContain(`the session needs the scope ${APPLY_SCOPE}`);
    expect(cgs.requests).toEqual([]);
  });

  it("reports a CID the service did not compute as WriteResultMismatchError", async () => {
    const cgs = fakeCgs({
      answer: (request) =>
        json(200, {
          results: writesOf(request).map(({ collection, rkey }) => ({
            $type: "app.certified.group.repo.applyWrites#createResult",
            uri: `at://${ORG}/${collection}/${rkey}`,
            cid: "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq",
          })),
        }),
    });

    const error = await target(cgs)
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteResultMismatchError);
  });

  it("advises calling again after an unknown outcome only when the plan says it is safe", async () => {
    const cgs = fakeCgs({
      answer: () => json(500, { error: "InternalServerError", message: "boom" }),
    });
    const record = await rec();
    const unknown = (retrySafe?: boolean) =>
      target(cgs)
        .submit({
          creates: [record],
          updates: [],
          createOnly: false,
          retrySafe,
          retrySafeReason: "the call reads the organization first",
        })
        .catch((e) => e);

    const unsafe = await unknown();
    const safe = await unknown(true);

    expect(unsafe).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(unsafe.message).not.toContain("is safe");
    expect(safe).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(safe.message).toContain(
      "calling op again is safe: the call reads the organization first",
    );
  });
});

describe("cgsTarget error wording", () => {
  it("names the Certified Group Service, not the PDS, when CGS rejects or does not answer", async () => {
    const rejecting = fakeCgs({ answer: () => json(403, { error: "Forbidden", message: "no" }) });
    const rejected = await target(rejecting)
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);
    expect(rejected).toBeInstanceOf(WriteRejectedError);
    expect(rejected.message).toContain("the Certified Group Service rejected the request");
    expect(rejected.message).not.toContain("the PDS");

    const silent = fakeCgs({ answer: () => json(500, { error: "InternalServerError" }) });
    const unknown = await target(silent)
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);
    expect(unknown).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(unknown.message).toContain("no usable answer from the Certified Group Service");
    expect(unknown.message).not.toContain("the PDS");
  });

  it("names the Certified Group Service when a delete is rejected", async () => {
    const cgs = fakeCgs({ answer: () => json(400, { error: "InvalidRequest", message: "no" }) });
    const error = await target(cgs)
      .delete({ uri: `at://${ORG}/org.hypercerts.claim.rights/3k` as never, cid: undefined })
      .catch((e) => e);
    expect(error.message).toContain("the Certified Group Service rejected the request");
  });
});

describe("cgsTarget create read-back", () => {
  // CGS answers a taken key with 502, the same as a server fault: the records decide.
  const bad = () => json(502, { error: "UpstreamFailure", message: "upstream request failed" });

  it("treats every create stored with the computed CID as written", async () => {
    const [a, b] = [await rec("A"), await rec("B")];
    const cgs = fakeCgs({
      records: { [a.ref.uri]: a.value, [b.ref.uri]: b.value },
      answer: bad,
    });

    await target(cgs).submit({ creates: [a, b], updates: [], createOnly: false });

    expect(cgs.requests).toHaveLength(1);
    expect(cgs.calls.filter((call) => call.startsWith("org"))).toEqual([
      "org com.atproto.repo.getRecord",
      "org com.atproto.repo.getRecord",
    ]);
  });

  // Another call stored the identical create (a fixed-key record) while this batch was refused.
  async function createAndUpdate() {
    const [created, old, updated] = [
      await rec("Same", "4444444444444"),
      await rec("Old", "2222222222222"),
      await rec("New", "2222222222222"),
    ];
    const plan = {
      creates: [created],
      updates: [{ record: updated, swapRecord: old.ref.cid, noun: "Rights" }],
      createOnly: false,
    };
    return { created, old, updated, plan };
  }

  it("does not take matching creates as proof that the batch's updates landed", async () => {
    const { created, old, updated, plan } = await createAndUpdate();
    const cgs = fakeCgs({
      records: { [created.ref.uri]: created.value, [old.ref.uri]: old.value },
      answer: bad,
    });

    const error = await target(cgs)
      .submit(plan)
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.attempted).toEqual([created.ref, updated.ref]);
  });

  it("treats creates and updates all stored with the computed CIDs as written", async () => {
    const { created, updated, plan } = await createAndUpdate();
    const cgs = fakeCgs({
      records: { [created.ref.uri]: created.value, [updated.ref.uri]: updated.value },
      answer: bad,
    });

    await target(cgs).submit(plan);

    expect(cgs.requests).toHaveLength(1);
  });

  it("throws RecordAlreadyExistsError when another record has a key, and none of the batch is stored", async () => {
    const mine = await rec("Mine", "3333333333333");
    const theirs = await rec("Theirs", "3333333333333");
    const other = await rec("Other");
    const cgs = fakeCgs({ records: { [theirs.ref.uri]: theirs.value } });

    const error = await target(cgs)
      .submit({ creates: [other, mine], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(mine.ref.uri);
    expect(error.attempted).toEqual([other.ref, mine.ref]);
    // The read-back cannot prove the request was refused rather than landed and changed since.
    expect(error.message).toContain("not known whether it was refused");
    expect(error.message).toContain("nothing was written");
    // A batch may also update records, so the message only speaks for the record at the taken key.
    expect(error.message).toContain(`never overwrites the record at ${mine.ref.uri}`);
    // All or nothing: the key's record is untouched and the other create did not land either.
    expect(cgs.store.get(mine.ref.uri)?.cid).toBe(theirs.ref.cid);
    expect(cgs.store.has(other.ref.uri)).toBe(false);
  });

  it("refuses a create-only write whose key already holds an identical record, before sending", async () => {
    const same = await rec("Same", "5555555555555");
    const cgs = fakeCgs({ records: { [same.ref.uri]: same.value } });

    const error = await target(cgs)
      .submit({ creates: [same], updates: [], createOnly: true })
      .catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(same.ref.uri);
    expect(cgs.requests).toHaveLength(0);
  });

  it("throws WriteOutcomeUnknownError when a record is absent", async () => {
    const cgs = fakeCgs({ answer: bad });

    const error = await target(cgs)
      .submit({ creates: [await rec(), await rec()], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
  });

  it("says a create-only write is safe to repeat when its outcome stays unknown", async () => {
    const cgs = fakeCgs({ answer: bad });

    const error = await target(cgs)
      .submit({ creates: [await rec()], updates: [], createOnly: true })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.message).toContain("is safe");
    expect(error.message).not.toContain("duplicates");
  });

  it("keeps the unknown outcome when the read-back itself fails", async () => {
    const cgs = fakeCgs({ answer: bad });
    const unreachable = {
      ...cgs.context,
      didResolver: { resolve: () => Promise.reject(new Error("no")) },
    };

    const error = await cgsTarget(unreachable, cgs.context.cgs as never, ORG as DidString, "op")
      .submit({ creates: [await rec()], updates: [], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
  });

  it("does not read an update back: its outcome stays unknown", async () => {
    const existing = await rec("Old", "2222222222222");
    const cgs = fakeCgs({ records: { [existing.ref.uri]: existing.value }, answer: bad });

    const error = await target(cgs)
      .submit({ creates: [], updates: [{ record: existing }], createOnly: false })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(cgs.calls.some((call) => call.startsWith("org"))).toBe(false);
  });
});

describe("cgsTarget.delete", () => {
  it("sends swapRecord when a CID is given and swapCommit when the target has one, and deletes", async () => {
    const r = await rec();
    const cgs = fakeCgs({ records: { [uriOf(r)]: r.value } });

    await target(cgs).delete({ uri: uriOf(r), cid: r.ref.cid, swapCommit: HEAD });

    expect(cgs.of("deleteRecord")[0]?.body).toMatchObject({
      repo: ORG,
      collection: rights.$nsid,
      rkey: r.rkey,
      swapRecord: r.ref.cid,
      swapCommit: HEAD,
    });
    expect(cgs.store.has(uriOf(r))).toBe(false);
  });

  it("refuses a stale CID and deletes nothing", async () => {
    const r = await rec();
    const other = await rec();
    const cgs = fakeCgs({ records: { [uriOf(r)]: r.value } });

    const error = await target(cgs)
      .delete({ uri: uriOf(r), cid: other.ref.cid })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.code).toBe("InvalidSwap");
    expect(cgs.store.has(uriOf(r))).toBe(true);
  });

  it("tells a caller who passed a CID and a swapCommit to refresh the CID too, since either may be stale", async () => {
    const r = await rec();
    const other = await rec();
    const cgs = fakeCgs({ records: { [uriOf(r)]: r.value } });

    const error = await target(cgs)
      .delete({ uri: uriOf(r), cid: other.ref.cid, swapCommit: HEAD })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.code).toBe("InvalidSwap");
    expect(error.message).toContain("current commit");
    expect(error.message).toContain("read the record for its current CID");
    expect(cgs.store.has(uriOf(r))).toBe(true);
  });

  it("succeeds when a member deletes a record that is already gone, with one request and no read-back", async () => {
    const r = await rec();
    const cgs = fakeCgs({ member: true });

    await expect(target(cgs).delete({ uri: uriOf(r), cid: r.ref.cid })).resolves.toBeUndefined();

    expect(cgs.calls.filter((call) => call.startsWith("cgs"))).toEqual([
      "cgs app.certified.group.repo.deleteRecord",
    ]);
    expect(cgs.calls.filter((call) => call.startsWith("org"))).toEqual([]);
  });

  it("reports a member's 403 as WriteRejectedError without reading the record back", async () => {
    const r = await rec();
    const cgs = fakeCgs({ member: true, records: { [uriOf(r)]: r.value } });

    const error = await target(cgs)
      .delete({ uri: uriOf(r) })
      .catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.status).toBe(403);
    expect(cgs.calls.filter((call) => call.startsWith("org"))).toEqual([]);
    expect(cgs.store.has(uriOf(r))).toBe(true);
  });
});

describe("cgsTarget reads and blobs", () => {
  it("reads the head and records from the org's own PDS, never through CGS or the account's PDS", async () => {
    const r = await rec();
    const cgs = fakeCgs({ records: { [uriOf(r)]: r.value } });
    const t = target(cgs);

    await expect(t.readHead()).resolves.toBe(HEAD);
    await expect(t.recordExists(rights.$nsid as NsidString, r.rkey)).resolves.toEqual(r.ref);
    await expect(
      t.recordExists(rights.$nsid as NsidString, "4444444444444" as RecordKeyString),
    ).resolves.toBeUndefined();

    expect(cgs.requests).toEqual([]);
    expect(cgs.calls.every((call) => call.startsWith("org"))).toBe(true);
  });

  it("uploads through CGS with the org on the querystring and a token for uploadBlob", async () => {
    const cgs = fakeCgs();

    const blob = await target(cgs).uploadBlob(new Blob([new Uint8Array([1, 2, 3])]), "image/png");

    const [request] = cgs.requests as [CgsRequest];
    expect(request.method).toBe("app.certified.group.repo.uploadBlob");
    expect(request.params).toEqual({ repo: ORG });
    expect(request.headers.get("content-type")).toBe("image/png");
    expect(cgs.tokens[0]?.lxm).toBe("app.certified.group.repo.uploadBlob");
    expect(blob.mimeType).toBe("image/png");
    expect(blob.size).toBe(3);
  });

  it("uses context.fetch instead of globalThis.fetch for CGS requests", async () => {
    const r = await rec();
    const calls: string[] = [];
    const customFetch: typeof globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      return json(200, {
        results: [
          {
            $type: "app.certified.group.repo.applyWrites#createResult",
            uri: r.ref.uri,
            cid: r.ref.cid,
          },
        ],
      });
    };
    const globalSpy = vi.fn(() => {
      throw new Error("globalThis.fetch must not be called when context.fetch is provided");
    });
    vi.stubGlobal("fetch", globalSpy);

    const cgs = {
      url: "https://cgs.test",
      did: "did:web:cgs.test" as const,
      auth: { kind: "apiKey" as const, key: "cgsk_ref1.secretValue" },
    };
    const context = createSDKContext({ cgs, fetch: customFetch });
    if (!context.cgs) throw new Error("expected resolved cgs config");
    const t = cgsTarget(context, context.cgs, ORG as DidString, "op");

    await t.submit({ creates: [r], updates: [], createOnly: false });

    expect(globalSpy).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("https://cgs.test/xrpc/app.certified.group.repo.applyWrites");
  });

  it("propagates ServiceAuthError from uploadBlob without wrapping it", async () => {
    const cgs = fakeCgs({
      refuseServiceAuth: () =>
        json(403, { error: "Forbidden", message: "missing uploadBlob scope" }),
    });

    const error = await target(cgs)
      .uploadBlob(new Blob([new Uint8Array([1, 2, 3])]), "image/png")
      .catch((e) => e);

    expect(error).toBeInstanceOf(ServiceAuthError);
    expect(error.lxm).toBe("app.certified.group.repo.uploadBlob");
    expect(cgs.requests).toEqual([]);
  });

  it("uses context.fetch for org PDS reads and preserves RecordResolutionError on lookup failure", async () => {
    const r = await rec();
    const calls: string[] = [];
    const customFetch: typeof globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      if (url.startsWith("https://plc.directory/")) {
        return json(200, {
          id: ORG,
          service: [
            {
              id: "#atproto_pds",
              type: "AtprotoPersonalDataServer",
              serviceEndpoint: "https://org-pds.test",
            },
          ],
        });
      }
      if (url.includes("com.atproto.sync.getLatestCommit")) {
        return json(200, { cid: HEAD, rev: "3k2a4b5c6d7e8" });
      }
      return json(200, { uri: r.ref.uri, cid: r.ref.cid, value: r.value });
    };
    const globalSpy = vi.fn(() => {
      throw new Error("globalThis.fetch must not be called when context.fetch is provided");
    });
    vi.stubGlobal("fetch", globalSpy);

    const cgs = {
      url: "https://cgs.test",
      did: "did:web:cgs.test" as const,
      auth: { kind: "apiKey" as const, key: "cgsk_ref1.secretValue" },
    };
    const context = createSDKContext({ cgs, fetch: customFetch });
    if (!context.cgs) throw new Error("expected resolved cgs config");
    const t = cgsTarget(context, context.cgs, ORG as DidString, "op");

    await expect(t.readHead()).resolves.toBe(HEAD);
    await expect(t.recordExists(rights.$nsid as NsidString, r.rkey)).resolves.toEqual(r.ref);
    expect(globalSpy).not.toHaveBeenCalled();
    expect(calls[0]).toContain("https://plc.directory/");
    expect(calls[1]).toContain("https://org-pds.test/xrpc/com.atproto.sync.getLatestCommit");
    expect(calls[2]).toContain("https://org-pds.test/xrpc/com.atproto.repo.getRecord");

    const failingCtx = createSDKContext({
      cgs,
      fetch: async () => json(404, { message: "not found" }),
    });
    if (!failingCtx.cgs) throw new Error("expected resolved cgs config");
    const failingTarget = cgsTarget(failingCtx, failingCtx.cgs, ORG as DidString, "op");
    const headErr = await failingTarget.readHead().catch((e) => e);
    expect(headErr).toBeInstanceOf(RecordResolutionError);
    expect(headErr).toMatchObject({ target: ORG, reason: "not_found" });
    expect(headErr.message).toMatch(/^op: /);
  });
});

function uriOf(r: PreparedRecord) {
  return r.ref.uri;
}
