/**
 * Bodies of the web platform in the types of a service: what is sent and what arrives. The compiler checks them,
 * here against the sources and in tests/packages against the built packages.
 */

import { Client, HttpProtocol, Server, type TestCaseBuilder } from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface User {
	name: string;
}

interface Files {
	upload: {
		request: { method: "POST"; path: "/files/{id}"; body: FormData };
		response: { code: 201; body: URLSearchParams } | { code: 400; body: { error: string } };
	};
	login: {
		request: { method: "POST"; path: "/login"; body?: URLSearchParams };
		response: { code: 204; body?: never };
	};
	picture: {
		request: { method: "PUT"; path: "/picture"; body: Blob | ReadableStream };
		response: { code: 200; body: ArrayBuffer };
	};
	raw: {
		request: { method: "PUT"; path: "/raw"; body: Uint8Array };
		response: { code: 200; body: unknown };
	};
	buffer: {
		request: { method: "PUT"; path: "/buffer"; body: Buffer };
		response: { code: 200; body: DataView | Uint16Array };
	};
	save: {
		request: { method: "POST"; path: "/users"; body: User };
		response: { code: 201; body: User };
	};
}

const address = { host: "localhost", port: 1 };
const protocol = new HttpProtocol<Files>();
const files = new Client("files", { protocol, targetAddress: address });
const mock = new Server("mock", { protocol, listenAddress: address });
const proxy = new Server("proxy", { protocol, listenAddress: address, targetAddress: address });
const loose = new Client("loose", { protocol: new HttpProtocol(), targetAddress: address });
const looseMock = new Server("looseMock", { protocol: new HttpProtocol(), listenAddress: address });

const schemaProxyAddress = { listenAddress: address, targetAddress: address };

const schema = {
	upload: {
		request: z.object({ method: z.literal("POST"), path: z.literal("/files"), body: z.instanceof(FormData) }),
		response: z.object({ code: z.literal(200), body: z.object({ id: z.string() }) }),
	},
};
const withSchema = new HttpProtocol({ schema });
const schemaClient = new Client("schemaClient", { protocol: withSchema, targetAddress: address });
const schemaMock = new Server("schemaMock", { protocol: withSchema, listenAddress: address });
const schemaProxy = new Server("schemaProxy", { protocol: withSchema, ...schemaProxyAddress });

const upload = { method: "POST", path: "/files/{id}" } as const;
const picture = { method: "PUT", path: "/picture" } as const;
const form = new FormData();

/** Never called: the types of the steps are what counts */
type Steps = (test: TestCaseBuilder) => void;

