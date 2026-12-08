import type { AtprotoDidDocument } from "@atproto-labs/did-resolver";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext, type DidDocumentResolver, type SDKContext } from "../context.js";
import { RecordResolutionError } from "../errors.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { resolvePds } from "./resolve-pds.js";
import { resolveRecordRef, tryParseRecordUri } from "./resolve-record-ref.js";

const OPERATION = "resolveRecordRef";
const URI = `at://${DID}/org.hypercerts.claim.activity/3k2a4b5c6d7e8`;

const OWNER = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const OWNER_PDS = "https://owner-pds.test";

function ownerUri(rkey: string): string {
  return `at://${OWNER}/org.hypercerts.claim.activity/${rkey}`;
}

function ownerDocument(): AtprotoDidDocument {
  return {
    id: OWNER,
    service: [
      { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: OWNER_PDS },
    ],
  };
}

/**
 * Replaces the global `fetch`: plc.directory serves the owner's DID document and the owner's PDS
 * serves any record asked for. Returns the URLs requested, in order.
 */
function stubOwnerNetwork(): URL[] {
  const requested: URL[] = [];
  vi.stubGlobal("fetch", async (input: Request | string | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requested.push(url);
    if (url.origin === "https://plc.directory") return json(200, ownerDocument());
    return json(200, { uri: ownerUri(url.searchParams.get("rkey") ?? ""), cid: CID, value: {} });
  });
  return requested;
}

function didLookups(requested: URL[]): number {
  return requested.filter((url) => url.origin === "https://plc.directory").length;
}

