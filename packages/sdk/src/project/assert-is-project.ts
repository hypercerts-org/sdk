import { StoredRecordRefusal } from "../internal/record-update.js";

/**
 * Throws `InvalidInputError` unless a Collection's `type` is `"project"`. Shared by the Project
 * operations that take a `project` URI, so they refuse a favorites list or a portfolio in the same
 * words.
 *
 * `field` names the input field that holds the URI, for example `input.project`. `instead` names
 * what the caller can use for a Collection of any type: the verb for "To <verb> any Collection"
 * and the operation from `@hypercerts-org/sdk/collection`.
 *
 * It throws a {@link StoredRecordRefusal}, which an operation that reads the Collection twice
 * reports as `InvalidSwap` on the second read.
 */
export function assertIsProject(
  operation: string,
  field: string,
  uri: string,
  type: unknown,
  instead: { readonly verb: string; readonly operation: string },
): void {
  if (type === "project") return;
  const actual = type === undefined ? "has no type" : `has type ${JSON.stringify(type)}`;
  throw new StoredRecordRefusal(
    operation,
    field,
    uri,
    `a Collection that ${actual}, but a Project has type "project"`,
    `To ${instead.verb} any Collection, use ${instead.operation} from @hypercerts-org/sdk/collection.`,
  );
}
