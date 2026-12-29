import type { Client } from "@atproto/lex";
import { describe, expect, it, vi } from "vitest";
import { ServiceAuthError } from "../errors.js";
import { CGS_DID, CGS_URL, fakeServiceToken } from "../test-utils/fake-cgs.js";
import { DID, fakePds, json } from "../test-utils/fake-pds.js";
import { serviceAuth } from "./cgs-auth.js";

it("accepts a token addressed to the bare CGS DID", async () => {
  const lxm = "app.certified.groups.membership.list";
  const token = fakeServiceToken({ iss: DID, aud: CGS_DID, lxm });
  const { context } = fakePds(() => json(200, { token }));
  const auth = serviceAuth(context.client, { url: CGS_URL, did: CGS_DID }, "op");

  expect(await auth.forRequest(lxm)).toEqual({ headers: { authorization: `Bearer ${token}` } });
});

describe("serviceAuth.explainRefusal", () => {
  const auth = serviceAuth(
    {} as Client,
    { url: "https://cgs.test", did: "did:web:cgs.test" },
    "op",
  );
  const refusal = (status: number, cgsMessage: string) => ({
    status,
    cgsMessage,
    repo: "did:plc:group" as const,
    purpose: { mime: "image/png" },
  });

  it("tells a caller whose CGS uses a custom service DID to pass cgs.did", () => {
    const message = auth.explainRefusal(
      "op",
      refusal(401, "jwt audience does not match service did"),
    );

    expect(message).toContain("If this CGS uses a custom service DID, pass cgs.did.");
  });

  it("leaves other refusals to the generic message", () => {
    expect(auth.explainRefusal("op", refusal(401, "Invalid audience"))).toBeUndefined();
    expect(auth.explainRefusal("op", refusal(403, "audience does not match"))).toBeUndefined();
  });

  it("throws ServiceAuthError naming the lxm when getServiceAuth fails", async () => {
    const cause = new Error("missing rpc scope");
    const failingClient = { xrpc: vi.fn().mockRejectedValue(cause) } as unknown as Client;
    const failingAuth = serviceAuth(
      failingClient,
      { url: "https://cgs.test", did: "did:web:cgs.test" },
      "op",
    );

    const err = await failingAuth
      .forRequest("app.certified.group.repo.createRecord", "did:plc:group")
      .catch((e) => e);

    expect(err).toBeInstanceOf(ServiceAuthError);
    expect(err.lxm).toBe("app.certified.group.repo.createRecord");
    expect(err.cause).toBe(cause);
  });
});
