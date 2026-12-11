// The SDK's own tsconfig has no Node types (`types: []`); only this test needs `util`.
// @ts-expect-error TS2591: no @types/node in this package.
import { inspect } from "node:util";
import { P256Keypair, Secp256k1Keypair } from "@atproto/crypto";
import { Client } from "@atproto/lex";
import { createDidResolver, type DidResolver, DidResolverCommon } from "@atproto-labs/did-resolver";
import type { IdentityResolver } from "@atproto-labs/identity-resolver";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext } from "./context.js";
import * as rootEntry from "./index.js";
import { signerFromKeypair } from "./signature/index.js";

const client = new Client({ service: "https://pds.example.test" });

describe("createSDKContext", () => {
  it("retains the client it was given", () => {
    const context = createSDKContext({ client });

    expect(context.client).toBe(client);
  });

  it("returns a frozen context", () => {
    const context = createSDKContext({ client });

    expect(Object.isFrozen(context)).toBe(true);
  });

  it("keeps a validated cgs, with a trailing slash removed from its URL", () => {
    const context = createSDKContext({
      client,
      cgs: { url: "https://cgs.example.test/", did: "did:web:cgs.example.test" },
    });

    expect(context.cgs).toEqual({
      url: "https://cgs.example.test",
      did: "did:web:cgs.example.test",
      auth: { kind: "serviceAuth" },
    });
  });

  it("keeps a path prefix in the cgs URL", () => {
    const context = createSDKContext({
      client,
      cgs: { url: "https://example.test/cgs/", did: "did:web:cgs.example.test" },
    });

    expect(context.cgs?.url).toBe("https://example.test/cgs");
  });

  it("defaults cgs.did to did:web:<hostname of cgs.url>, dropping a port", () => {
    expect(createSDKContext({ client, cgs: { url: "https://cgs.example.test" } }).cgs?.did).toBe(
      "did:web:cgs.example.test",
    );
    expect(createSDKContext({ client, cgs: { url: "http://localhost:3000/base/" } }).cgs?.did).toBe(
      "did:web:localhost",
    );
  });

  it("uses an explicit cgs.did over the default", () => {
    const cgs = { url: "https://cgs.example.test", did: "did:web:custom.example" } as const;

    expect(createSDKContext({ client, cgs }).cgs?.did).toBe("did:web:custom.example");
  });

  it("has no cgs unless one is given", () => {
    expect(createSDKContext({ client }).cgs).toBeUndefined();
  });

  it.each([
    ["a URL that is not http(s)", { url: "ftp://cgs.test", did: "did:web:cgs.test" }, "cgs.url"],
    ["a URL that does not parse", { url: "cgs.test", did: "did:web:cgs.test" }, "cgs.url"],
    ["a handle as the DID", { url: "https://cgs.test", did: "cgs.test" }, "cgs.did"],
    [
      "a DID with a service fragment",
      { url: "https://cgs.test", did: "did:web:cgs.test#certified_group_service" },
      "cgs.did",
    ],
    ["no URL", { did: "did:web:cgs.test" }, "cgs.url"],
    [
      "a URL with a query",
      { url: "https://cgs.test?region=us", did: "did:web:cgs.test" },
      "cgs.url",
    ],
    [
      "a URL with an empty query",
      { url: "https://cgs.test/?", did: "did:web:cgs.test" },
      "cgs.url",
    ],
    ["a URL with a fragment", { url: "https://cgs.test/#x", did: "did:web:cgs.test" }, "cgs.url"],
    ["a URL with credentials", { url: "https://u:p@cgs.test", did: "did:web:cgs.test" }, "cgs.url"],
  ])("throws a TypeError for cgs with %s", (_name, cgs, field) => {
    // @ts-expect-error The point is to reject what the types already forbid.
    expect(() => createSDKContext({ client, cgs })).toThrow(new RegExp(`\\\`${field}\\\``));
  });

  it("recognises a client by its xrpc() method, not by instanceof", () => {
    // A second installed copy of @atproto/lex defines its own `Client` class, so `instanceof` fails.
    const foreignClient = { xrpc: () => Promise.resolve() };

    // @ts-expect-error A structural lookalike is not assignable to the nominal `Client` type.
    const context = createSDKContext({ client: foreignClient });

    expect(context.client).toBe(foreignClient);
  });

  it.each([
    ["no options", undefined],
    ["no client", {}],
    ["a null client", { client: null }],
    [
      "an OAuth-session-like object",
      { client: { did: "did:plc:example", fetchHandler: () => undefined } },
    ],
    ["a legacy @atproto/api agent, whose `xrpc` is an object", { client: { xrpc: {} } }],
  ] satisfies Array<[string, unknown]>)(
    "rejects %s with a message that says how to fix it",
    (_, options) => {
      // @ts-expect-error The options are deliberately not `CreateSDKContextOptions`.
      const create = () => createSDKContext(options);

      expect(create).toThrow(TypeError);
      expect(create).toThrow(/must be an @atproto\/lex Client/);
      expect(create).toThrow(/new Client\(session\)/);
    },
  );

  it("accepts a DidResolver or an oauth client's IdentityResolver as they are", () => {
    // These assignments are the test: they fail to compile if either type stops fitting.
    const didResolvers: DidResolver<"plc" | "web">[] = [
      new DidResolverCommon(),
      createDidResolver({}),
    ];
    const identityResolver: IdentityResolver = {
      resolve: () => Promise.reject(new Error("not called")),
    };

    for (const didResolver of [...didResolvers, identityResolver]) {
      expect(createSDKContext({ client, didResolver }).didResolver).toBe(didResolver);
    }
  });

  it.each([
    ["the oauth client instead of its identityResolver", { identityResolver: { resolve() {} } }],
    ["a function", () => undefined],
  ])(
    "rejects a didResolver that is %s with a message that says how to fix it",
    (_, didResolver) => {
      // @ts-expect-error Deliberately not a `DidDocumentResolver`.
      const create = () => createSDKContext({ client, didResolver });

      expect(create).toThrow(TypeError);
      expect(create).toThrow(/`didResolver` must be an object with a resolve\(did\) method/);
      expect(create).toThrow(/oauthClient\.identityResolver/);
    },
  );
});

