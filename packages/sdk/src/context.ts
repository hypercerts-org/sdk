import { type Client, type DidString, isDidString } from "@atproto/lex";
import type { AtprotoDid, AtprotoDidDocument } from "@atproto-labs/did-resolver";
import { describeValue } from "./internal/describe.js";
import { createDefaultDidResolver } from "./internal/resolve-pds.js";
import { assertSigner, type Signer } from "./signature/signer.js";

/**
 * Shared context passed as the first argument to every SDK operation.
 *
 * @remarks
 * Create it once with {@link createSDKContext} and reuse it for every call. It is frozen and
 * holds only the application's client and a DID resolver: no session, credentials or HTTP client
 * of its own. Create a new context when the application replaces its client, for example after
 * signing in as another account.
 *
 * @example
 * ```ts
 * import { createAttachment } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `input` is the Attachment to write.
 * await createAttachment(context, input);
 * ```
 */
export interface SDKContext {
  /**
   * The application's `@atproto/lex` client. Operations send all their requests through it.
   * Absent only when `cgs.auth` is an API key: such a context has no account of its own.
   */
  readonly client?: Client | undefined;
  /**
   * Finds the DID document of an account other than the client's, to locate its PDS. The
   * resolver passed to {@link createSDKContext}, or the SDK's cached default.
   */
  readonly didResolver: DidDocumentResolver;
  /**
   * The Certified Group Service that organization writes go through, when the context was created
   * with one, with its `did` filled in. See {@link CgsConfig}.
   */
  readonly cgs?: ResolvedCgsConfig | undefined;
  /**
   * The `fetch` implementation used for the SDK's own HTTP requests (reading records from other
   * accounts' PDSes, resolving DID documents with the default resolver, and calling the Certified
   * Group Service). Absent when the caller relies on `globalThis.fetch`.
   */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /**
   * Signs every record the SDK writes as the application. Absent when the context was created
   * without a `signer`. See {@link CreateSDKContextOptions.signer}.
   */
  readonly signer?: Signer | undefined;
}

/**
 * Where the Certified Group Service (CGS) is, for writes to an organization's repository (see
 * {@link WriteOptions}) and for the group membership helpers in `@hypercerts-org/sdk/group`. The
 * same for every organization the service hosts.
 */
export interface CgsConfig {
  /** The service's base URL, for example `https://cgs.example.com`. Requests go to `<url>/xrpc/<method>`. */
  readonly url: string;
  /**
   * The service's DID without a fragment. Default: `did:web:<hostname of url>`, the DID CGS uses
   * unless its operator set a custom `SERVICE_DID`; a port in `url` is dropped, as CGS does. Pass
   * it only for such a custom DID. The SDK appends `#certified_group_service` itself: the token
   * it asks the account's PDS for has that `did#service` reference as its `aud`, which is what
   * an OAuth `rpc:` scope must name.
   */
  readonly did?: DidString | undefined;
  /** How requests to the service are authenticated. Default: `{ kind: "serviceAuth" }`. */
  readonly auth?: CgsAuth | undefined;
}

/** A {@link CgsConfig} as kept on {@link SDKContext.cgs}: `did` is always present. */
export interface ResolvedCgsConfig extends Omit<CgsConfig, "did"> {
  readonly did: DidString;
}

/**
 * How the SDK authenticates to the Certified Group Service.
 *
 * @remarks
 * - `serviceAuth` (default): the signed-in account acts. For each request the SDK asks the client's
 *   PDS for a single-use token.
 * - `apiKey`: the key acts as the group member who created it, limited to the key's scopes and
 *   that member's current role. Needs no client and no PDS round trip, but every write must pass
 *   `{ repo: groupDid }`: a key belongs to one group and the context has no own repository. The
 *   key-accessible group helpers in `@hypercerts-org/sdk/group` (`listGroupMembers`,
 *   `addGroupMember`, `removeGroupMember`, `setGroupMemberRole`) accept a key when it holds the
 *   matching `rpc:<method>` scope and its member has the required role; `listGroupMemberships`
 *   needs a signed-in account and rejects a key context (no key scope exists for it).
 *   Server-side only: a key is a long-lived secret, so store it like a password. The SDK never
 *   logs it and never puts it in an error; messages name only its `cgsk_<ref>` part. The key is
 *   not enumerable on the stored object, and `JSON.stringify` and `console.log` show it as
 *   `cgsk_<ref>.***`, so a logged context does not leak it.
 */