describe("resolveRecordRef", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a record in the client's own repo through the client", async () => {
    const { context, requests } = fakePds(() => json(200, { uri: URI, cid: CID, value: {} }));

    const ref = await resolveRecordRef(context, URI, OPERATION);

    expect(ref).toEqual({ uri: URI, cid: CID });
    const url = new URL(requests[0]?.path ?? "", "https://pds.test");
    expect(url.pathname).toBe("/xrpc/com.atproto.repo.getRecord");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      repo: DID,
      collection: "org.hypercerts.claim.activity",
      rkey: "3k2a4b5c6d7e8",
    });
  });

  it("reads another account's record from the PDS in their DID document, not the client's", async () => {
    const owner = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
    const uri = `at://${owner}/org.hypercerts.claim.activity/3k2a4b5c6d7e8`;
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (input: Request | string | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      fetched.push(url);
      if (url === `https://plc.directory/${encodeURIComponent(owner)}`) {
        return json(200, {
          id: owner,
          service: [
            {
              id: "#atproto_pds",
              type: "AtprotoPersonalDataServer",
              serviceEndpoint: "https://owner-pds.test",
            },
          ],
        });
      }
      return json(200, { uri, cid: CID, value: {} });
    });
    const { context, requests } = fakePds(() => json(500, {}));

    const ref = await resolveRecordRef(context, uri, OPERATION);

    expect(ref).toEqual({ uri, cid: CID });
    expect(requests).toHaveLength(0);
    const read = new URL(fetched[1] ?? "");
    expect(read.origin + read.pathname).toBe(
      "https://owner-pds.test/xrpc/com.atproto.repo.getRecord",
    );
    expect(read.searchParams.get("repo")).toBe(owner);
  });

  it("resolves an owner's PDS once for concurrent reads that share a client map", async () => {
    // A resolver that does not cache, so only the shared client map can make this one lookup.
    const lookups: string[] = [];
    const didResolver: DidDocumentResolver = {
      resolve: async (did) => {
        lookups.push(did);
        return ownerDocument();
      },
    };
    stubOwnerNetwork();
    const context = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      didResolver,
    });
    const uris = [ownerUri("3k2a4b5c6d7e8"), ownerUri("3k2a4b5c6d7e9")];
    const pdsClients = new Map();

    const refs = await Promise.all(
      uris.map((uri) => resolveRecordRef(context, uri, OPERATION, pdsClients)),
    );

    expect(refs).toEqual(uris.map((uri) => ({ uri, cid: CID })));
    expect(lookups).toEqual([OWNER]);
  });

  it("looks up an owner's DID once across separate calls on one context", async () => {
    // Created before the stub, so this also covers the default resolver using the `fetch` that is
    // global when it makes a request, not when the context was created.
    const { context } = fakePds(() => json(500, {}));
    const requested = stubOwnerNetwork();

    await resolveRecordRef(context, ownerUri("3k2a4b5c6d7e8"), OPERATION);
    await resolveRecordRef(context, ownerUri("3k2a4b5c6d7e9"), OPERATION);

    expect(didLookups(requested)).toBe(1);
  });

  it("does not share looked-up DIDs between contexts", async () => {
    const requested = stubOwnerNetwork();

    await resolveRecordRef(
      fakePds(() => json(500, {})).context,
      ownerUri("3k2a4b5c6d7e8"),
      OPERATION,
    );
    await resolveRecordRef(
      fakePds(() => json(500, {})).context,
      ownerUri("3k2a4b5c6d7e8"),
      OPERATION,
    );

    expect(didLookups(requested)).toBe(2);
  });

  it.each([
    ["a DidResolver, which returns the document", (document: AtprotoDidDocument) => document],
    [
      "an IdentityResolver, which returns { did, didDoc, handle }",
      (document: AtprotoDidDocument) => ({ did: document.id, didDoc: document, handle: "o.test" }),
    ],
  ])("finds the owner's PDS with the application's resolver: %s", async (_, answer) => {
    const requested = stubOwnerNetwork();
    const lookups: string[] = [];
    const didResolver: DidDocumentResolver = {
      resolve: async (did) => {
        lookups.push(did);
        return answer(ownerDocument());
      },
    };
    const context = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      didResolver,
    });
    const uri = ownerUri("3k2a4b5c6d7e8");

    const ref = await resolveRecordRef(context, uri, OPERATION);

    expect(ref).toEqual({ uri, cid: CID });
    expect(lookups).toEqual([OWNER]);
    expect(requested.map((url) => url.origin)).toEqual([OWNER_PDS]);
  });

  it("fails without asking the client's PDS when the owner's PDS cannot be resolved", async () => {
    const uri = "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/org.hypercerts.claim.activity/3k2a4b5c6d7e8";
    vi.stubGlobal("fetch", async () => json(404, {}));
    const { context, requests } = fakePds(() => json(200, {}));

    await expect(resolveRecordRef(context, uri, OPERATION)).rejects.toThrow(
      "cannot resolve the PDS of did:plc:ewvi7nxzyoun6zhxrhs64oiz: did-fetch-error (HTTP 404)",
    );
    expect(requests).toHaveLength(0);
  });

  it("fails explicitly when the record does not exist", async () => {
    const { context } = fakePds(() =>
      json(400, { error: "RecordNotFound", message: "Could not locate record" }),
    );

    const error = await resolveRecordRef(context, URI, OPERATION).catch((e) => e);

    expect(error.message).toBe(
      `resolveRecordRef: cannot resolve ${URI}: the record was not found.`,
    );
    expect(error.cause).toMatchObject({ error: "RecordNotFound" });
  });

  it("reports other read failures with the PDS's error", async () => {
    const { context } = fakePds(() =>
      json(500, { error: "InternalServerError", message: "Database unavailable" }),
    );

    await expect(resolveRecordRef(context, URI, OPERATION)).rejects.toThrow(
      `resolveRecordRef: cannot resolve ${URI}: the read failed (InternalServerError: Database unavailable).`,
    );
  });

  it("fails when the PDS returns the record without a CID", async () => {
    const { context } = fakePds(() => json(200, { uri: URI, value: {} }));

    await expect(resolveRecordRef(context, URI, OPERATION)).rejects.toThrow(
      /returned the record without a valid URI and CID/,
    );
  });

  // With validation off the client passes the response through as is, so these reach the SDK.
  it.each([
    ["no body", null, /without a valid URI and CID/],
    ["an invalid CID", { uri: URI, cid: "not-a-cid", value: {} }, /without a valid URI and CID/],
    [
      "a different record",
      { uri: `at://${DID}/org.hypercerts.claim.activity/other`, cid: CID, value: {} },
      /returned a different record/,
    ],
  ])("rejects a response with %s from a client that skips validation", async (_, body, message) => {
    const { context } = fakePds(() => json(200, body), { validateResponse: false });

    await expect(resolveRecordRef(context, URI, OPERATION)).rejects.toThrow(message);
  });

  it.each([
    ["a handle authority", "at://alice.example.com/org.hypercerts.claim.activity/3k2a4b5c6d7e8"],
    ["no record key", `at://${DID}/org.hypercerts.claim.activity`],
    ["an https URL", "https://example.com/record"],
    ["an extra path segment", `${URI}/extra`],
  ])("rejects a URI with %s before sending anything", async (_, uri) => {
    const { context, requests } = fakePds(() => json(200, {}));

    await expect(resolveRecordRef(context, uri, OPERATION)).rejects.toThrow(TypeError);
    await expect(resolveRecordRef(context, uri, OPERATION)).rejects.toThrow(
      /Expected at:\/\/<did>/,
    );
    expect(requests).toHaveLength(0);
  });

  it("uses context.fetch instead of globalThis.fetch for DID and PDS lookups", async () => {
    const requested: string[] = [];
    const customFetch: typeof globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      requested.push(url);
      if (url.startsWith("https://plc.directory/")) return json(200, ownerDocument());
      return json(200, { uri: ownerUri("3k2a4b5c6d7e8"), cid: CID, value: {} });
    };
    const globalSpy = vi.fn(() => {
      throw new Error("globalThis.fetch must not be called when context.fetch is provided");
    });
    vi.stubGlobal("fetch", globalSpy);

    const context = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      fetch: customFetch,
    });

    const ref = await resolveRecordRef(context, ownerUri("3k2a4b5c6d7e8"), OPERATION);

    expect(ref).toEqual({ uri: ownerUri("3k2a4b5c6d7e8"), cid: CID });
    expect(globalSpy).not.toHaveBeenCalled();
    expect(requested).toHaveLength(2);
    expect(requested[0]).toBe(`https://plc.directory/${encodeURIComponent(OWNER)}`);
    expect(requested[1]).toContain("https://owner-pds.test/xrpc/com.atproto.repo.getRecord");
  });

  it("throws RecordResolutionError with structured target and reason for missing, invalid, and unavailable records", async () => {
    const missing = fakePds(() => json(400, { error: "RecordNotFound", message: "missing" }));
    const notFoundErr = await resolveRecordRef(missing.context, URI, OPERATION).catch((e) => e);
    expect(notFoundErr).toBeInstanceOf(RecordResolutionError);
    expect(notFoundErr).toMatchObject({ target: URI, reason: "not_found" });

    const malformed = fakePds(() => json(200, { uri: URI, cid: "not-a-cid", value: {} }));
    const invalidErr = await resolveRecordRef(malformed.context, URI, OPERATION).catch((e) => e);
    expect(invalidErr).toBeInstanceOf(RecordResolutionError);
    expect(invalidErr).toMatchObject({ target: URI, reason: "invalid" });

    const down = fakePds(() => json(503, { error: "Unavailable", message: "down" }));
    const unavailableErr = await resolveRecordRef(down.context, URI, OPERATION).catch((e) => e);
    expect(unavailableErr).toBeInstanceOf(RecordResolutionError);
    expect(unavailableErr).toMatchObject({ target: URI, reason: "unavailable" });
  });

  it("tells failures a retry cannot fix (invalid) from transient ones (unavailable)", async () => {
    const reasonFor = async (context: SDKContext, uri = URI) => {
      const error = await resolveRecordRef(context, uri, OPERATION).catch((e) => e);
      expect(error).toBeInstanceOf(RecordResolutionError);
      return { target: error.target, reason: error.reason };
    };
    // How safeFetchWrap from @atproto-labs/fetch-node 0.4 rejects a forbidden protocol or port: a
    // 400 that will not change on retry.
    const blocked = () =>
      Object.assign(new Error('Forbidden protocol "http:"'), { statusCode: 400 });

    // Refused by the client's own PDS.
    const unauthorized = fakePds(() => json(401, { error: "AuthenticationRequired" })).context;
    expect(await reasonFor(unauthorized)).toEqual({ target: URI, reason: "invalid" });
    const limited = fakePds(() => json(429, { error: "RateLimitExceeded" })).context;
    expect(await reasonFor(limited)).toEqual({ target: URI, reason: "unavailable" });

    // Another account's PDS: blocked by the application's fetch, or not reachable.
    const ownerPds = (failure: () => Error) =>
      createSDKContext({
        client: unauthorized.client,
        fetch: async (input) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.startsWith("https://plc.directory/")) return json(200, ownerDocument());
          throw failure();
        },
      });
    const uri = ownerUri("3k2a4b5c6d7e8");
    expect(await reasonFor(ownerPds(blocked), uri)).toEqual({ target: uri, reason: "invalid" });
    // A blocked private address carries no status, so it cannot be told from a network error.
    const privateAddress = () =>
      new TypeError("fetch failed", {
        cause: new Error(
          "Blocked by url policy (https://127.0.0.1): Hostname is a non-unicast address",
        ),
      });
    expect(await reasonFor(ownerPds(privateAddress), uri)).toEqual({
      target: uri,
      reason: "unavailable",
    });

    // The owner's DID document: tombstoned (410), or its host blocked. The DID stays the target.
    const didLookup = (fetch: typeof globalThis.fetch) =>
      createSDKContext({ client: unauthorized.client, fetch });
    const gone = didLookup(async () => json(410, { message: "DID not available" }));
    expect(await reasonFor(gone, uri)).toEqual({ target: OWNER, reason: "not_found" });
    const blockedDid = didLookup(async () => {
      throw blocked();
    });
    expect(await reasonFor(blockedDid, uri)).toEqual({ target: OWNER, reason: "invalid" });
  });

  it("treats a failed DNS lookup as unavailable even though the fetch library reports it as a 400", async () => {
    // @atproto-labs/fetch turns Node's ENOTFOUND into a 400 "Invalid hostname" and keeps the
    // original error in the cause chain.
    const dnsFailure = () =>
      Object.assign(new Error("Invalid hostname"), {
        statusCode: 400,
        cause: new TypeError("fetch failed", {
          cause: Object.assign(new Error("getaddrinfo ENOTFOUND owner-pds.test"), {
            code: "ENOTFOUND",
          }),
        }),
      });
    const unauthorized = fakePds(() => json(401, { error: "AuthenticationRequired" })).context;
    const context = createSDKContext({
      client: unauthorized.client,
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith("https://plc.directory/")) return json(200, ownerDocument());
        throw dnsFailure();
      },
    });
    const uri = ownerUri("3k2a4b5c6d7e8");

    const error = await resolveRecordRef(context, uri, OPERATION).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: uri, reason: "unavailable" });
  });

  it("uses context.fetch for did:web lookups and binds globalThis when context.fetch is omitted", async () => {
    const webDid = "did:web:owner.example.test";
    const webUri = `at://${webDid}/org.hypercerts.claim.activity/3k2a4b5c6d7e8`;
    const requested: string[] = [];
    const customFetch: typeof globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      requested.push(url);
      if (url === "https://owner.example.test/.well-known/did.json") {
        return json(200, {
          id: webDid,
          service: [
            { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: OWNER_PDS },
          ],
        });
      }
      return json(200, { uri: webUri, cid: CID, value: {} });
    };
    const globalSpy = vi.fn(() => {
      throw new Error("globalThis.fetch must not be called when context.fetch is provided");
    });
    vi.stubGlobal("fetch", globalSpy);

    const withCustom = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      fetch: customFetch,
    });
    expect(await resolveRecordRef(withCustom, webUri, OPERATION)).toEqual({
      uri: webUri,
      cid: CID,
    });
    expect(globalSpy).not.toHaveBeenCalled();
    expect(requested[0]).toBe("https://owner.example.test/.well-known/did.json");

    // Without custom fetch, globalThis.fetch must be invoked with `this === globalThis` (browser Illegal invocation guard).
    const receivers: unknown[] = [];
    vi.stubGlobal("fetch", async function (this: unknown, input: Request | string | URL) {
      receivers.push(this);
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("https://plc.directory/")) return json(200, ownerDocument());
      return json(200, { uri: ownerUri("3k2a4b5c6d7e8"), cid: CID, value: {} });
    });
    const { context } = fakePds(() => json(500, {}));
    await resolveRecordRef(context, ownerUri("3k2a4b5c6d7e8"), OPERATION);
    expect(receivers).toEqual([globalThis, globalThis]);
  });

  it("classifies resolvePds failures as not_found, invalid, or unavailable", async () => {
    const context = fakePds(() => json(500, {})).context;

    const unsupported = await resolvePds(context, "did:key:z6Mktest" as never).catch((e) => e);
    expect(unsupported).toBeInstanceOf(RecordResolutionError);
    expect(unsupported).toMatchObject({ target: "did:key:z6Mktest", reason: "invalid" });

    const notFoundCtx = createSDKContext({
      client: context.client,
      fetch: async () => json(404, { message: "not found" }),
    });
    const notFound = await resolvePds(notFoundCtx, OWNER).catch((e) => e);
    expect(notFound).toBeInstanceOf(RecordResolutionError);
    expect(notFound).toMatchObject({ target: OWNER, reason: "not_found" });

    const mismatchCtx = createSDKContext({
      client: context.client,
      fetch: async () => json(200, { id: "did:plc:someoneelse", service: [] }),
    });
    const mismatch = await resolvePds(mismatchCtx, OWNER).catch((e) => e);
    expect(mismatch).toBeInstanceOf(RecordResolutionError);
    expect(mismatch).toMatchObject({ target: OWNER, reason: "invalid" });

    const noPdsCtx = createSDKContext({
      client: context.client,
      didResolver: { resolve: async () => ({ id: OWNER, service: [] }) },
    });
    const noPds = await resolvePds(noPdsCtx, OWNER).catch((e) => e);
    expect(noPds).toBeInstanceOf(RecordResolutionError);
    expect(noPds).toMatchObject({ target: OWNER, reason: "invalid" });

    const downCtx = createSDKContext({
      client: context.client,
      fetch: async () => json(503, { message: "down" }),
    });
    const down = await resolvePds(downCtx, OWNER).catch((e) => e);
    expect(down).toBeInstanceOf(RecordResolutionError);
    expect(down).toMatchObject({ target: OWNER, reason: "unavailable" });
  });

  it.each([
    ["statusCode 410", Object.assign(new Error("gone"), { statusCode: 410 }), "not_found"],
    ["status 404", Object.assign(new Error("missing"), { status: 404 }), "not_found"],
    [
      "a 404 wrapped in a cause",
      new Error("lookup failed", { cause: Object.assign(new Error("missing"), { status: 404 }) }),
      "not_found",
    ],
    [
      "a 410 under an outer 400, as the default resolver wraps a failed request",
      Object.assign(new Error("lookup failed"), {
        status: 400,
        cause: Object.assign(new Error("gone"), { statusCode: 410 }),
      }),
      "not_found",
    ],
    ["statusCode 401", Object.assign(new Error("denied"), { statusCode: 401 }), "invalid"],
    ["status 403", Object.assign(new Error("denied"), { status: 403 }), "invalid"],
    ["statusCode 429", Object.assign(new Error("slow down"), { statusCode: 429 }), "unavailable"],
    [
      "a DNS failure under an outer 400",
      Object.assign(new Error("Invalid hostname"), {
        statusCode: 400,
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND plc.test"), { code: "ENOTFOUND" }),
      }),
      "unavailable",
    ],
  ])("classifies a custom didResolver failure with %s", async (_, failure, reason) => {
    const context = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      didResolver: {
        resolve: async () => {
          throw failure;
        },
      },
    });

    const error = await resolvePds(context, OWNER).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: OWNER, reason });
  });

  it.each([
    [404, "not_found"],
    [410, "not_found"],
    [401, "invalid"],
    [403, "invalid"],
    [429, "unavailable"],
    [500, "unavailable"],
  ])("classifies the default resolver's HTTP %i as %s", async (status, reason) => {
    const context = createSDKContext({
      client: fakePds(() => json(500, {})).context.client,
      fetch: async () => json(status, { message: "x" }),
    });

    const error = await resolvePds(context, OWNER).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: OWNER, reason });
  });
});

describe("tryParseRecordUri", () => {
  it("returns the parts of a record URI", () => {
    expect(tryParseRecordUri(URI)).toEqual({
      atUri: URI,
      did: DID,
      collection: "org.hypercerts.claim.activity",
      rkey: "3k2a4b5c6d7e8",
    });
  });

  it.each([
    "at://alice.example.com/org.hypercerts.claim.activity/3k2a4b5c6d7e8",
    `at://${DID}/org.hypercerts.claim.activity`,
    `at://${DID}`,
    `${URI}/extra`,
    "https://example.com/record",
  ])("returns undefined for %s", (uri) => {
    expect(tryParseRecordUri(uri)).toBeUndefined();
  });
});
