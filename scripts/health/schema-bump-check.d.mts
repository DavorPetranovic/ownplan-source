/** Types of schema-bump-check.mjs, for the tests that import it. */
export interface SchemaSource {
  types: string;
  serialize: string;
}
export const TYPES_FILE: string;
export const SERIALIZE_FILE: string;
export const sceneModelMembers: (typesText: string) => Map<string, string> | null;
export const serializeKeys: (serializeText: string) => Set<string> | null;
export const schemaVersion: (typesText: string) => number;
export const keyChanges: (base: SchemaSource, head: SchemaSource) => string[];
export const checkSchemaBump: (o: { base: SchemaSource; tip?: SchemaSource; head: SchemaSource }) => {
  errors: string[];
  changes: string[];
  from: number;
  to: number;
};
export const defaultBase: (env: Record<string, string | undefined>, readEvent: (path: string) => string) => string | null;