describe("createSDKContext with a signer", () => {
  const sign = () => Promise.resolve(new Uint8Array(64));

  it("keeps the signer, and works with a CGS API key and no client", () => {
    const signer = { key: "did:web:app.example#signing-key", sign };

    expect(createSDKContext({ client, signer }).signer).toBe(signer);
    const withKey = createSDKContext({
      signer,
      cgs: { url: "https://cgs.example.test", auth: { kind: "apiKey", key: "cgsk_ref.secret" } },
    });
    expect(withKey.signer).toBe(signer);
  });

  it.each([
    ["secp256k1", () => Secp256k1Keypair.create()],
    ["P-256", () => P256Keypair.create()],
  ])("accepts a did:key signer for a %s keypair", async (_name, create) => {
    const signer = signerFromKeypair(await create());

    expect(createSDKContext({ client, signer }).signer).toBe(signer);
  });

  it.each([
    ["no sign method", { key: "did:web:app.example#signing-key" }, "sign(cidBytes)"],
    ["a key without a fragment", { key: "did:web:app.example", sign }, "signer.key"],
    ["a handle as the key", { key: "app.example#signing-key", sign }, "signer.key"],
    [
      "a did:key with another fragment",
      { key: "did:key:zQ3sh#other", sign },
      "fragment of a did:key",
    ],
    [
      "an Ed25519 did:key",
      {
        key: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK#z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
        sign,
      },
      "did:key for a key type atproto does not support",
    ],
    [
      "a key over 512 characters",
      { key: `did:web:app.example#${"k".repeat(500)}`, sign },
      "a key may be at most 512 UTF-8 bytes (got 520)",
    ],
    [
      "a key over 512 UTF-8 bytes with fewer than 512 characters",
      { key: `did:web:app.example#${"é".repeat(250)}`, sign },
      "a key may be at most 512 UTF-8 bytes (got 520)",
    ],
  ])("throws a TypeError for a signer with %s", (_name, signer, message) => {
    // @ts-expect-error The point is to reject what the types already forbid.
    expect(() => createSDKContext({ client, signer })).toThrow(message);
  });
});

