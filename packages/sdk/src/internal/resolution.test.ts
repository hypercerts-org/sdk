import { describe, expect, it } from "vitest";
import { RecordResolutionError, type RecordResolutionReason } from "../errors.js";
import { locateRead } from "./resolution.js";

const URI = "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8";
const failure = (reason: RecordResolutionReason) =>
  new RecordResolutionError(`op: cannot resolve ${URI}: it failed.`, { target: URI, reason });

describe("locateRead", () => {
  it.each<[RecordResolutionReason, RegExp]>([
    ["not_found", /It was passed in input\.x\. Check the URI\.$/],
    ["unavailable", /It was passed in input\.x\. Call again\.$/],
    ["invalid", /It was passed in input\.x\. Retrying will not help: .* Check the record\.$/],
  ])("names the input and what to do for %s", (reason, message) => {
    const located = locateRead(failure(reason), "input.x");

    expect(located).toBeInstanceOf(RecordResolutionError);
    expect(located).toMatchObject({ target: URI, reason });
    expect((located as Error).message).toMatch(message);
    expect((located as Error).message).toMatch(/^op: cannot resolve .*: it failed\. It was passed/);
  });

  it.each<RecordResolutionReason>(["not_found", "unavailable", "invalid"])(
    "never offers to leave out the input, which may be required, for %s",
    (reason) => {
      expect((locateRead(failure(reason), "input.x") as Error).message).not.toMatch(
        /remove|leave out/i,
      );
    },
  );

  it("passes any other error through", () => {
    const other = new Error("not a read failure");

    expect(locateRead(other, "input.x")).toBe(other);
  });
});