export type CgsAuth =
  | { readonly kind: "serviceAuth" }
  | { readonly kind: "apiKey"; readonly key: string };

/**
 * Resolves a DID to its DID document.
 *
 * @remarks
 * Both of these satisfy it as they are:
 * - an `@atproto-labs/did-resolver` `DidResolver`, which returns the document;
 * - an `@atproto/oauth-client` `IdentityResolver` (`oauthClient.identityResolver`), which returns
 *   `{ did, didDoc, handle }`.
 *
 * The SDK only calls `resolve` with a `did:plc` or `did:web` DID and reads the PDS from the
 * `#atproto_pds` service of the document. It does not check that the document's `id` is the DID
 * it asked for, so the resolver is trusted to do that.
 */
export interface DidDocumentResolver {
  /** Resolve a DID to its document, directly or wrapped in the resolver's `didDoc` field. */
  resolve(did: AtprotoDid): Promise<AtprotoDidDocument | { readonly didDoc: AtprotoDidDocument }>;
}

/** Options for {@link createSDKContext}. */
export interface CreateSDKContextOptions {
  /**
   * A `Client` from `@atproto/lex`. It must be authenticated for operations that write.
   *
   * @remarks
   * Sessions and `@atproto/api` agents are not accepted: wrap a session with
   * `new Client(session)` first.
   */
  client: Client;
  /**
   * Resolves a DID to its DID document. Pass `oauthClient.identityResolver` or your own resolver
   * to reuse its cache and settings; defaults to a resolver that reads `did:plc` from
   * plc.directory and `did:web` from the domain, and keeps documents in memory for up to an hour.
   *
   * @remarks
   * Used to find the PDS of another account when an operation reads a record that account owns
   * (an `{ uri }` of someone else's record). Operations on the client's own repository never
   * call it.
   *
   * The default is created per context, so every call that uses the same context shares its
   * cache, and a document is not fetched again until it expires. A new context starts with an
   * empty cache. Failed lookups are not cached. The default has no way to be pointed at another
   * PLC directory; pass a resolver for that.
   */
  didResolver?: DidDocumentResolver;
  /**
   * The Certified Group Service, needed to write to an organization's repository with
   * `{ repo: orgDid }` and for the group membership helpers in `@hypercerts-org/sdk/group`. Without
   * it such calls throw a TypeError before any request.
   *
   * @remarks
   * Each write request to the service carries a service-auth token that the SDK asks the signed-in
   * account's PDS for (`com.atproto.server.getServiceAuth`, with `aud` set to
   * `<cgs.did>#certified_group_service` and `lxm` set to the method). With OAuth, the session needs
   * one `rpc:` scope per method, because `lxm` must be a full NSID (no `prefix.*`) and `aud` must
   * carry the `#` fragment, written `%23`:
   * `rpc:app.certified.group.repo.applyWrites?aud=did:web:cgs.example.com%23certified_group_service`
   * for creates and for updates that go with other writes (one `applyWrites` request per call, so
   * no `createRecord` scope is needed), and the same for `putRecord` when the session updates a
   * single record, `deleteRecord` when it deletes records (`delete*`, `unlike`, `unrepost`,
   * `unfollow*`) and `uploadBlob` when it uploads files. A session without the scope fails with a
   * {@link ServiceAuthError} that names the missing scope. The service must be `group-service`
   * 0.8.0 or later: it provides `applyWrites` and labels its results
   * `app.certified.group.repo.applyWrites#createResult` and `#updateResult`. Repeating `lxm` in one
   * scope (`rpc?lxm=...&lxm=...&aud=...`) is equivalent. Before contacting CGS the SDK checks that
   * the token names the signed-in DID as `iss`, the requested method as `lxm` and the CGS DID
   * with or without `#certified_group_service` as `aud`. A mismatch raises {@link ServiceAuthError}.
   * `cgs.did` defaults to `did:web:<hostname of cgs.url>`, so the scope names
   * that host unless you set `cgs.did`. The group membership helpers use
   * `app.certified.groups.membership.list`, `app.certified.group.member.list`,
   * `app.certified.group.member.add`, `app.certified.group.member.remove` and
   * `app.certified.group.role.set`, each with its own `rpc:` scope when the context uses a
   * session. To write with an API key instead, see {@link CgsAuth} and
   * {@link ApiKeyContextOptions}.
   */
  cgs?: CgsConfig;
  /**
   * Custom `fetch` implementation for the SDK's own HTTP requests: reading referenced records from
   * other accounts' PDSes, resolving DID documents when `didResolver` is omitted, and calling the
   * Certified Group Service. Defaults to `globalThis.fetch`.
   *
   * @remarks
   * Server-side applications should pass an SSRF-safe `fetch` (for example `safeFetchWrap` from
   * `@atproto-labs/fetch-node`) with a timeout and redirect policy: any account can publish an
   * arbitrary `#atproto_pds` URL in its DID document, and operations that pin a strong reference
   * read from that PDS. Requests through `client` use the client's own transport, and a
   * `didResolver` you pass does its own lookups without this `fetch`.
   *
   * Requests to the Certified Group Service also go through this `fetch`. `safeFetchWrap` blocks
   * `http:`, custom ports and private or loopback addresses, so with a CGS at such an address (a
   * local `http://localhost:3000`, or one on a private network) every CGS write fails as
   * `WriteOutcomeUnknownError` although nothing was sent. Pass a `fetch` that lets the CGS
   * host through, or omit `fetch` in that environment.
   */
  fetch?: typeof globalThis.fetch;
  /**
   * The application's signing key. With it, every record the SDK writes or replaces carries one
   * `app.certified.signature.defs#createdVia` signature: "this application wrote this version of
   * the record". Without it, records are written unsigned.
   *
   * @remarks
   * Server-side only. The signature is worth something only if the key stays with the application:
   * a key in the browser, or a browser calling an endpoint of yours that signs any CID it is given,
   * lets anyone sign records as your application. Use one long-lived key, ideally with a `did:web`
   * on the application's domain as its `key`, so the DID names the application; see {@link Signer}
   * and `signerFromKeypair` in `@hypercerts-org/sdk/signature`.
   *
   * The signature covers the record without its `signatures`, the signer's `key` and the
   * repository the record is written to (the organization's, for `{ repo }` writes). It is made
   * after the record is validated and before its CID is computed, so records that reference it
   * hold the signed CID. When an operation replaces a record (the `update*` functions,
   * `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`,
   * `addActivityToProject`), the old `createdVia` is removed, whether or not there is a signer,
   * because it no longer verifies. Other entries in `signatures` are kept.
   *
   * The signer's `key` is checked here, when the context is created: `createSDKContext` throws a
   * `TypeError` for a `key` that is not a DID verification method reference, including a `did:key`
   * of a type atproto does not support (only secp256k1, `did:key:zQ3s…`, and P-256, `did:key:zDn…`,
   * are; an Ed25519 `did:key:z6Mk…` is not). Before anything is written, the SDK checks what the
   * signer returns, and throws {@link SignatureError} if the signer throws or does not return 64
   * bytes. If `key` is a `did:key`, the signature must also verify against it and be low-S. For
   * any other key (the recommended `did:web`) the SDK makes no network call and checks only the
   * length, so a wrong key or a high-S signature from a KMS is found by the first verifier, not by
   * the SDK. When you set up a `did:web` signer, sign one record with `signRecord` and verify it
   * against the public key in your DID document.
   *
   * Records already in a repository are not signed: only records an operation writes are.
   */
  signer?: Signer;
}

