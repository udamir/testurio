/**
 * gRPC Schema Loader
 *
 * Loads .proto files and finds services and methods in them.
 */

import * as path from "node:path";
import type * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import type { SchemaDefinition } from "testurio";
import { createError } from "testurio/internal";
import { MessageTypes } from "./message-types";

export type GrpcMethodDefinition = grpc.MethodDefinition<unknown, unknown>;

/**
 * Loaded .proto files
 */
export interface LoadedSchema {
	packageDefinition: protoLoader.PackageDefinition;
	/** By their full name: `package.Service` */
	services: Map<string, grpc.ServiceDefinition>;
}

function directoriesOf(paths: readonly string[]): string[] {
	const own = paths.map((file) => path.dirname(file));
	return [...new Set(own.flatMap((directory) => [directory, path.dirname(directory)]))];
}

/**
 * Load .proto files using @grpc/proto-loader. Imports are searched in the folders of the files and in those above.
 */
export async function loadGrpcSchema(schemaPath: string | string[], owner = "loadGrpcSchema()"): Promise<LoadedSchema> {
	const files = [schemaPath].flat().map((file) => path.resolve(file));
	const includeDirs = directoriesOf(files);
	try {
		// The asynchronous form adds the files in any order, and the first service is the default
		const packageDefinition = protoLoader.loadSync(files, {
			keepCase: true,
			longs: String,
			enums: String,
			defaults: true,
			oneofs: true,
			includeDirs,
		});
		return { packageDefinition, services: servicesOf(packageDefinition) };
	} catch (cause) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		throw createError("ERR_PROTO_LOAD", { owner, file: files, reason, dirs: includeDirs }, { cause });
	}
}

function servicesOf(definition: protoLoader.PackageDefinition): Map<string, grpc.ServiceDefinition> {
	const services = new Map<string, grpc.ServiceDefinition>();
	for (const [name, entry] of Object.entries(definition)) {
		// Messages and enums have the name of a format, a service may have a method with this name
		if (typeof entry.format !== "string") services.set(name, entry as grpc.ServiceDefinition);
	}
	return services;
}

/** The .proto files of one protocol object. They are loaded once, also for components that start at the same time. */
export class SchemaRegistry {
	private loading?: Promise<GrpcSchema>;
	/** Set as soon as the files are loaded */
	schema?: GrpcSchema;

	/** @param owner - Name of the protocol, for messages */
	constructor(
		private readonly owner: string,
		private protoPath: string | string[] | undefined
	) {}

	load(): Promise<GrpcSchema> {
		this.loading ??= this.read().catch((error) => {
			this.loading = undefined;
			throw error;
		});
		return this.loading;
	}

	/** Use other files from now on */
	async replace(protoPath: string | string[]): Promise<SchemaDefinition> {
		this.protoPath = protoPath;
		this.loading = undefined;
		const { packageDefinition, services } = await this.load();
		return { type: "protobuf", content: { packageDefinition, services: [...services.keys()] }, validate: true };
	}

	private async read(): Promise<GrpcSchema> {
		if (!this.protoPath?.length) {
			throw createError("ERR_PROTO_LOAD", { owner: this.owner, reason: "the option protoPath is missing" });
		}
		this.schema = new GrpcSchema(this.owner, await loadGrpcSchema(this.protoPath, this.owner));
		return this.schema;
	}
}

/** Loaded files with the names that a user may write */
export class GrpcSchema {
	readonly packageDefinition: protoLoader.PackageDefinition;
	readonly services: ReadonlyMap<string, grpc.ServiceDefinition>;
	private messageTypes?: MessageTypes;

	constructor(
		private readonly owner: string,
		{ packageDefinition, services }: LoadedSchema
	) {
		this.packageDefinition = packageDefinition;
		this.services = services;
	}

	get messages(): MessageTypes {
		this.messageTypes ??= new MessageTypes(this.packageDefinition);
		return this.messageTypes;
	}

	/** @param name - With or without the package. Without a name the first service is taken. */
	service(name?: string): grpc.ServiceDefinition {
		if (name === undefined) {
			const [first] = this.services.values();
			if (first) return first;
			throw this.nameError("service", name, "is missing in the loaded files", []);
		}
		const exact = this.services.get(name);
		if (exact) return exact;
		const known = [...this.services.keys()];
		const [match, ...others] = known.filter((full) => full.endsWith(`.${name}`));
		const service = match === undefined ? undefined : this.services.get(match);
		if (!service) throw this.nameError("service", name, "is not in the loaded files", known);
		if (others.length === 0) return service;
		const packages = [match, ...others].map((full) => full.slice(0, -name.length - 1));
		const reason = `is in the packages ${packages.join(" and ")}, use the full name`;
		throw this.nameError("service", name, reason, [match, ...others]);
	}

	/**
	 * @param refuse - The reason why the caller cannot use a method, if there is one
	 */
	method(
		service: grpc.ServiceDefinition,
		name: string | undefined,
		refuse: (method: GrpcMethodDefinition) => string | undefined
	): GrpcMethodDefinition {
		const method = name !== undefined && Object.hasOwn(service, name) ? service[name] : undefined;
		const reason = method ? refuse(method) : "is not in the service";
		if (method && !reason) return method;
		const known = Object.keys(service).filter((other) => !refuse(service[other]));
		throw this.nameError(
			"method",
			name,
			name === undefined ? "needs a name: set the option methodName" : reason,
			known
		);
	}

	/** The method with this name, when it is clear which one that is */
	findMethod(name: string, serviceName?: string): GrpcMethodDefinition | undefined {
		const services = serviceName === undefined ? [...this.services.values()] : [this.service(serviceName)];
		const found = services.filter((service) => Object.hasOwn(service, name));
		return found.length === 1 ? found[0][name] : undefined;
	}

	/** The stream, when there is only one */
	onlyStream(serviceName?: string): GrpcMethodDefinition | undefined {
		const services = serviceName === undefined ? [...this.services.values()] : [this.service(serviceName)];
		const streams = services.flatMap((service) => Object.values(service)).filter(isStream);
		return streams.length === 1 ? streams[0] : undefined;
	}

	private nameError(kind: string, name: string | undefined, reason: string | undefined, known: string[]): Error {
		return createError("ERR_GRPC_NAME", {
			owner: this.owner,
			kind,
			name,
			reason,
			known: known.length > 0 ? known : "none",
		});
	}
}

export function isStream({ requestStream, responseStream }: GrpcMethodDefinition): boolean {
	return requestStream || responseStream;
}

/** Reasons against a method of the other protocol */
export function refuseStream(method: GrpcMethodDefinition): string | undefined {
	return isStream(method) ? "is a stream, use GrpcStreamProtocol for it" : undefined;
}

export function refuseUnary(method: GrpcMethodDefinition): string | undefined {
	return isStream(method) ? undefined : "is no stream, use GrpcUnaryProtocol for it";
}
