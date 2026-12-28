import { describe, expect, it } from "vitest";
import { createSDKContext, InvalidInputError } from "./index.js";
import { createProject, InvalidInputError as InvalidProjectInput } from "./project/index.js";
import { fakeRepo } from "./test-utils/fake-repo.js";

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
