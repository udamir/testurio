/**
 * The programs of tests/types/mq-registry. `MQAdapters` is one list for each program, so they cannot be part of
 * the one of the repository. An adapter must have its types in each order of the list, which follows the files.
 */
export const REGISTRIES: Record<string, string[]> = {
	"own adapters after those of testurio": ["own-use.ts", "own.ts"],
	"own adapters before those of testurio": ["own.ts", "own-use.ts"],
	"a type that is no literal, last": ["loose-type-use.ts", "loose-type.ts"],
	"a type that is no literal, first": ["loose-type.ts", "loose-type-use.ts"],
	"no adapters": ["none.ts"],
};

/** Compiled without `strict`. Only with the built packages, because their sources need it. */
export const NOT_STRICT = ["not-strict.ts"];
