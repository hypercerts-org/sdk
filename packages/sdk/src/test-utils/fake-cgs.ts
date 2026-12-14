import { Client, cidForRawBytes, type LexMap, lexParse, lexStringify } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import type { AtprotoDid } from "@atproto-labs/did-resolver";
import { vi } from "vitest";
import {
  createSDKContext,
  type DidDocumentResolver,
  type ResolvedCgsConfig,
  type SDKContext,
} from "../context.js";
import { DID, json, type RecordedRequest } from "./fake-pds.js";
import { HEAD } from "./fake-repo.js";

export const CGS_URL = "https://cgs.test";
export const CGS_DID = "did:web:cgs.test";
/** The `aud` of the tokens the SDK asks for: CGS's DID with its service id, as an OAuth `rpc:` scope names it. */
export const CGS_AUD = `${CGS_DID}#certified_group_service`;
/** The organization (group) repo, and the PDS that hosts it. */
export const ORG = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
export const ORG_PDS = "https://org-pds.test";

/** A request the fake CGS received. */
export interface CgsRequest {
  /** The method, for example `app.certified.group.repo.applyWrites`. */
  method: string;
  /** The querystring parameters. */
  params: Record<string, string>;
  /** The decoded JSON body; undefined for a blob upload. */
  body: Record<string, unknown> | undefined;
  /** The raw body. */
  bytes: Uint8Array;
  headers: Headers;
}

/** One write of an `applyWrites` request. `$type` ends in `#create` or `#update`. */
export interface CgsWrite {
  $type: string;
  collection: string;
  rkey: string;
  value: LexMap;
}

/** The writes of an `applyWrites` request, in the order they were sent. */
export const writesOf = (request: CgsRequest): CgsWrite[] =>
  (request.body?.writes ?? []) as CgsWrite[];

/** The record of a `putRecord` request. */
export const recordOf = (request: CgsRequest): LexMap => request.body?.record as LexMap;

/** A service-auth token the fake account PDS issued. */
export interface IssuedToken {
  aud: string;
  lxm: string;
  jti: string;
}

export interface FakeCgsOptions {
  /** Records that exist in the org repo, by URI, with their full value. */
  records?: Record<string, LexMap>;
  /**
   * Replaces the fake's answer to a CGS request. Return undefined to let the fake answer. `index` counts
   * CGS requests from 0, across all methods.
   */
  answer?: (request: CgsRequest, index: number) => Response | undefined;
  /**
   * Replaces the fake organization PDS's answer to a read. Return undefined to let the fake answer;
   * `calls` records the read either way.
   */
  answerOrgPds?: (url: URL) => Response | undefined;
  /** Makes the account's PDS refuse `getServiceAuth` when this returns a response; `index` counts token requests from 0. */
  refuseServiceAuth?: (index: number) => Response | undefined;
  /**
   * The context authenticates with this API key and has no client: every request must carry it as
   * `X-API-Key` and no `Authorization`, and the account's PDS is never asked for a token.
   */
  apiKey?: string;
  /**
   * The caller is a member, not an admin (the default caller is an admin, who may do everything).
   * As CGS does for a member: deleting a record that is already gone answers 200 and touches nothing;
   * deleting or replacing an existing record that the caller did not write through this fake answers
   * 403; and any write to a profile or organization collection answers 403. The exception is
   * `putRecord` on a seeded record that has no author row (every seeded record, unless listed in
   * `writtenByOthers`): CGS takes it for a create, so the PDS answers 400 `InvalidSwap`.
   */
  member?: boolean;
  /**
   * The seeded records (by URI) that another member wrote through CGS, so they have an author row
   * that is not the caller's. Only matters with `member`: a `putRecord` on one answers 403, not
   * `InvalidSwap`.
   */
  writtenByOthers?: readonly string[];
}

/** The most writes CGS accepts in one `applyWrites` request. */
const MAX_WRITES = 200;

const uriOf = (repo: string, { collection, rkey }: CgsWrite) =>
  `at://${repo}/${collection}/${rkey}`;

