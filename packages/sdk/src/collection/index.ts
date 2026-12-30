// Entry point for @hypercerts-org/sdk/collection.
export type { ActivityEntryResult } from "../activity/activity-entry.js";
export type { ActivityInput, CreateActivityResult } from "../activity/create-activity.js";
export {
  InvalidInputError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  type RecordResolutionReason,
  ServiceAuthError,
  SignatureError,
  WriteError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
export type { CreateFeatureResult, FeatureInput } from "../feature/create-feature.js";
export type { LeafletDocument, LeafletDocumentInput } from "../internal/long-description.js";
export type { RecordTarget } from "../internal/record-target.js";
export type { StrongRef } from "../internal/resolve-record-ref.js";
export type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
export type { LocationInput } from "../location/create-location.js";
export type {
  CreateVocabularyTagResult,
  VocabularyTagEntryResult,
  VocabularyTagInput,
} from "../tag/build-tag.js";
export type { CreateOptions, WriteOptions } from "../write-options.js";
export type {
  AddActivityToCollectionInput,
  AddActivityToCollectionResult,
} from "./add-activity-to-collection.js";
export { addActivityToCollection } from "./add-activity-to-collection.js";
export type {
  AddCollectionItemsInput,
  AddCollectionItemsResult,
} from "./add-collection-items.js";
export { addCollectionItems } from "./add-collection-items.js";
export type {
  CollectionInput,
  CollectionItemInput,
  CollectionItemType,
  CreateCollectionItemResult,
  CreateCollectionResult,
} from "./build-collection.js";
export { createCollection } from "./create-collection.js";
export type { DeleteCollectionInput } from "./delete-collection.js";
export { deleteCollection } from "./delete-collection.js";
export type {
  RemoveCollectionItemsInput,
  RemoveCollectionItemsResult,
} from "./remove-collection-items.js";
export { removeCollectionItems } from "./remove-collection-items.js";
export type {
  UpdateCollectionInput,
  UpdateCollectionItemInput,
  UpdateCollectionResult,
} from "./update-collection.js";
export { updateCollection } from "./update-collection.js";
