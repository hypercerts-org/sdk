import { describe, expect, it } from "vitest";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { unfollowAccount, unfollowEntity, unlike, unrepost } from "./index.js";

const RKEY = "3k2a4b5c6d7e8";
const OTHER_ACCOUNT = "did:plc:other456";
const ACTIVITY_URI = `at://${DID}/org.hypercerts.claim.activity/${RKEY}`;

type Context = Parameters<typeof unlike>[0];

// Each undo function, the record it deletes, and the input field that holds that record.
const actions = [
  {
    name: "unfollowAccount",
    collection: "app.certified.graph.follow",
    undo: (context: Context, input: object) => unfollowAccount(context, input as never),
    field: "follow",
  },
  {
    name: "unfollowEntity",
    collection: "app.certified.graph.entityFollow",
    undo: (context: Context, input: object) => unfollowEntity(context, input as never),
    field: "follow",
  },
  {
    name: "unlike",
    collection: "app.certified.feed.like",
    undo: (context: Context, input: object) => unlike(context, input as never),
    field: "like",
  },
  {
    name: "unrepost",
    collection: "app.certified.feed.repost",
    undo: (context: Context, input: object) => unrepost(context, input as never),
    field: "repost",
  },
];

describe.each(actions)("$name", ({ name, collection, undo, field }) => {
  const uri = `at://${DID}/${collection}/${RKEY}`;

  it("refuses the URI of the subject, names itself and says which record to pass, and sends nothing", async () => {
    const { context, requests } = fakeRepo();

    const error = await undo(context, { [field]: { uri: ACTIVITY_URI } }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe(
      `${name}: input.${field}.uri points at a record of type org.hypercerts.claim.activity, but it must be of type ${collection}: ${ACTIVITY_URI}. Pass the URI of the ${collection} record the account created (for example the \`uri\` its create function returned), not the URI of its subject. Nothing was sent.`,
    );
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["with the CID guard when `cid` is given", { cid: CID }, CID],
    ["without a guard when `cid` is not given", {}, undefined],
  ])("deletes the record at the URI, %s, and sends nothing else", async (_, extra, swapRecord) => {
    const { context, requests } = fakeRepo({ deleteRecord: () => json(200, {}) });

    await expect(undo(context, { [field]: { uri, ...extra } })).resolves.toBeUndefined();

    expect(methods(requests)).toEqual(["com.atproto.repo.deleteRecord"]);
    const sent = JSON.parse(new TextDecoder().decode(requests[0]?.body));
    expect(sent).toEqual({ repo: DID, collection, rkey: RKEY, swapRecord });
  });
});

// The checks are shared by the four functions; each function's own field and collection are
// proved by the success cases above, so these run through `unlike` only.
describe("rejected input", () => {
  const collection = "app.certified.feed.like";
  const likeUri = `at://${DID}/${collection}/${RKEY}`;

  it.each([
    [
      "an unknown field",
      { like: { uri: likeUri }, extra: true },
      /has a field the SDK does not know/,
    ],
    ["a DID instead of a record URI", { like: { uri: DID } }, /must be a full record URI/],
    [
      "a handle authority",
      { like: { uri: `at://alice.bsky.social/${collection}/${RKEY}` } },
      /DID/,
    ],
    [
      "a cid that is not a CID",
      { like: { uri: likeUri, cid: "not-a-cid" } },
      /must be a CID string/,
    ],
    [
      "the URI of the liked record, whose collection is another",
      { like: { uri: ACTIVITY_URI } },
      /input\.like\.uri points at a record of type org\.hypercerts\.claim\.activity, but it must be of type app\.certified\.feed\.like/,
    ],
    [
      "a record in another account's repository",
      { like: { uri: `at://${OTHER_ACCOUNT}/${collection}/${RKEY}` } },
      new RegExp(
        `input\\.like\\.uri is in the repository of ${OTHER_ACCOUNT}, but this operation writes to the signed-in account.*deletes only that repository's own app\\.certified\\.feed\\.like records`,
      ),
    ],
  ])("throws TypeError for %s, and sends nothing", async (_, input, message) => {
    const { context, requests } = fakeRepo();

    const error = await unlike(context, input as never).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^unlike: /);
    expect(error.message).toMatch(message);
    expect(requests).toHaveLength(0);
  });
});