/**
 * Options for a context that writes to a group with a Certified Group Service API key (see
 * {@link CgsAuth}), with no client.
 *
 * @remarks
 * `client` is optional: reads of the group's records go to its own PDS without authentication.
 * If you pass one anyway, writes to the group still use the key, and every write still needs
 * `{ repo: groupDid }`: a context with a key never writes to the client's own repository. For
 * personal writes, use a separate context without `cgs.auth` (or with `serviceAuth`).
 */
export interface ApiKeyContextOptions {
  client?: Client;
  didResolver?: DidDocumentResolver;
  cgs: CgsConfig & { readonly auth: { readonly kind: "apiKey"; readonly key: string } };
  /**
   * Custom `fetch` implementation for the SDK's own HTTP requests (other accounts' PDSes, the
   * default DID resolver, and CGS). Defaults to `globalThis.fetch`. See
   * {@link CreateSDKContextOptions.fetch}.
   */
  fetch?: typeof globalThis.fetch;
  /** Signs every record written to the group. See {@link CreateSDKContextOptions.signer}. */
  signer?: Signer;
}

/**
 * Creates the shared context that SDK operations take as their first argument.
 *
 * @remarks
 * The SDK never logs in, refreshes tokens or stores sessions, and does not create its own HTTP
 * client. The application authenticates and passes in the resulting client.
 *
 * Only the shape is checked: `client` must be an `@atproto/lex` `Client` (an object with an
 * `xrpc()` method). Authentication is not checked; operations that write need an authenticated
 * client. The check is duck-typed rather than `instanceof` so it still works when the
 * application has more than one copy of `@atproto/lex`.
 *
 * `@atproto/lex` is a peer dependency. On pnpm 11 and later, installing it fails with
 * `ERR_PNPM_IGNORED_BUILDS` for `core-js` until `core-js: false` is added to `allowBuilds` in
 * `pnpm-workspace.yaml`.
 *
 * @param options - The application's client and, optionally, a DID resolver, the Certified
 * Group Service for organization writes and a `signer`.
 * @returns A frozen {@link SDKContext} holding `options.client`, the DID resolver and the signer.
 * @throws {@link TypeError} If `client` is missing or has no `xrpc()` method, for example a raw
 * OAuth session or an `@atproto/api` agent, or if `didResolver` is given without a `resolve()`
 * method, for example the OAuth client itself instead of `oauthClient.identityResolver`, or if
 * `fetch` is given and is not a function, or if `signer` is given without a `sign()` method or with a
 * `key` that is not a DID verification method reference (a `did:key` must also be a secp256k1 or
 * P-256 key, not for example an Ed25519 one), or if
 * `cgs` is given without an http(s) `url`, or with a `did` that is not a DID, or with an API key
 * that is malformed, used in a browser (`window` is defined), or sent to a `cgs.url` that is not
 * `https:` (plain `http:` is accepted only for `localhost`, `127.0.0.1` and `[::1]`), or if `client` is missing and `cgs.auth` is not an API key.
 *
 * @example
 * ```ts
 * import { Client } from "@atproto/lex";
 * import { createSDKContext } from "@hypercerts-org/sdk";
 *
 * // `session` comes from the application's own auth code, for example an OAuth session.
 * export const context = createSDKContext({ client: new Client(session) });
 * ```
 *
 * @example Reusing the OAuth client's resolver and its cache
 * ```ts
 * // `oauthClient` is the application's `@atproto/oauth-client` client; `session` comes from it.
 * export const context = createSDKContext({
 *   client: new Client(session),
 *   didResolver: oauthClient.identityResolver,
 * });
 * ```
 *
 * @example Writing to a group with a Certified Group Service API key, server-side, with no client
 * ```ts
 * import { createSDKContext } from "@hypercerts-org/sdk";
 * import { createRights } from "@hypercerts-org/sdk/activity";
 *
 * const context = createSDKContext({
 *   cgs: {
 *     url: "https://cgs.example.com",
 *     // The `key` that `keys.create` returned, kept in the server's secrets.
 *     auth: { kind: "apiKey", key: process.env.CGS_API_KEY! },
 *   },
 * });
 * await createRights(context, rights, { repo: groupDid }); // `rights`, `groupDid`: yours
 * ```
 *
 * @example Forgetting `{ repo }` with an API key throws
 * ```ts
 * await createRights(context, rights); // TypeError: pass `{ repo: groupDid }`; nothing was sent
 * ```
 *
 * @example Signing every record as the application, server-side
 * ```ts
 * import { Secp256k1Keypair } from "@atproto/crypto";
 * import { createSDKContext } from "@hypercerts-org/sdk";
 * import { signerFromKeypair } from "@hypercerts-org/sdk/signature";
 *
 * // `privateKeyBytes` come from the server's secret store, `client` from the application's auth code.
 * const keypair = await Secp256k1Keypair.import(privateKeyBytes);
 * const signer = signerFromKeypair(keypair, "did:web:app.example#signing-key");
 * export const context = createSDKContext({ client, signer });
 * ```
 *
 * @example Passing the session directly throws
 * ```ts
 * createSDKContext({ client: session }); // TypeError: wrap it with `new Client(session)`
 * ```
 */
