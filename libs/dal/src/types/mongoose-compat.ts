/**
 * Narella fork, mongoose 9 (narella.30).
 *
 * Mongoose 9 renamed `FilterQuery` to `QueryFilter` AND made it strict: top-level keys are checked
 * against the document type. The DAL's entity types do not describe what the schemas actually
 * store (dates and ObjectIds are typed `string`, sub-documents are typed as their API shape), so
 * the strict type rejects ~50 correct queries in libs/dal alone (`createdAt: { $gte: Date }`,
 * `_id: { $in: ObjectId[] }`, ...) and more in apps/api.
 *
 * Upstream Novu is still on mongoose 8, so rather than rewrite 30+ files the fork would then have
 * to carry through every upstream merge, this puts mongoose 8's loose `FilterQuery` back as a
 * module augmentation. It is types only: nothing here exists at runtime, and mongoose still casts
 * every filter against the schema exactly as before.
 *
 * Mongoose 8's definition, for reference (types/query.d.ts, 8.24):
 *   FilterQuery<T> = { [P in keyof T]?: Condition<T[P]> } & RootQuerySelector<T> & { _id?: Condition<string> }
 * where `Condition<T>` collapsed to `any` for every non-array `T` and `RootQuerySelector` carried a
 * `[key: string]: any` index signature (for dotted paths).
 *
 * Remove this file when upstream moves to mongoose 9 and types its filters with `QueryFilter`.
 */
declare module 'mongoose' {
  type FilterQuery<T> = {
    // biome-ignore lint/suspicious/noExplicitAny: mirrors mongoose 8's loose Condition<T>
    [P in keyof T]?: any;
  } & {
    $and?: Array<FilterQuery<T>>;
    $nor?: Array<FilterQuery<T>>;
    $or?: Array<FilterQuery<T>>;
    $text?: {
      $search: string;
      $language?: string;
      $caseSensitive?: boolean;
      $diacriticSensitive?: boolean;
    };
    // biome-ignore lint/complexity/noBannedTypes: mirrors mongoose 8's RootQuerySelector
    $where?: string | Function;
    $comment?: string;
    // biome-ignore lint/suspicious/noExplicitAny: mirrors mongoose 8's RootQuerySelector
    $expr?: Record<string, any>;
    // biome-ignore lint/suspicious/noExplicitAny: dotted paths, as in mongoose 8's RootQuerySelector
    [key: string]: any;
  };
}

export {};
