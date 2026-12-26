/**
 * Patterns of topics, matched by the compiler with the rules of the broker.
 *
 * A topic with a part that is not known (`tenant.${string}`) stands for many topics. It matches when
 * one of them may match.
 */

/**
 * How an adapter reads the names of a subscription:
 *
 * - `none`: a name is only a name
 * - `amqp`: `*` is one word, `#` none or more, words are separated by `.`
 * - `glob`: `*`, `?` and `[ab]`, as Redis has them
 * - `all`: names are not looked at, every name gets every message
 */
export type MQPatterns = "none" | "amqp" | "glob" | "all";

/** Whether the adapter reads the name as a pattern */
export type IsPattern<S, K extends string> = S extends "amqp"
	? K extends
			| "#"
			| "*"
			| `${string}.*`
			| `*.${string}`
			| `${string}.*.${string}`
			| `${string}.#`
			| `#.${string}`
			| `${string}.#.${string}`
		? true
		: false
	: S extends "glob"
		? K extends `${string}*${string}` | `${string}?${string}` | `${string}[${string}`
			? true
			: false
		: false;

/** Whether a pattern P can match the topic N */
export type Matches<S, P extends string, N extends string> = S extends "amqp"
	? AmqpMatch<P, N>
	: N extends GlobText<P>
		? IsFamily<N> extends true
			? true
			: CharacterMatch<P, N>
		: GlobText<P> extends N
			? true
			: false;

/** The topics that a pattern can stand for */
export type PatternText<S, P extends string> = S extends "amqp" ? AmqpText<P> : GlobText<P>;

// ─── AMQP ───

type AmqpMatch<P extends string, N extends string> = P extends "#"
	? true
	: P extends `#.${infer PR}`
		? AmqpMatch<PR, N> extends true
			? true
			: N extends `${string}.${infer NR}`
				? AmqpMatch<P, NR>
				: false
		: P extends `${infer PH}.${infer PR}`
			? N extends `${infer NH}.${infer NR}`
				? WordMatch<PH, NH> extends true
					? AmqpMatch<PR, NR>
					: false
				: PR extends "#"
					? WordMatch<PH, N>
					: string extends N
						? true
						: false
			: N extends `${string}.${string}`
				? false
				: WordMatch<P, N>;

type WordMatch<P extends string, N extends string> = P extends "*"
	? true
	: string extends N
		? true
		: P extends N
			? true
			: false;

/** `#` also stands for no word: `orders.#` is `orders` or `orders.${string}` */
type AmqpText<P extends string> = P extends "*" | "#"
	? string
	: P extends `#.${infer R}`
		? AmqpText<R> | `${string}.${AmqpText<R>}`
		: P extends `${infer H}.${infer R}`
			? R extends "#"
				? AmqpText<H> | `${AmqpText<H>}.${string}`
				: `${AmqpText<H>}.${AmqpText<R>}`
			: P;

// ─── Redis ───

/** The compiler does not read `[ab]` and `\`, so such a pattern stands for every text */
type GlobText<P extends string> = P extends `${string}[${string}` | `${string}\\${string}`
	? string
	: P extends `${infer H}*${infer R}`
		? `${GlobText<H>}${string}${GlobText<R>}`
		: P extends `${infer H}?${infer R}`
			? `${H}${string}${GlobText<R>}`
			: P;

/** Whether N stands for many topics */
type IsFamily<N extends string> = Record<never, never> extends Record<N, 1> ? true : false;

/** `?` is one character, which GlobText cannot say. The compiler checks it only when the pattern has no `*`. */
type CharacterMatch<P extends string, N extends string> = P extends
	| `${string}*${string}`
	| `${string}[${string}`
	| `${string}\\${string}`
	? true
	: P extends `${infer H}?${infer PR}`
		? N extends `${H}${infer _}${infer NR}`
			? CharacterMatch<PR, NR>
			: false
		: P extends N
			? true
			: false;