export function createSDKContext(
  options: CreateSDKContextOptions | ApiKeyContextOptions,
): SDKContext {
  const client: unknown = options?.client;
  const cgs = options?.cgs === undefined ? undefined : checkedCgs(options.cgs);
  // A client may be left out only by a context whose group writes use a key.
  if (client !== undefined || cgs?.auth?.kind !== "apiKey") assertClient(client);
  const customFetch = checkedFetch(options.fetch);
  const signer = options.signer;
  if (signer !== undefined) assertSigner("createSDKContext", signer);
  const didResolver = options.didResolver ?? createDefaultDidResolver(customFetch);
  if (!hasMethod(didResolver, "resolve")) throw notADidResolver(didResolver);
  return Object.freeze({
    ...(client === undefined ? {} : { client }),
    didResolver,
    ...(cgs === undefined ? {} : { cgs }),
    ...(customFetch === undefined ? {} : { fetch: customFetch }),
    ...(signer === undefined ? {} : { signer }),
  });
}

// Duck-typed instead of `instanceof Client`: an application can end up with more than one
// copy of @atproto/lex (or @atproto/lex-client, where `Client` is defined), and `instanceof`
// is false across copies. Every typed `Client` method (`create`, `get`, `uploadBlob`, ...) is
// built on `xrpc`, so it is the one method any real client has. A session or agent has no
// `xrpc` method, and the legacy `@atproto/api` agent exposes `xrpc` as an object.
function assertClient(value: unknown): asserts value is Client {
  if (hasMethod(value, "xrpc")) return;
  throw new TypeError(
    `createSDKContext: \`client\` must be an @atproto/lex Client (an object with an xrpc() method), but received ${describeValue(value)}. ` +
      "The SDK does not accept sessions or agents because authentication stays in your application. " +
      "Authenticate first, then pass `new Client(session)` (imported from @atproto/lex) as `client`.",
  );
}