describe("createSDKContext with a CGS API key", () => {
  const cgs = { url: "https://cgs.test", did: "did:web:cgs.test" } as const;
  const key = "cgsk_ref123.s3cr3tValue";
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("needs no client and keeps the key frozen on cgs.auth", () => {
    const context = createSDKContext({ cgs: { ...cgs, auth: { kind: "apiKey", key } } });

    expect(context.client).toBeUndefined();
    expect(context.cgs?.auth).toMatchObject({ kind: "apiKey", key });
    expect(Object.isFrozen(context.cgs?.auth)).toBe(true);
  });

  it("does not show the key through JSON.stringify or util.inspect", () => {
    const context = createSDKContext({ cgs: { ...cgs, auth: { kind: "apiKey", key } } });

    for (const text of [
      JSON.stringify(context),
      inspect(context, { depth: 10 }),
      inspect(context.cgs?.auth),
    ]) {
      expect(text).not.toContain("s3cr3tValue");
      expect(text).toContain("cgsk_ref123.***");
    }
  });

  it("defaults to service auth and accepts it explicitly", () => {
    expect(createSDKContext({ client, cgs }).cgs?.auth).toEqual({ kind: "serviceAuth" });
    expect(
      createSDKContext({ client, cgs: { ...cgs, auth: { kind: "serviceAuth" } } }).cgs?.auth,
    ).toEqual({ kind: "serviceAuth" });
  });

  it("still needs a client when the auth is not a key", () => {
    // @ts-expect-error `client` is optional only with an API key.
    expect(() => createSDKContext({ cgs })).toThrow(/client/);
    // @ts-expect-error Same with explicit service auth.
    expect(() => createSDKContext({ cgs: { ...cgs, auth: { kind: "serviceAuth" } } })).toThrow(
      /client/,
    );
  });

  it.each([
    ["no prefix", "ref123.secret"],
    ["no dot", "cgsk_ref123secret"],
    ["no secret", "cgsk_ref123."],
    ["no ref", "cgsk_.secret"],
    ["whitespace", "cgsk_ref123.sec ret"],
    ["a non-ASCII character", "cgsk_ref123.s3cr€tValue"],
  ])("rejects a key with %s without repeating it", (_name, bad) => {
    const attempt = () => createSDKContext({ cgs: { ...cgs, auth: { kind: "apiKey", key: bad } } });

    expect(attempt).toThrow(TypeError);
    expect(attempt).toThrow(/cgsk_<ref>\.<secret>/);
    expect(attempt).not.toThrow(new RegExp(bad.replace(".", "\\.")));
  });

  it("refuses a key for a plain-http URL before any request, without repeating the key", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const attempt = () =>
      createSDKContext({
        cgs: { url: "http://cgs.example.com", auth: { kind: "apiKey", key } },
      });

    expect(attempt).toThrow(TypeError);
    expect(attempt).toThrow(/must use https/);
    expect(attempt).not.toThrow(/s3cr3tValue/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"])(
    "accepts a key for the loopback URL %s",
    (url) => {
      expect(
        createSDKContext({ cgs: { url, did: cgs.did, auth: { kind: "apiKey", key } } }).cgs?.url,
      ).toBe(url);
    },
  );

  it("does not accept a lookalike of a loopback host", () => {
    expect(() =>
      createSDKContext({
        cgs: { url: "http://localhost.evil.example", auth: { kind: "apiKey", key } },
      }),
    ).toThrow(/must use https/);
  });

  it("still accepts plain http for service auth, which sends no long-lived secret", () => {
    expect(createSDKContext({ client, cgs: { url: "http://cgs.test" } }).cgs?.url).toBe(
      "http://cgs.test",
    );
  });

  it("refuses a key in a browser", () => {
    vi.stubGlobal("window", {});

    expect(() => createSDKContext({ cgs: { ...cgs, auth: { kind: "apiKey", key } } })).toThrow(
      /must not be used in a browser/,
    );
  });

  it("retains a custom fetch function and rejects non-function values", () => {
    const customFetch: typeof globalThis.fetch = () => Promise.reject(new Error("unused"));
    const withClient = createSDKContext({ client, fetch: customFetch });
    const withKey = createSDKContext({
      cgs: { ...cgs, auth: { kind: "apiKey", key } },
      fetch: customFetch,
    });

    expect(withClient.fetch).toBe(customFetch);
    expect(withKey.fetch).toBe(customFetch);
    expect(createSDKContext({ client }).fetch).toBeUndefined();

    // @ts-expect-error Deliberately not a fetch function.
    const invalid = () => createSDKContext({ client, fetch: "not-a-function" });
    expect(invalid).toThrow(TypeError);
    expect(invalid).toThrow(/`fetch` must be a fetch function/);
  });
});

describe("root entrypoint error exports", () => {
  it("exports all WriteError subclasses and pre-write error classes from the package root", () => {
    expect(rootEntry.WriteError).toBeTypeOf("function");
    expect(rootEntry.WriteRejectedError).toBeTypeOf("function");
    expect(rootEntry.RecordAlreadyExistsError).toBeTypeOf("function");
    expect(rootEntry.WriteOutcomeUnknownError).toBeTypeOf("function");
    expect(rootEntry.WriteResultMismatchError).toBeTypeOf("function");
    expect(rootEntry.PartialWriteError).toBeTypeOf("function");
    expect(rootEntry.ServiceAuthError).toBeTypeOf("function");
    expect(rootEntry.PermissionError).toBeTypeOf("function");
    expect(rootEntry.RecordResolutionError).toBeTypeOf("function");
    expect(rootEntry.SignatureError).toBeTypeOf("function");
  });

  it("exports the root's RecordResolutionError and SignatureError from every subpath whose operations can throw them", async () => {
    // Each can read a record, the repository head or whether a key is free before writing, and
    // signs what it writes when the context has a signer.
    const subpaths = await Promise.all([
      import("./activity/index.js"),
      import("./actor/index.js"),
      import("./badge/index.js"),
      import("./collection/index.js"),
      import("./context-records/index.js"),
      import("./feature/index.js"),
      import("./organization/index.js"),
      import("./project/index.js"),
      import("./social/index.js"),
      import("./tag/index.js"),
    ]);
    for (const entry of subpaths) {
      expect(entry.RecordResolutionError).toBe(rootEntry.RecordResolutionError);
      expect(entry.SignatureError).toBe(rootEntry.SignatureError);
    }
  });
});