const isCreate = (write: CgsWrite) => write.$type.endsWith("#create");

const singleWriteAction = (isPut: boolean, exists: boolean) => {
  if (!isPut) return "delete";
  return exists ? "update" : "create";
};

/** The collections whose records only an admin may create, update or delete, whatever the key. */
const ADMIN_ONLY_COLLECTIONS: ReadonlySet<string> = new Set([
  "app.bsky.actor.profile",
  "app.certified.actor.profile",
  "app.certified.actor.organization",
]);

/**
 * A fake Certified Group Service with the account's PDS (which issues service-auth tokens) and the
 * organization's PDS (which serves reads) behind it. It replaces the global `fetch`; call
 * `vi.unstubAllGlobals()` after each test.
 *
 * Like the real service it checks that every request carries a token for its own method and
 * audience that was not used before, requires `repo` on the querystring of every request, and stores
 * what is written so later reads see it. `applyWrites` is atomic: CGS checks every write's role
 * first and one refusal (403) applies nothing; a `swapCommit` other than the org PDS's head answers
 * `InvalidSwap`; more than 200 writes answer 400; and a create at a taken key answers HTTP 502, the
 * way CGS turns the PDS's 500, with nothing stored. `putRecord` and `deleteRecord` enforce
 * `swapRecord` (`putRecord` takes `null` for "only if absent") and `swapCommit`.
 */
