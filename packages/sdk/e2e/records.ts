import {
  type CidString,
  type Client,
  type DidString,
  isDidString,
  isNsidString,
  isPlainObject,
  isTypedBlobRef,
  type LexMap,
  type NsidString,
  type TypedBlobRef,
} from "@atproto/lex";
import * as organization from "@hypercerts-org/lexicon/app/certified/actor/organization";
import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import * as badgeAward from "@hypercerts-org/lexicon/app/certified/badge/award";
import * as badgeDefinition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import * as badgeResponse from "@hypercerts-org/lexicon/app/certified/badge/response";
import * as like from "@hypercerts-org/lexicon/app/certified/feed/like";
import * as repost from "@hypercerts-org/lexicon/app/certified/feed/repost";
import * as entityFollow from "@hypercerts-org/lexicon/app/certified/graph/entityFollow";
import * as follow from "@hypercerts-org/lexicon/app/certified/graph/follow";
import * as location from "@hypercerts-org/lexicon/app/certified/location";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as contribution from "@hypercerts-org/lexicon/org/hypercerts/claim/contribution";
import * as contributorInformation from "@hypercerts-org/lexicon/org/hypercerts/claim/contributorInformation";
import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import * as feature from "@hypercerts-org/lexicon/org/hypercerts/entity/feature";
import * as fundingReceipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import * as vocabularyTag from "@hypercerts-org/lexicon/org/hypercerts/vocab/tag";
import * as workScopeTag from "@hypercerts-org/lexicon/org/hypercerts/workscope/tag";
import { expect } from "vitest";
import { readE2eEnv } from "./env.js";

/** A strong reference: a record's URI and the CID of one version of it. */
export interface Ref {
  uri: string;
  cid: string;
}

/** Narrows a value a test has just shown to exist, such as an element of a result's array. */
export function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected a value but got undefined.");
  return value;
}

function parseRecordUri(uri: string): { did: DidString; collection: NsidString; rkey: string } {
  const [, did, collection, rkey] = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri) ?? [];
  if (!isDidString(did) || !isNsidString(collection) || !rkey) {
    throw new Error(`Expected at://<did>/<collection>/<rkey>, got ${uri}.`);
  }
  return { did, collection, rkey };
}

/**
 * Reads the record at `ref.uri` from the PDS and checks that it stores the version `ref.cid` names.
 * Returns the stored value.
 */
export async function expectStored(reader: Client, ref: Ref): Promise<LexMap> {
  const { did, collection, rkey } = parseRecordUri(ref.uri);
  const { body } = await reader.getRecord(collection, rkey, { repo: did });
  expect(body.uri).toBe(ref.uri);
  expect(body.cid).toBe(ref.cid);
  expect(body.value.$type).toBe(collection);
  return body.value;
}

/**
 * Checks that the PDS holds no record at `uri`. A record that is gone is not an error for a delete,
 * but reading it is: `getRecord` answers `RecordNotFound`.
 */
export async function expectMissing(reader: Client, uri: string): Promise<void> {
  const { did, collection, rkey } = parseRecordUri(uri);
  await expect(reader.getRecord(collection, rkey, { repo: did })).rejects.toMatchObject({
    error: "RecordNotFound",
  });
}

/**
 * Deletes the record at `uri` from the client's repo, for a test to clean up after itself. Succeeds
 * when the record is already gone.
 */
export async function deleteStored(client: Client, uri: string): Promise<void> {
  const { did, collection, rkey } = parseRecordUri(uri);
  await client.deleteRecord(collection, rkey, { repo: did });
}

/** Every strong reference inside a record value, at any depth. */
export function strongRefsIn(value: unknown): Ref[] {
  if (Array.isArray(value)) return value.flatMap(strongRefsIn);
  if (!isPlainObject(value)) return [];
  const nested = Object.values(value).flatMap(strongRefsIn);
  const { uri, cid } = value;
  const isRef = typeof uri === "string" && uri.startsWith("at://") && typeof cid === "string";
  return isRef ? [{ uri, cid }, ...nested] : nested;
}

/**
 * Checks that every strong reference inside `record` points at a record the PDS stores with
 * exactly the referenced CID, and returns the references it found.
 */
export async function expectReferencesResolve(reader: Client, record: LexMap): Promise<Ref[]> {
  const refs = strongRefsIn(record);
  await Promise.all(refs.map((ref) => expectStored(reader, ref)));
  return refs;
}

/** The collections the SDK creates records in, named by the lexicon packages, not retyped here. */
export const collections = {
  activity: activity.main.$type,
  rights: rights.main.$type,
  location: location.main.$type,
  profile: profile.main.$type,
  organization: organization.main.$type,
  contributorInformation: contributorInformation.main.$type,
  contribution: contribution.main.$type,
  vocabularyTag: vocabularyTag.main.$type,
  workScopeTag: workScopeTag.main.$type,
  feature: feature.main.$type,
  fundingReceipt: fundingReceipt.main.$type,
  collection: collection.main.$type,
  follow: follow.main.$type,
  entityFollow: entityFollow.main.$type,
  like: like.main.$type,
  repost: repost.main.$type,
  badgeDefinition: badgeDefinition.main.$type,
  badgeAward: badgeAward.main.$type,
  badgeResponse: badgeResponse.main.$type,
} as const;

/**
 * The CID of `did`'s latest commit, as the sandbox PDS reports it (`com.atproto.sync.getLatestCommit`,
 * public and unauthenticated). This is what a caller passes as `swapCommit`.
 */
export async function latestCommit(did: DidString): Promise<CidString> {
  const url = new URL("/xrpc/com.atproto.sync.getLatestCommit", readE2eEnv().pdsUrl);
  url.searchParams.set("did", did);
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const { cid } = (await response.json()) as { cid: CidString };
  return cid;
}

/** The number of records of `collection` in the client's repo. */
export async function countRecords(client: Client, collection: NsidString): Promise<number> {
  let count = 0;
  let cursor: string | undefined;
  do {
    const { body } = await client.listRecords(collection, {
      repo: client.assertDid,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    count += body.records.length;
    cursor = body.cursor;
  } while (cursor !== undefined);
  return count;
}

/** How many records the client's repo holds in each of the collections the SDK writes to. */
export async function snapshotCounts(client: Client) {
  const entries = await Promise.all(
    Object.entries(collections).map(async ([name, collection]) => [
      name,
      await countRecords(client, collection),
    ]),
  );
  return Object.fromEntries(entries) as Record<keyof typeof collections, number>;
}

/** The blob reference a stored record holds in `value[field]`, for example `smallBlob.blob`. */
export function blobIn(value: unknown, field: "blob" | "image" | "icon"): TypedBlobRef {
  const blob = isPlainObject(value) ? value[field] : undefined;
  if (!isTypedBlobRef(blob)) throw new Error(`Expected a blob reference in \`${field}\`.`);
  return blob;
}

/** Checks that the PDS serves the blob `ref` of `did` with the same bytes that were uploaded. */
export async function expectBlobServed(
  reader: Client,
  did: DidString,
  blob: TypedBlobRef,
  bytes: Uint8Array,
): Promise<void> {
  expect(blob.size).toBe(bytes.byteLength);
  const { body } = await reader.getBlob(did, blob.ref.toString() as CidString);
  expect(new Uint8Array(body)).toEqual(bytes);
}