describe("T-FC-45: bodies of the web platform", () => {
	it("a client and a mock send what the service says", () => {
		const right: Steps = (test) => {
			test.use(files).request("upload", { method: "POST", path: "/files/7", body: form });
			test.use(files).request("login", { method: "POST", path: "/login", body: new URLSearchParams({ user: "Ada" }) });
			test.use(files).request("picture", { ...picture, body: new File(["x"], "a.png") });
			test.use(files).request("picture", { ...picture, body: new Blob(["x"]).stream() });
			test
				.use(mock)
				.onRequest("upload", upload)
				.mockResponse(() => ({ code: 201, body: new URLSearchParams("id=7") }));
			test
				.use(mock)
				.onRequest("picture", picture)
				.mockResponse(() => ({ code: 200, body: new ArrayBuffer(4) }));
			test.use(schemaClient).request("upload", { method: "POST", path: "/files", body: form });

			for (const body of [form, new URLSearchParams(), new Blob([]), new ArrayBuffer(1), new Blob([]).stream()]) {
				test.use(loose).request("any", { method: "POST", path: "/any", body });
				test
					.use(looseMock)
					.onRequest("any", { method: "POST", path: "/any" })
					.mockResponse(() => ({ code: 200, body }));
			}
		};
		expectTypeOf(right).toBeFunction();
	});

	it("another body is an error where the service forbids it", () => {
		const wrong: Steps = (test) => {
			// @ts-expect-error the service has a FormData
			test.use(files).request("upload", { method: "POST", path: "/files/7", body: { file: "x" } });
			// @ts-expect-error a user is no form
			test.use(files).request("save", { method: "POST", path: "/users", body: form });
			// @ts-expect-error a user is no form
			test.use(files).request("save", { method: "POST", path: "/users", body: new URLSearchParams("name=Ada") });
			test
				.use(mock)
				.onRequest("upload", upload)
				// @ts-expect-error the text is what a client reads, not what the mock returns
				.mockResponse(() => ({ code: 201, body: "id=7" }));
			test
				.use(mock)
				.onRequest("save", { method: "POST", path: "/users" })
				// @ts-expect-error a user is no form
				.mockResponse(() => ({ code: 201, body: form }));
			// @ts-expect-error the schema has a FormData
			test.use(schemaClient).request("upload", { method: "POST", path: "/files", body: "text" });
		};
		expectTypeOf(wrong).toBeFunction();
	});

	it("the receiver gets bytes and texts, not the object of the sender", () => {
		const received: Steps = (test) => {
			test
				.use(mock)
				.onRequest("upload", upload)
				.assert(({ body, params }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array>();
					expectTypeOf(params).toEqualTypeOf<{ id: string }>();
					// @ts-expect-error it is not parsed
					body.get("file");
					return true;
				});
			test
				.use(mock)
				.onRequest("login", { method: "POST", path: "/login" })
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<string | undefined>();
					return true;
				});
			test
				.use(mock)
				.onRequest("picture", picture)
				.assert(({ body }) => {
					expectTypeOf(body).toBeUnknown();
					return true;
				});
			test
				.use(schemaMock)
				.onRequest("upload")
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array>();
					return true;
				});

			const uploaded = test.use(files).request("upload", { method: "POST", path: "/files/7", body: form });
			uploaded.onResponse().assert(({ code, body }) => {
				expectTypeOf(body).toEqualTypeOf<string | { error: string } | undefined>();
				return code === 201;
			});
			test
				.use(files)
				.waitResponse("picture")
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array | undefined>();
					return true;
				});
			test
				.use(proxy)
				.onResponse("picture", picture)
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array | undefined>();
					return true;
				});
			test
				.use(mock)
				.onRequest("buffer", { method: "PUT", path: "/buffer" })
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array>();
					// @ts-expect-error plain bytes arrive
					return body.readUInt8() === 1;
				});
			test
				.use(files)
				.waitResponse("buffer")
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array | undefined>();
					// @ts-expect-error an empty one does not arrive
					return body.length === 0;
				});
		};
		expectTypeOf(received).toBeFunction();
	});

	it("proxy() returns what arrived, or what a client and a mock may write", () => {
		const right: Steps = (test) => {
			test
				.use(proxy)
				.onRequest("upload", upload)
				.proxy((request) => ({ ...request, body: form }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array | FormData>();
					return true;
				});
			test
				.use(proxy)
				.onRequest("upload", upload)
				.proxy("same", (request) => request)
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array>();
					return true;
				});
			test
				.use(proxy)
				.onRequest("upload", upload)
				.proxy(async (request) => (request.params.id === "1" ? request : { ...request, body: form }));
			test
				.use(proxy)
				.onResponse("picture", picture)
				.proxy(() => ({ code: 200, body: new ArrayBuffer(4) }));
			test
				.use(schemaProxy)
				.onRequest("upload")
				.proxy((request) => ({ ...request, body: form }));
			test
				.use(proxy)
				.onRequest("save", { method: "POST", path: "/users" })
				.proxy((request) => ({ ...request, body: { name: "Eve" } }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
					return true;
				});
			test.use(proxy).onRequest("save", { method: "POST", path: "/users" }).proxy();
		};
		expectTypeOf(right).toBeFunction();

		const wrong: Steps = (test) => {
			test
				.use(proxy)
				.onRequest("upload", upload)
				// @ts-expect-error neither the bytes nor a form
				.proxy((request) => ({ ...request, body: "text" }));
			test
				.use(proxy)
				.onRequest("save", { method: "POST", path: "/users" })
				// @ts-expect-error a user is no form
				.proxy((request) => ({ ...request, body: form }));
			test
				.use(proxy)
				.onRequest("save", { method: "POST", path: "/users" })
				// @ts-expect-error a wrong type of a field
				.proxy((request) => ({ ...request, body: { name: 1 } }));
			test
				.use(proxy)
				.onResponse("picture", picture)
				// @ts-expect-error a client gets bytes, a mock writes an ArrayBuffer
				.proxy(() => ({ code: 200, body: form }));
			test
				.use(proxy)
				.onResponse("picture", picture)
				// @ts-expect-error the service has only 200
				.proxy((response) => ({ ...response, code: 500 }));
		};
		expectTypeOf(wrong).toBeFunction();
	});

	it("every other body keeps its type", () => {
		const others: Steps = (test) => {
			test
				.use(mock)
				.onRequest("raw", { method: "PUT", path: "/raw" })
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Uint8Array>();
					return true;
				});
			test
				.use(mock)
				.onRequest("save", { method: "POST", path: "/users" })
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
					return true;
				});
			test
				.use(files)
				.waitResponse("raw")
				.assert(({ body }) => {
					expectTypeOf(body).toBeUnknown();
					return true;
				});
			test
				.use(files)
				.waitResponse("save")
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
					return true;
				});
		};
		expectTypeOf(others).toBeFunction();
	});
});
