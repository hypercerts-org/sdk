import { describe, expect, it } from "vitest";
import { RecordResolutionError, type RecordResolutionReason } from "../errors.js";
import { locateRead } from "./resolution.js";

const URI = "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8";
const failure = (reason: RecordResolutionReason) =>
  new RecordResolutionError(`op: cannot resolve ${URI}: it failed.`, { target: URI, reason });

describe("locateRead", () => {
  it.each<[RecordResolutionReason, "optional" | "required", RegExp]>([
    [
      "not_found",
      "optional",
      /It was passed in input\.x\. Fix the URI there, or remove it from the input\.$/,
    ],
    ["not_found", "required", /It was passed in input\.x\. Check the URI\.$/],
    ["unavailable", "optional", /It was passed in input\.x\. Call again\.$/],
    ["unavailable", "required", /It was passed in input\.x\. Call again\.$/],
    [
      "invalid",
      "optional",
      /It was passed in input\.x\. Retrying will not help: .* Check the record, or remove it from the input\.$/,
    ],
    [
      "invalid",
      "required",
      /It was passed in input\.x\. Retrying will not help: .* Check the record\.$/,
    ],
  ])("names the input and what to do for %s, %s", (reason, use, message) => {
    const located = locateRead(failure(reason), "input.x", use);

    expect(located).toBeInstanceOf(RecordResolutionError);
    expect(located).toMatchObject({ target: URI, reason });
    expect((located as Error).message).toMatch(message);
    expect((located as Error).message).toMatch(/^op: cannot resolve .*: it failed\. It was passed/);
  });

  it("passes any other error through", () => {
    const other = new Error("not a read failure");

    expect(locateRead(other, "input.x", "optional")).toBe(other);
  });
});
