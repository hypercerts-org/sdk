/**
 * Throws `TypeError` unless a Collection's `type` is `"project"`. Shared by the Project operations
 * that take a `project` URI, so they refuse a favorites list or a portfolio in the same words.
 *
 * `instead` names what the caller can use for a Collection of any type: the verb for "To <verb>
 * any Collection" and the operation from `@hypercerts-org/sdk/collection`.
 */
export function assertIsProject(
  operation: string,
  uri: string,
  type: unknown,
  instead: { readonly verb: string; readonly operation: string },
): void {
  if (type === "project") return;
  const actual = type === undefined ? "has no type" : `has type ${JSON.stringify(type)}`;
  throw new TypeError(
    `${operation}: project.uri points at a Collection that ${actual}, but a Project has type "project": ${uri}. To ${instead.verb} any Collection, use ${instead.operation} from @hypercerts-org/sdk/collection.`,
  );
}