// A bad CGS URL or DID would only show up as a failed request after the first records were written,
// so it is refused here.
function checkedCgs(value: unknown): ResolvedCgsConfig {
  const { url, did } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const parsed = typeof url === "string" ? tryParseUrl(url) : undefined;
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    throw new TypeError(
      `createSDKContext: \`cgs.url\` must be the http(s) base URL of the Certified Group Service, for example "https://cgs.example.com", but received ${describeValue(url)}.`,
    );
  }
  // Requests go to `<url>/xrpc/<method>`: a query or fragment would swallow the method. Credentials
  // are refused too, and not echoed, so they cannot leak into logs. Path prefixes stay valid.
  if (/[?#]/.test(url as string) || parsed.username !== "" || parsed.password !== "") {
    throw new TypeError(
      'createSDKContext: `cgs.url` must be a base URL without a query string, fragment or credentials, for example "https://cgs.example.com" or "https://example.com/cgs".',
    );
  }
  const serviceDid = did === undefined ? `did:web:${parsed.hostname}` : did;
  if (typeof serviceDid !== "string" || !isDidString(serviceDid)) {
    throw new TypeError(
      `createSDKContext: \`cgs.did\` must be the service's DID (leave it out to use did:web:<CGS host>), for example "did:web:cgs.example.com", but received ${describeValue(did)}.`,
    );
  }
  const auth =
    checkedAuth((value as { auth?: unknown }).auth) ??
    Object.freeze({ kind: "serviceAuth" as const });
  // The key travels in the `x-api-key` header of every request; over plain HTTP anyone on the
  // path could read it. Loopback is the one dev exception: that traffic never leaves the machine.
  if (
    auth.kind === "apiKey" &&
    parsed.protocol !== "https:" &&
    !LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    throw new TypeError(
      `createSDKContext: \`cgs.url\` must use https when \`cgs.auth\` is an API key, because the key is sent in a header of every request, but its scheme is ${parsed.protocol.slice(0, -1)}. Use an https URL. Plain http is accepted only for localhost, 127.0.0.1 and [::1].`,
    );
  }
  return Object.freeze({ url: parsed.href.replace(/\/$/, ""), did: serviceDid, auth });
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

// `cgsk_<ref>.<secret>`. A malformed key is refused here, before any request, and the message never
// repeats what was given: it may be a real secret with a typo. Keys are base64url, so anything
// else is refused here: a character outside ASCII would make `Headers.set` throw a message that
// quotes it, which would put part of the secret in an error.
const API_KEY = /^cgsk_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function checkedAuth(value: unknown): CgsAuth | undefined {
  if (value === undefined) return undefined;
  const { kind, key } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (kind === "serviceAuth") return Object.freeze({ kind });
  if (kind !== "apiKey") {
    throw new TypeError(
      `createSDKContext: \`cgs.auth.kind\` must be "serviceAuth" or "apiKey", but received ${describeValue(kind)}.`,
    );
  }
  // An API key is a long-lived secret, and a page that holds one hands it to every visitor.
  if (typeof window !== "undefined") {
    throw new TypeError(
      "createSDKContext: an API key is a long-lived secret and must not be used in a browser, where anyone can read it. Use it only in server-side code. In the browser, sign in and pass `cgs: { url }` with a `client` instead.",
    );
  }
  if (typeof key !== "string" || !API_KEY.test(key)) {
    const malformed =
      typeof key === "string" ? ` of ${key.length} characters that does not have that form` : "";
    throw new TypeError(
      `createSDKContext: \`cgs.auth.key\` must be a Certified Group Service API key of the form "cgsk_<ref>.<secret>", but received ${describeValue(key)}${malformed}. Use the \`key\` that keys.create returned; it is shown only once.`,
    );
  }
  return redactedApiKeyAuth(key);
}

// The key stays readable as `auth.key` for the SDK, but it is not enumerable and the object
// prints as `cgsk_<ref>.***` through `JSON.stringify` and Node's `util.inspect`, so logging a
// context does not leak it. `Symbol.for` is how Node names its inspect hook; it needs no import.
function redactedApiKeyAuth(key: string): CgsAuth {
  const shown = { kind: "apiKey" as const, key: `${key.slice(0, key.indexOf("."))}.***` };
  const auth = { kind: "apiKey" as const };
  Object.defineProperty(auth, "key", { value: key, enumerable: false });
  Object.defineProperty(auth, "toJSON", { value: () => shown, enumerable: false });
  Object.defineProperty(auth, Symbol.for("nodejs.util.inspect.custom"), {
    value: () => shown,
    enumerable: false,
  });
  return Object.freeze(auth) as CgsAuth;
}

function tryParseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function checkedFetch(value: unknown): typeof globalThis.fetch | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return value as typeof globalThis.fetch;
  throw new TypeError(
    `createSDKContext: \`fetch\` must be a fetch function, but received ${describeValue(value)}. ` +
      "Pass a function with the standard Fetch API signature (for example safeFetchWrap from @atproto-labs/fetch-node), or leave it out to use globalThis.fetch.",
  );
}

// Duck-typed for the same reason as `assertClient`. The common mistake is passing the OAuth client
// itself, which has no `resolve` method; its resolver is `oauthClient.identityResolver`.
function notADidResolver(value: unknown): TypeError {
  return new TypeError(
    `createSDKContext: \`didResolver\` must be an object with a resolve(did) method, but received ${describeValue(value)}. ` +
      "Pass `oauthClient.identityResolver` or a DID resolver from @atproto-labs/did-resolver, or leave it out to use the SDK's cached default.",
  );
}

function hasMethod(value: unknown, name: string): boolean {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, name) === "function"
  );
}
