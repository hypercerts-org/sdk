import { l, type RecordKeyString } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import * as feature from "@hypercerts-org/lexicon/org/hypercerts/entity/feature";
import { clearableEntryWeight } from "../activity/activity-entry.js";
import {
  type ActivityInput,
  type CreateActivityResult,
  planActivitySlot,
} from "../activity/create-activity.js";
import { InvalidInputError } from "../errors.js";
import {
  type CreateFeatureResult,
  type FeatureInput,
  type FeatureTree,
  featureKind,
  featureResult,
} from "../feature/create-feature.js";
import { type BuildContext, parseInput } from "../internal/build-context.js";
import {
  compact,
  optionalMedia,
  optionalText,
  strictObject,
  WEIGHT_MAX_LENGTH,
  weightString,
} from "../internal/input.js";
import type { LeafletDocument } from "../internal/long-description.js";
import { longDescriptionValue, planLongDescription } from "../internal/long-description.js";
import { type MediaInputValue, mediaTransform } from "../internal/media.js";
import { validateCreateRkey } from "../internal/prepare-record.js";
import { assertRecordMedia, buildRecord, recordKind } from "../internal/record-kind.js";
import { collectionOf, type StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  type NewSlot,
  type Planned,
  planNew,
  type ReferenceOf,
  recordRef,
  resultOf,
  type Slot,
  type SupportingRecordRef,
  toExistingSlot,
  toSlot,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import {
  type VocabularyTagEntryResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "../tag/build-tag.js";
import { collectionItem } from "./collection-record.js";

/**
 * One item of a new Collection: exactly one of `activity`, `feature`, `collection` or `uri`, with an
 * optional `weight`.
 *
 * @remarks
 * The choice is explicit and never guessed from the fields: the data of a new Activity, Feature
 * or Collection goes under `activity`, `feature` or `collection`, and an existing record under
 * `uri`. A bare Activity (`{ title, shortDescription }`) is not an item. An existing record is
 * reused as it is and never changed; it may be a record of any lexicon (for example an Activity,
 * Feature, Collection, profile, or badge award).
 */
export type CollectionItemInput = {
  /**
   * The weight of the item in the Collection, a positive decimal number written as a string (for
   * example `"2"` or `"0.5"`). Weights need not add up to anything; consumers normalise them. The
   * string is stored as written. At most 100 characters. Left out of the item when not set.
   */
  weight?: string | undefined;
} & (
  | {
      /** A new Activity and its supporting records. See {@link ActivityInput}. */
      activity: ActivityInput;
      feature?: never;
      collection?: never;
      uri?: never;
    }
  | {
      /** A new Feature and its tags and locations. See {@link FeatureInput}. */
      feature: FeatureInput;
      activity?: never;
      collection?: never;
      uri?: never;
    }
  | {
      /** A new child Collection, which can have items of its own. See {@link CollectionInput}. */
      collection: CollectionInput;
      activity?: never;
      feature?: never;
      uri?: never;
    }
  | {
      /**
       * An existing record as `at://<did>/<collection>/<rkey>`, identified by a DID, not a handle.
       * It may be of any lexicon (for example an Activity, Feature, Collection, profile, or badge
       * award) and may belong to another account if it is public.
       */
      uri: string;
      activity?: never;
      feature?: never;
      collection?: never;
    }
);

/** The data of a new `org.hypercerts.collection` record and the records it needs. */
export interface CollectionInput {
  /** The display name. At most 800 characters and 80 graphemes. */
  title: string;
  /**
   * The kind of Collection: `favorites`, `project`, `portfolio` or `program`. Other values are
   * accepted. At most 64 characters.
   */
  type?: string | undefined;
  /** A summary for previews, at most 3000 characters and 300 graphemes. */
  shortDescription?: string | undefined;
  /**
   * Rich-text annotations (mentions, links, hashtags) of `shortDescription`, as
   * `app.bsky.richtext.facet` objects. Passed to the record as given; the lexicon validates them.
   */
  shortDescriptionFacets?: collection.Main["shortDescriptionFacets"];
  /**
   * A long description: plain text, a {@link LeafletDocument}, or `{ uri }` of an existing record
   * of any type, stored as a reference to it. A string and a document are stored inline, as they
   * are (a document needs its `$type`). The SDK never creates a document record.
   */
  description?: string | LeafletDocument | ExistingRecord | undefined;
  /** Languages of the text fields as BCP-47 tags (up to three), for example `["en"]`. */
  langs?: readonly string[] | undefined;
  /**
   * The avatar: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), or a URL string stored as it is.
   */
  avatar?: MediaInputValue | undefined;
  /**
   * The banner behind the Collection's view: an image `Blob` or `File` (JPEG, PNG or WebP, up to
   * 10 MB) that the SDK uploads, a `TypedBlobRef` of a blob already in the target repository that
   * is reused without uploading (pass the inner ref), or a URL string stored as it is.
   */
  banner?: MediaInputValue | undefined;
  /** Where the Collection's work happened: the data of a new location or `{ uri }` of an existing one. */
  location?: LocationInput | ExistingRecord | undefined;
  /**
   * The vocabulary tags that classify the Collection, at most 20: each entry is the data of a new
   * vocabulary tag, which gets the record key `<category>.<key>`, or `{ uri }` of an existing one.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | undefined;
  /** The items, in the order they are stored, at most 1000. See {@link CollectionItemInput}. */
  items?: readonly CollectionItemInput[] | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/**
 * The kinds of record an item can be. `"record"` covers any existing record whose lexicon is not
 * Activity, Feature or Collection (for example `app.certified.actor.profile` or
 * `app.certified.badge.award`).
 */
export type CollectionItemType = "activity" | "feature" | "collection" | "record";

/**
 * What a {@link createCollection} call did for one item, in the order of the input: whether it
 * created the record (`created`) and which kind of record it is (`type`). For a new item the
 * result also holds what the call created for it: narrow on `created` and `type`.
 */
export type CreateCollectionItemResult =
  | (CreateActivityResult & { type: "activity"; created: true })
  | (CreateFeatureResult & { type: "feature"; created: true })
  | (CreateCollectionResult & { type: "collection"; created: true })
  | (SupportingRecordRef & { type: CollectionItemType; created: false });

/**
 * The result of {@link createCollection}.
 *
 * @remarks
 * `items[i]` and `tags[i]` belong to the input entry at the same index, whether it was created or
 * reused. Filter on `created` for only the records this call wrote.
 */
export interface CreateCollectionResult extends StrongRef {
  /** The record a `{ uri }` description points at (`created: false`). Absent for text or a document. */
  description?: SupportingRecordRef;
  /** The location, when the input had `location`. */
  location?: SupportingRecordRef;
  /** The vocabulary tags, in input order. */
  tags: readonly VocabularyTagEntryResult[];
  /** The items, in input order. */
  items: readonly CreateCollectionItemResult[];
}

/**
 * How messages name the items of a Collection when the caller passed them under another name, as a
 * Project does with `activities`.
 */
interface ItemNames {
  /** The list of items, for example `input.activities` for `input.activities[0]`. */
  readonly items: string;
  /** The path of an existing item's URI within an item, when it is not `uri`: `activity.uri`. */
  readonly uri?: string | undefined;
  /** The `image` of the Activity at an index, when the caller passed it elsewhere. */
  readonly activityImage?: ((index: number) => string | undefined) | undefined;
}

// The choices of `description`, `location`, `tags` and `items` are read below, where what each may
// hold is known, so the schema only says where they are. The stored value of an item is not the
// input's, so the record is built by hand from the plan and `buildRecord` only completes it.
const collectionKind = recordKind(
  collection.main,
  {
    type: optionalText,
    title: l.string(),
    shortDescription: optionalText,
    shortDescriptionFacets: l.optional(l.array(l.unknown())),
    description: l.optional(l.unknown()),
    langs: l.optional(l.array(l.string())),
    avatar: optionalMedia,
    banner: optionalMedia,
    location: l.optional(l.unknown()),
    tags: l.optional(l.array(l.unknown())),
    items: l.optional(l.array(l.unknown())),
  },
  { avatar: mediaTransform("image"), banner: mediaTransform("largeImage") },
);

const itemChoices = {
  activity: l.optional(l.unknown()),
  feature: l.optional(l.unknown()),
  collection: l.optional(l.unknown()),
  uri: l.optional(l.string()),
};

const itemInput = strictObject({
  ...itemChoices,
  weight: l.optional(weightString(WEIGHT_MAX_LENGTH)),
});

// An item of a list that replaces stored items may also have `weight: null`.
const replacementItemInput = strictObject({ ...itemChoices, weight: clearableEntryWeight });

type ItemChoices = Pick<l.InferOutput<typeof itemInput>, keyof typeof itemChoices>;

const ITEM_CHOICES = ["activity", "feature", "collection", "uri"] as const;

const ITEM_TYPES: Readonly<Record<string, CollectionItemType>> = {
  [activity.main.$type]: "activity",
  [feature.main.$type]: "feature",
  [collection.main.$type]: "collection",
};

/** Planned Collection item: its record slot, result builder, and optional weight. */
export interface PlannedCollectionItem extends Planned<CreateCollectionItemResult> {
  readonly weight: string | undefined;
}

/**
 * Planned item of a list that replaces stored items: like {@link PlannedCollectionItem}, with
 * `null` for a weight the entry clears. `undefined` is an entry that gives none, and takes the
 * stored one.
 */
export interface PlannedReplacementItem extends Planned<CreateCollectionItemResult> {
  readonly weight: string | null | undefined;
}

/**
 * Validates the input of a Collection and plans it and every record it needs, at any depth,
 * without sending any request, so every problem in the data is found before the first one.
 *
 * `field` names the data in messages, for example `input` gives `input.items[0].uri`.
 * New child records are planned with their own record families' builders: Activities with
 * `planActivitySlot`, Features with `featureKind`, child Collections with this function.
 *
 * `names` renames the items in messages. It applies to this Collection only, not to child ones.
 *
 * Throws InvalidInputError, naming the field, for any problem in the data.
 */
export function planCollection(
  build: BuildContext,
  field: string,
  value: unknown,
  names?: ItemNames,
  rkey?: RecordKeyString,
): Planned<CreateCollectionResult> {
  const key = validateCreateRkey(build.operation, collection.main, rkey);
  // Hand-written instead of a `recordKind` with `references`: an item stores a strong reference plus
  // a weight, which a reference field (a plain list of strong references) cannot express.
  const plan = planFields(build, field, value, names);
  const slot: NewSlot = {
    collection: collection.main.$type,
    field,
    choice: {
      kind: "new",
      key,
      references: compact({
        description: plan.description,
        location: plan.location,
        tags: plan.tags,
        items: plan.items?.map((item) => item.slot),
      }),
      prepare: (refOf) => buildRecord(collectionKind, build, storedFields(plan, refOf), field, key),
    },
  };
  return {
    slot,
    result: (created, refOf) => ({
      ...refOf(slot),
      ...compact({
        description: plan.description && recordRef(plan.description, created, refOf),
        location: plan.location && recordRef(plan.location, created, refOf),
      }),
      tags: (plan.tags ?? []).map((tag) => resultOf<VocabularyTagEntryResult>(tag, created, refOf)),
      items: (plan.items ?? []).map((item) => item.result(created, refOf)),
    }),
  };
}

interface CollectionPlan {
  readonly input: l.InferOutput<typeof collectionKind.input>;
  /** The existing record of a `{ uri }` description. */
  readonly description: Slot | undefined;
  readonly location: Slot | undefined;
  readonly tags: readonly Slot[] | undefined;
  readonly items: readonly PlannedCollectionItem[] | undefined;
}

function planFields(
  build: BuildContext,
  field: string,
  value: unknown,
  names: ItemNames | undefined,
): CollectionPlan {
  const input = parseInput(build, field, collectionKind.input, value);
  assertRecordMedia(build, field, collectionKind, input);
  const itemsField = names?.items ?? `${field}.items`;
  return {
    input,
    description: planLongDescription(build, `${field}.description`, input.description),
    location:
      input.location === undefined
        ? undefined
        : toSlot(build, `${field}.location`, input.location, locationKind, false),
    tags: input.tags?.map((tag, i) =>
      toSlot(build, `${field}.tags[${i}]`, tag, vocabularyTagKind, false),
    ),
    items: input.items?.map((item, i) =>
      planCollectionItem(
        build,
        `${itemsField}[${i}]`,
        item,
        names?.activityImage?.(i),
        names?.uri ?? "uri",
      ),
    ),
  };
}

// The input with each field that holds records replaced by what is stored for it.
function storedFields(
  { input, description, location, tags, items }: CollectionPlan,
  refOf: ReferenceOf,
) {
  return {
    ...input,
    ...compact({
      description: longDescriptionValue(input.description, description, refOf),
      location: location && refOf(location),
      tags: tags?.map(refOf),
      items: items?.map((item) => collectionItem(refOf(item.slot), item.weight)),
    }),
  };
}

/** Validates and plans a single {@link CollectionItemInput} without sending any request. */
export function planCollectionItem(
  build: BuildContext,
  field: string,
  value: unknown,
  activityImage?: string | undefined,
  uriPath = "uri",
): PlannedCollectionItem {
  const item = parseInput(build, field, itemInput, value);
  return { ...planItemChoice(build, field, item, activityImage, uriPath), weight: item.weight };
}

/**
 * Like {@link planCollectionItem}, for an item of a list that replaces the stored items
 * (`updateCollection`): `weight` may also be `null`, which the caller reads as "no weight", while
 * an omitted `weight` is left for the caller to resolve. Throws InvalidInputError, naming the
 * field.
 */
export function planReplacementItem(
  build: BuildContext,
  field: string,
  value: unknown,
): PlannedReplacementItem {
  const item = parseInput(build, field, replacementItemInput, value);
  return { ...planItemChoice(build, field, item, undefined, "uri"), weight: item.weight };
}

// The record an item points at or creates, whichever of its choices is given.
function planItemChoice(
  build: BuildContext,
  field: string,
  item: ItemChoices,
  activityImage: string | undefined,
  uriPath: string,
): Planned<CreateCollectionItemResult> {
  const given = ITEM_CHOICES.filter((choice) => item[choice] !== undefined);
  if (given.length !== 1) {
    throw new InvalidInputError(
      `${build.operation}: ${field} must have exactly one of activity, feature, collection or uri, but has ${given.length === 0 ? "none" : given.join(" and ")}. Use { activity }, { feature } or { collection } with the data of a new record, or { uri } of an existing one, and an optional weight.`,
    );
  }
  // `uri` first: it is the only choice the schema types, the rest are planned by their builders.
  return item.uri !== undefined
    ? existingItem(build, `${field}.${uriPath}`, item.uri)
    : planNewItem(build, field, item, activityImage);
}

function planNewItem(
  build: BuildContext,
  field: string,
  item: ItemChoices,
  activityImage: string | undefined,
): Planned<CreateCollectionItemResult> {
  if (item.activity !== undefined) {
    const planned = planActivitySlot(build, item.activity, `${field}.activity`, activityImage);
    return {
      slot: planned.slot,
      result: (created, refOf) => ({
        ...planned.result(created, refOf),
        type: "activity",
        created: true,
      }),
    };
  }
  if (item.feature !== undefined) {
    const slot = planNew(build, `${field}.feature`, featureKind, item.feature);
    return {
      slot,
      result: (created, refOf) => ({
        ...featureResult(resultOf<FeatureTree>(slot, created, refOf)),
        type: "feature",
        created: true,
      }),
    };
  }
  const child = planCollection(build, `${field}.collection`, item.collection);
  return {
    slot: child.slot,
    result: (created, refOf) => ({
      ...child.result(created, refOf),
      type: "collection",
      created: true,
    }),
  };
}

function existingItem(
  build: BuildContext,
  field: string,
  uri: string,
): Planned<CreateCollectionItemResult> {
  const slot = toExistingSlot(build, field, { uri });
  const nsid = collectionOf(uri);
  const type: CollectionItemType = (nsid !== undefined ? ITEM_TYPES[nsid] : undefined) ?? "record";
  return { slot, result: (_created, refOf) => ({ ...refOf(slot), type, created: false }) };
}
