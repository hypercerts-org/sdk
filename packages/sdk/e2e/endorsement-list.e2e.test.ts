import { afterEach, expect, it, vi } from "vitest";
import {
  addEndorsementsToCollection,
  createCollection,
  removeAndRevokeEndorsements,
  removeCollectionItems,
  updateCollection,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../src/collection/index.js";
import { createSDKContext } from "../src/index.js";
import { readE2eEnv } from "./env.js";
import { unique } from "./fixtures.js";
import { addMember, registerGroup } from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import { defined, expectMissing, expectStored, latestCommit, type Ref } from "./records.js";
import { loginAs } from "./session.js";
import { expectOneVerifiedCreatedVia, newSigner } from "./signing.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ref = ({ uri, cid }: Ref) => ({ uri, cid });
const listInput = () => ({ type: "list:endorsements", title: unique("Endorsements") });

it.each(["personal", "group"])(
  "pins signed awards and distinguishes unlinking from revoking in a %s repo",
  async (target) => {
    const env = readE2eEnv();
    redirectPlcDirectory(env.plcUrl);
    const user = await loginAs("user1");
    const other = await loginAs("user2");
    const { signer, didKey } = await newSigner();
    const context = createSDKContext({ client: user.client, cgs: env.cgs, signer });
    const repo = target === "group" ? await registerGroup(user, unique("sdk-e2e", "-")) : user.did;
    const list = await createCollection(context, listInput(), { repo });
    const added = await addEndorsementsToCollection(
      context,
      { collection: ref(list), items: [{ subject: { did: user.did } }] },
      { repo },
    );
    const first = ref(defined(added.awards[0]));
    expect(added.added).toBe(1);
    expect((await expectStored(user.client, added)).items).toEqual([{ itemIdentifier: first }]);
    await expectOneVerifiedCreatedVia(await expectStored(user.client, first), repo, didKey);
    const unlinked = await removeCollectionItems(
      context,
      { collection: ref(added), items: [{ uri: first.uri }] },
      { repo },
    );
    await expectStored(user.client, first);
    const mixed = await addEndorsementsToCollection(
      context,
      {
        collection: ref(unlinked),
        definitionUri: defined(added.definition).uri,
        items: [{ subject: { did: other.did } }, { award: first, weight: "2" }],
      },
      { repo },
    );
    const second = ref(defined(mixed.awards[0]));
    expect(mixed.added).toBe(2);
    expect(mixed.awards).toEqual([
      { ...second, created: true },
      { ...first, created: false },
    ]);
    expect((await expectStored(user.client, mixed)).items).toEqual([
      { itemIdentifier: second },
      { itemIdentifier: first, itemWeight: "2" },
    ]);
    await expectOneVerifiedCreatedVia(await expectStored(user.client, second), repo, didKey);
    const result = await removeAndRevokeEndorsements(
      context,
      { collection: ref(mixed), awards: [second] },
      { repo },
    );
    expect(result).toMatchObject({ removed: 1, revoked: [second] });
    expect((await expectStored(user.client, result)).items).toEqual([
      { itemIdentifier: first, itemWeight: "2" },
    ]);
    await expectMissing(user.client, second.uri);
    await expectStored(user.client, first);

    // Drop the reply after the server commits. Sending the batch again could affect another version.
    const send = globalThis.fetch;
    let submissions = 0;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await send(...args);
      if (new URL(response.url).pathname.endsWith("applyWrites")) {
        submissions++;
        await response.text();
        throw new Error("lost reply");
      }
      return response;
    });
    const failure = await removeAndRevokeEndorsements(
      context,
      { collection: ref(result), awards: [first] },
      { repo },
    ).catch((e) => e);
    expect(failure).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(submissions).toBe(1);
    expect(failure.attempted).toContainEqual(first);
    await expectMissing(user.client, first.uri);
    const updated = defined<Ref>(failure.attempted.find((r: Ref) => r.uri === list.uri));
    expect((await expectStored(user.client, updated)).items).toEqual([]);
  },
);

it.each(["personal", "group"])(
  "rejects a concurrent edit without issuing an award in a %s repo",
  async (target) => {
    redirectPlcDirectory(readE2eEnv().plcUrl);
    const user = await loginAs("user1");
    const repo = target === "group" ? await registerGroup(user, unique("sdk-e2e", "-")) : user.did;
    const list = await createCollection(user.context, listInput(), { repo });
    const send = globalThis.fetch;
    let edit: Ref | undefined;
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname.endsWith("applyWrites")) {
        edit = await updateCollection(
          user.context,
          { collection: ref(list), title: unique("Edited") },
          { repo },
        );
      }
      return send(input, init);
    });
    const failure = await addEndorsementsToCollection(
      user.context,
      { collection: ref(list), items: [{ subject: { did: user.did } }] },
      { repo },
    ).catch((e) => e);
    expect(failure).toBeInstanceOf(WriteRejectedError);
    expect(failure.code).toBe("InvalidSwap");
    await expectStored(user.client, defined(edit));
    expect(failure.attempted.length).toBeGreaterThan(1);
    for (const entry of failure.attempted)
      if (entry.uri !== list.uri) await expectMissing(user.client, entry.uri);
  },
);

it("denies a member editing the owner's list without creating an award or definition", async () => {
  redirectPlcDirectory(readE2eEnv().plcUrl);
  const user = await loginAs("user1");
  const member = await loginAs("user2");
  const repo = await registerGroup(user, unique("sdk-e2e", "-"));
  await addMember(user, repo, member, "member");
  const list = await createCollection(user.context, listInput(), { repo });
  const head = await latestCommit(repo);
  await expect(
    addEndorsementsToCollection(
      member.context,
      { collection: ref(list), items: [{ subject: { did: user.did } }] },
      { repo },
    ),
  ).rejects.toBeInstanceOf(WriteRejectedError);
  expect(await latestCommit(repo)).toEqual(head);
  await expectStored(user.client, list);
});

it("leaves a personal list unchanged when the session cannot submit the batch", async () => {
  const owner = await loginAs("user1");
  const user = await loginAs("user1", (path, init) => {
    if (!path.includes("repo.applyWrites")) return init;
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    return { ...init, headers };
  });
  const list = await createCollection(owner.context, listInput());
  const head = await latestCommit(owner.did);
  await expect(
    addEndorsementsToCollection(user.context, {
      collection: ref(list),
      items: [{ subject: { did: user.did } }],
    }),
  ).rejects.toBeInstanceOf(WriteRejectedError);
  expect(await latestCommit(owner.did)).toEqual(head);
  await expectStored(owner.client, list);
});
