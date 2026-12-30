import type { l } from "@atproto/lex";
import type * as linearDocument from "@hypercerts-org/lexicon/pub/leaflet/pages/linearDocument";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createSDKContext, InvalidInputError, type SDKContext } from "./index.js";
import { createOrganization } from "./organization/index.js";
import {
  createProject,
  InvalidInputError as InvalidProjectInput,
  type LeafletDocument,
  type LeafletDocumentInput,
  updateProject,
} from "./project/index.js";
import { CID, DID } from "./test-utils/fake-pds.js";
import { fakeRepo, writeOf } from "./test-utils/fake-repo.js";
import { png } from "./test-utils/records.js";

const text = { title: "Trees", shortDescription: "Planting trees" };
const ORG = "did:plc:org";

describe("InvalidInputError", () => {
  it.each([
    ["a schema refuses", { ...text, title: 5 }],
    ["the lexicon refuses", { ...text, title: "x".repeat(81) }],
    ["a rule of the SDK refuses", { ...text, activities: [] }],
  ])("is thrown for input %s, and is a TypeError too", async (_, input) => {
    const { context, requests } = fakeRepo();

    const error = await createProject(context, input as never).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InvalidInputError);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).toMatchObject({ name: "InvalidInputError" });
    expect(InvalidProjectInput).toBe(InvalidInputError);
    expect(requests).toEqual([]);
  });

  it("holds the path of a problem a schema found", async () => {
    const error = await createProject(fakeRepo().context, { ...text, langs: [1] } as never).catch(
      (e: unknown) => e,
    );

    expect(error).toMatchObject({ cause: { issues: [{ path: ["langs", 0] }] } });
  });

  it("is not thrown for a context that is not set up, which no user can fix", async () => {
    const error = await createProject(fakeRepo().context, text, { repo: ORG }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(InvalidInputError);
    expect(() => createSDKContext({ client: {} as never })).not.toThrow(InvalidInputError);
  });
});

describe("a Leaflet document as JSON", () => {
  it("keeps LeafletDocument compatible with consumers of the native lexicon type", () => {
    expectTypeOf<LeafletDocument>().toEqualTypeOf<l.$Typed<linearDocument.Main>>();
    expectTypeOf<LeafletDocument>().toExtend<LeafletDocumentInput>();
  });

  // What an editor holds after `lexToJson(await uploadBlob(...))`, sent from a browser.
  const document: LeafletDocumentInput = {
    $type: "pub.leaflet.pages.linearDocument",
    blocks: [
      {
        block: {
          $type: "pub.leaflet.blocks.image",
          image: { $type: "blob", ref: { $link: CID }, mimeType: "image/png", size: 4 },
          aspectRatio: { width: 1, height: 1 },
        },
      },
    ],
  };
  const imageRef = (record: { value: Record<string, unknown> }, field = "description") =>
    (record.value[field] as typeof document).blocks[0]?.block as { image: { ref: unknown } };

  it("is stored in the lexicon's form in a Project and the Activity made from it", async () => {
    const { context, creates } = fakeRepo();
    await createProject(context, { ...text, description: document });

    for (const collection of ["org.hypercerts.collection", "org.hypercerts.claim.activity"]) {
      const { ref } = imageRef(writeOf(creates[0] ?? [], collection)).image;
      expect(ref).not.toHaveProperty("$link");
      expect(String(ref)).toBe(CID);
    }
  });

  it("is stored in the lexicon's form by an edit", async () => {
    const uri = `at://${DID}/org.hypercerts.collection/3k2a4b5c6d7ef`;
    const stored = { $type: "org.hypercerts.collection", type: "project", title: "Trees" };
    const { context, puts } = fakeRepo({
      records: { [uri]: { ...stored, items: [], createdAt: "2026-01-01T00:00:00.000Z" } },
    });
    await updateProject(context, { project: { uri }, description: document });

    expect(String(imageRef(puts[0] as never).image.ref)).toBe(CID);
  });

  it("is stored in the lexicon's form in an organization", async () => {
    const profile = `at://${DID}/app.certified.actor.profile/self`;
    const { context, creates } = fakeRepo({ existing: { [profile]: CID } });
    await createOrganization(context, { organization: { longDescription: document } });

    const organization = writeOf(creates[0] ?? [], "app.certified.actor.organization");
    expect(String(imageRef(organization, "longDescription").image.ref)).toBe(CID);
  });

  // What `JSON.parse` can return for a document an application received from a browser.
  const nested = `${'{"a":'.repeat(10_000)}1${"}".repeat(10_000)}`;
  const unusable = (extra: string) =>
    JSON.parse(`{"$type":"pub.leaflet.pages.linearDocument","blocks":[],${extra}}`);
  const project = { uri: `at://${DID}/org.hypercerts.collection/3k2a4b5c6d7ef` };

  describe.each([
    ["a __proto__ key", unusable('"__proto__":{"x":1}')],
    ["nesting too deep to convert", unusable(`"x":${nested}`)],
    ["a value JSON cannot hold", { ...document, x: 1n }],
  ])("with %s", (_, description) => {
    it.each<[string, string, (context: SDKContext) => Promise<unknown>]>([
      ["createProject", "description", (c) => createProject(c, { ...text, description })],
      ["updateProject", "description", (c) => updateProject(c, { project, description })],
      [
        "createOrganization",
        "longDescription",
        (c) =>
          createOrganization(c, { organization: { longDescription: description, logo: png() } }),
      ],
    ])("is refused by %s before any request", async (_, field, call) => {
      const { context, requests } = fakeRepo();

      const error = await call(context).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InvalidInputError);
      expect((error as Error).message).toContain(field);
      expect(requests).toEqual([]);
    });
  });
});