export function fakeCgs(options: FakeCgsOptions = {}) {
  const store = new Map<string, { cid: string; value: LexMap }>();
  const seed = Object.entries(options.records ?? {}).map(async ([uri, value]) => {
    store.set(uri, { cid: await cidOf(lexParse(JSON.stringify(value))), value });
  });
  const requests: CgsRequest[] = [];
  const tokens: IssuedToken[] = [];
  const used = new Set<string>();
  /** The records a member wrote through this fake, which a member may delete again. */
  const writtenByCaller = new Set<string>();
  /** The seeded records another member wrote through CGS: they have an author row that is not the caller's. */
  const writtenByOthers = new Set(options.writtenByOthers);
  /** Every request, in order, as `<host> <method>`, so a test can see order across services. */
  const calls: string[] = [];
  let tokenCount = 0;
  let tokenRequests = 0;

  const accountPds = (request: RecordedRequest): Response => {
    const url = new URL(request.path, "https://account-pds.test");
    calls.push(`account ${url.pathname.slice(6)}`);
    if (url.pathname.endsWith("com.atproto.server.getServiceAuth")) {
      const refused = options.refuseServiceAuth?.(tokenRequests++);
      if (refused !== undefined) return refused;
      const token: IssuedToken = {
        aud: url.searchParams.get("aud") ?? "",
        lxm: url.searchParams.get("lxm") ?? "",
        jti: `jti-${tokenCount++}`,
      };
      tokens.push(token);
      return json(200, { token: btoa(JSON.stringify(token)) });
    }
    return json(404, { error: "XRPCNotSupported", message: url.pathname });
  };

  const client = new Client({
    did: DID,
    fetchHandler: (path, init) =>
      Promise.resolve(
        accountPds({
          path,
          method: init.method ?? "GET",
          headers: new Headers(init.headers),
          body: undefined,
        }),
      ),
  });
  const cgsConfig: ResolvedCgsConfig = { url: CGS_URL, did: CGS_DID };
  const didResolver: DidDocumentResolver = {
    resolve: () =>
      Promise.resolve({
        id: ORG as AtprotoDid,
        service: [
          { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: ORG_PDS },
        ],
      }),
  };
  const context: SDKContext =
    options.apiKey === undefined
      ? createSDKContext({ client, cgs: cgsConfig, didResolver })
      : createSDKContext({
          cgs: { ...cgsConfig, auth: { kind: "apiKey", key: options.apiKey } },
          didResolver,
        });

  vi.stubGlobal("fetch", async (input: Request | string | URL, init?: RequestInit) => {
    await Promise.all(seed);
    const url = new URL(input instanceof Request ? input.url : String(input));
    const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
    if (url.origin === CGS_URL) return cgs(url, new Headers(init?.headers), bytes);
    if (url.origin === ORG_PDS) return orgPds(url);
    return json(404, { error: "NotFound", message: url.href });
  });

  async function cgs(url: URL, headers: Headers, bytes: Uint8Array): Promise<Response> {
    const method = url.pathname.slice("/xrpc/".length);
    const isBlob = method.endsWith("uploadBlob");
    const request: CgsRequest = {
      method,
      params: Object.fromEntries(url.searchParams),
      body: isBlob ? undefined : (lexParse(new TextDecoder().decode(bytes)) as never),
      bytes,
      headers,
    };
    const index = requests.length;
    requests.push(request);
    calls.push(`cgs ${method}`);
    const refused = checkToken(request);
    if (refused !== undefined) return refused;
    return options.answer?.(request, index) ?? (await handle(request));
  }

  function checkToken({ method, headers }: CgsRequest): Response | undefined {
    if (options.apiKey !== undefined) {
      return headers.get("x-api-key") === options.apiKey && !headers.has("authorization")
        ? undefined
        : json(401, { error: "AuthRequired", message: "Invalid API key" });
    }
    const bearer = headers.get("authorization")?.replace(/^Bearer /, "");
    const token = bearer === undefined ? undefined : (JSON.parse(atob(bearer)) as IssuedToken);
    if (token?.aud !== CGS_AUD || token.lxm !== method) {
      return json(401, { error: "AuthRequired", message: "token not for this method" });
    }
    if (used.has(token.jti)) return json(401, { error: "AuthRequired", message: "jti reused" });
    used.add(token.jti);
    return undefined;
  }

  async function handle({ method, params, body, bytes, headers }: CgsRequest): Promise<Response> {
    if (params.repo !== ORG) {
      return json(400, { error: "InvalidRequest", message: "repo is required" });
    }
    if (method.endsWith("uploadBlob")) {
      return json(200, {
        blob: {
          $type: "blob",
          ref: { $link: (await cidForRawBytes(bytes)).toString() },
          mimeType: headers.get("content-type"),
          size: bytes.byteLength,
        },
      });
    }
    if (method.endsWith("applyWrites")) return applyWrites(body as never);
    const { repo, collection, rkey, record, swapRecord, swapCommit } = body as {
      repo: string;
      collection: string;
      rkey: string;
      record?: LexMap;
      swapRecord?: string | null;
      swapCommit?: string;
    };
    const uri = `at://${repo}/${collection}/${rkey}`;
    const isPut = method.endsWith("putRecord");
    const current = store.get(uri);
    const memberAnswer = answerMember(
      singleWriteAction(isPut, current !== undefined),
      collection,
      uri,
      isPut,
    );
    if (memberAnswer !== undefined) return memberAnswer;
    if (swapRecord !== undefined && swapRecord !== (current?.cid ?? null)) {
      return json(400, { error: "InvalidSwap", message: `Record was at ${current?.cid}` });
    }
    if (swapCommit !== undefined && swapCommit !== HEAD) {
      return json(400, { error: "InvalidSwap", message: `Commit was at ${HEAD}` });
    }
    if (!isPut) {
      store.delete(uri);
      return json(200, {});
    }
    const cid = await cidOf(record as LexMap);
    store.set(uri, { cid, value: record as LexMap });
    writtenByCaller.add(uri);
    return json(200, { uri, cid });
  }

  // All or nothing: every write is authorized and checked before any is stored.
  async function applyWrites(body: {
    repo: string;
    writes: CgsWrite[];
    swapCommit?: string;
  }): Promise<Response> {
    const { repo, writes, swapCommit } = body;
    const refused = refuseWrites(repo, writes, swapCommit) ?? conflictOfWrites(repo, writes);
    if (refused !== undefined) return refused;
    const staged = await Promise.all(
      writes.map(async (write) => ({
        write,
        uri: uriOf(repo, write),
        cid: await cidOf(write.value),
      })),
    );
    const results = staged.map(({ write, uri, cid }) => {
      const type = isCreate(write) ? "createResult" : "updateResult";
      return { $type: `app.certified.group.repo.applyWrites#${type}`, uri, cid };
    });
    for (const { write, uri, cid } of staged) {
      store.set(uri, { cid, value: write.value });
      writtenByCaller.add(uri);
    }
    return json(200, { results });
  }

  // The answer for a request CGS refuses before it looks at any record.
  function refuseWrites(
    repo: string,
    writes: CgsWrite[],
    swapCommit: string | undefined,
  ): Response | undefined {
    if (writes.length > MAX_WRITES) {
      return json(400, { error: "InvalidRequest", message: `Too many writes. Max: ${MAX_WRITES}` });
    }
    for (const write of writes) {
      const action = isCreate(write) ? "create" : "update";
      const refused = answerMember(action, write.collection, uriOf(repo, write));
      if (refused !== undefined) return refused;
    }
    if (swapCommit !== undefined && swapCommit !== HEAD) {
      return json(400, { error: "InvalidSwap", message: `Commit was at ${HEAD}` });
    }
    return undefined;
  }

  // The answer for the first write whose record exists when it must not, or is missing when it must exist.
  function conflictOfWrites(repo: string, writes: CgsWrite[]): Response | undefined {
    for (const write of writes) {
      const exists = store.has(uriOf(repo, write));
      if (isCreate(write) && exists) {
        return json(502, { error: "UpstreamFailure", message: "upstream request failed" });
      }
      if (!isCreate(write) && !exists) {
        return json(400, { error: "InvalidRequest", message: "Record not found" });
      }
    }
    return undefined;
  }

  /**
   * What CGS answers a member who may not make this write; `undefined` when the write goes on.
   * `viaPutRecord`: a record with no author row is then a create to CGS, which sends the PDS
   * `swapRecord: null`, and the PDS refuses to create what exists. `applyWrites` and `deleteRecord`
   * treat the same record as another's and answer 403.
   */
  function answerMember(
    action: "create" | "update" | "delete",
    collection: string,
    uri: string,
    viaPutRecord = false,
  ): Response | undefined {
    if (options.member !== true) return undefined;
    const refused = () => json(403, { error: "Forbidden", message: "requires admin" });
    if (ADMIN_ONLY_COLLECTIONS.has(collection)) return refused();
    if (action === "create") return undefined;
    if (action === "delete" && !store.has(uri)) return json(200, {});
    if (writtenByCaller.has(uri)) return undefined;
    if (viaPutRecord && !writtenByOthers.has(uri)) {
      return json(400, { error: "InvalidSwap", message: "Record already exists" });
    }
    return refused();
  }

  function orgPds(url: URL): Response {
    calls.push(`org ${url.pathname.slice(6)}`);
    const replaced = options.answerOrgPds?.(url);
    if (replaced !== undefined) return replaced;
    if (url.pathname.endsWith("com.atproto.sync.getLatestCommit")) {
      return json(200, { cid: HEAD, rev: "3k2a4b5c6d7e8" });
    }
    if (url.pathname.endsWith("com.atproto.repo.getRecord")) {
      const { searchParams } = url;
      const uri = `at://${searchParams.get("repo")}/${searchParams.get("collection")}/${searchParams.get("rkey")}`;
      const found = store.get(uri);
      if (found === undefined) return json(400, { error: "RecordNotFound", message: "not found" });
      return json(200, { uri, cid: found.cid, value: JSON.parse(lexStringify(found.value)) });
    }
    return json(404, { error: "XRPCNotSupported", message: url.pathname });
  }

  return {
    context,
    /** The CGS settings the context was created with. */
    cgsConfig,
    requests,
    tokens,
    calls,
    /** The org repo's records, by URI. */
    store,
    /** The CGS requests of one method. */
    of: (method: string) => requests.filter((request) => request.method.endsWith(`.${method}`)),
  };
}

// The CID a PDS computes from a value as it decoded it from the wire.
async function cidOf(value: LexMap): Promise<string> {
  return (await cidForLex(value)).toString();
}
