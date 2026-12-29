import { afterEach, expect, it, vi } from "vitest";
import { endorse, WriteRejectedError } from "../src/badge/index.js";
import { readE2eEnv } from "./env.js";
import { unique } from "./fixtures.js";
import { registerGroup, watchCgs } from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import { deleteStored, expectStored } from "./records.js";
import { loginAs } from "./session.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["personal", "group"])(
  "guards concurrent first endorsements for a %s repository",
  async (target) => {
    redirectPlcDirectory(readE2eEnv().plcUrl);
    // Both writers have finished discovery before either request reaches the service.
    let arrived = 0;
    const ready = Promise.withResolvers<void>();
    async function waitForBoth() {
      if (++arrived === 2) ready.resolve();
      await ready.promise;
    }
    const user = await loginAs("user2", async (path, init) => {
      if (path.includes("repo.applyWrites")) await waitForBoth();
      return init;
    });
    const repo = target === "group" ? await registerGroup(user, unique("sdk-e2e", "-")) : user.did;
    if (target === "group")
      watchCgs(async (request) => {
        if (request.nsid.endsWith("applyWrites")) await waitForBoth();
      });
    const input = { subjects: [{ did: user.did }] };
    const calls = await Promise.allSettled([
      endorse(user.context, input, { repo }),
      endorse(user.context, input, { repo }),
    ]);
    const successful = calls.filter((c) => c.status === "fulfilled");
    expect(successful).toHaveLength(1);
    const failure = calls.find((c) => c.status === "rejected");
    expect(failure?.reason).toBeInstanceOf(WriteRejectedError);
    expect(failure?.reason).toMatchObject({ code: "InvalidSwap" });
    const result = successful[0]?.value;
    if (!result?.definition.created) throw new Error("Expected one new definition");
    const { uri, cid } = result.definition;
    expect(await expectStored(user.client, result.definition)).toMatchObject({
      title: "Endorsement",
      badgeType: "endorsement",
    });
    const repeat = await endorse(user.context, { ...input, definitionUri: uri }, { repo });
    const discovered = await endorse(user.context, input, { repo });
    for (const next of [repeat, discovered])
      expect(next.definition).toEqual({ uri, cid, created: false });
    for (const award of [...result.awards, ...repeat.awards, ...discovered.awards]) {
      expect(await expectStored(user.client, award)).toMatchObject({ badge: { uri, cid } });
      if (target === "personal") await deleteStored(user.client, award.uri);
    }
    if (target === "personal") await deleteStored(user.client, uri);
  },
);
