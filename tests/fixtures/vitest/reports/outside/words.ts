/** The errors of this folder happen only when OUTSIDE names them, for example OUTSIDE=load,reject */
const words = new Set(process.env.OUTSIDE?.split(","));

export const has = (word: string): boolean => words.has(word);

/** For a hook */
export const failsWith = (word: string, text: string) => () => {
	if (has(word)) throw new Error(text);
};
