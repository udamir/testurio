/** Stands for the library of the examples with a codec, with JSON as its format */
export const encode = (data: unknown): Uint8Array => Buffer.from(JSON.stringify(data));
export const decode = (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString());
