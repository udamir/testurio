import { identifier, lowerFirst, upperFirst } from "../../utils/code.js";
import { NameRegistry } from "../name-registry.js";
import type { ParsedEnum, ParsedField, ParsedMessage, ParsedMethod, ParsedService } from "./proto-parser.js";

export type StreamDirection = "Client" | "Server";

interface NamedItem {
	/** Package, parents and name. The name is made longer from the end until it is unique. */
	path: string[];
	/** What it is, for the error message */
	label: string;
	/** What is declared for a name: constants, and types as `type Name` */
	declares: (name: string) => string[];
	/** Services are what a test imports, so the other side of a conflict gets the longer name. */
	isService: boolean;
}

export function isUnary(method: ParsedMethod): boolean {
	return !method.requestStreaming && !method.responseStreaming;
}

function pathOf(fullName: string): string[] {
	return fullName.split(".");
}

function schemaName(name: string): string {
	return `${lowerFirst(name)}Schema`;
}

/**
 * The names of everything that a generated file declares. A name is the simple name of the proto
 * element. Where two elements would get one name, the parent or the package goes in front.
 */
export class GrpcNames {
	private readonly items = new Map<string, NamedItem>();
	private readonly names: Map<string, string>;

	constructor(
		services: ParsedService[],
		messages: Map<string, ParsedMessage>,
		enums: Map<string, ParsedEnum>,
		file: string
	) {
		for (const service of services) this.addService(service, messages);
		for (const { fullName } of enums.values()) {
			this.items.set(`type ${fullName}`, {
				path: pathOf(fullName),
				label: `enum ${fullName}`,
				declares: (name) => [schemaName(name), `type ${identifier(name)}`],
				isService: false,
			});
		}
		for (const { fullName } of messages.values()) {
			this.items.set(`type ${fullName}`, {
				path: pathOf(fullName),
				label: `message ${fullName}`,
				declares: (name) => [schemaName(name)],
				isService: false,
			});
		}
		this.names = resolveNames(this.items, file);
	}

	private addService(service: ParsedService, messages: Map<string, ParsedMessage>): void {
		const unary = service.methods.some(isUnary) ? [""] : [];
		const streams = service.methods.every(isUnary) ? [] : [unary.length > 0 ? "Streams" : ""];
		this.items.set(`service ${service.fullName}`, {
			path: pathOf(service.fullName),
			label: `service ${service.fullName}`,
			declares: (name) =>
				[...unary, ...streams].flatMap((suffix) => [
					schemaName(`${name}${suffix}`),
					`type ${identifier(`${name}${suffix}`)}`,
					`type ${name}${suffix}Method`,
				]),
			isService: true,
		});

		for (const method of service.methods) {
			if (method.requiredHeaders.length > 0) {
				this.items.set(`metadata ${service.fullName}.${method.name}`, {
					path: [...pathOf(service.fullName), method.name],
					label: `metadata of ${service.fullName}.${method.name}`,
					declares: (name) => [schemaName(`${name}Metadata`)],
					isService: false,
				});
			}
			if (method.requestStreaming) this.addVariants(messages.get(method.requestType), "Client");
			if (method.responseStreaming) this.addVariants(messages.get(method.responseType), "Server");
		}
	}

	private addVariants(message: ParsedMessage | undefined, direction: StreamDirection): void {
		for (const field of message?.oneofs.flatMap((oneof) => oneof.fields) ?? []) {
			this.items.set(`${direction} ${message?.fullName}.${field}`, {
				path: [...pathOf(message?.fullName ?? ""), field],
				label: `field ${message?.fullName}.${field}`,
				declares: (name) => [schemaName(`${name}${direction}Message`)],
				isService: false,
			});
		}
	}

	private nameOf(key: string): string {
		const name = this.names.get(key);
		if (name === undefined) throw new Error(`No name for ${key}`);
		return name;
	}

	/** Constant of a message or an enum */
	schema(fullName: string): string {
		return schemaName(this.nameOf(`type ${fullName}`));
	}

	enumType(fullName: string): string {
		return identifier(this.nameOf(`type ${fullName}`));
	}

	metadataSchema(service: ParsedService, method: ParsedMethod): string {
		return schemaName(`${this.nameOf(`metadata ${service.fullName}.${method.name}`)}Metadata`);
	}

	variantSchema(message: ParsedMessage, field: ParsedField, direction: StreamDirection): string {
		return schemaName(`${this.nameOf(`${direction} ${message.fullName}.${field.name}`)}${direction}Message`);
	}

	/** Names for the unary methods, or for the streaming methods, of a service */
	service(service: ParsedService, kind: "unary" | "streams"): { schema: string; type: string; methodType: string } {
		const suffix = kind === "streams" && service.methods.some(isUnary) ? "Streams" : "";
		const name = `${this.nameOf(`service ${service.fullName}`)}${suffix}`;
		return { schema: schemaName(name), type: identifier(name), methodType: `${name}Method` };
	}
}

function resolveNames(items: Map<string, NamedItem>, file: string): Map<string, string> {
	const lengths = new Map([...items.values()].map((item) => [item, 1]));
	const nameOf = (item: NamedItem): string => {
		const parts = item.path.slice(-(lengths.get(item) ?? 1));
		return parts.length === 1 ? parts[0] : parts.map(upperFirst).join("");
	};
	const canGrow = (item: NamedItem): boolean => (lengths.get(item) ?? 1) < item.path.length;

	for (;;) {
		const growing = new Set<NamedItem>();
		for (const group of itemsByDeclaration(items, nameOf)) {
			if (group.length === 1) continue;
			const others = group.filter((item) => !item.isService && canGrow(item));
			for (const item of others.length > 0 ? others : group.filter(canGrow)) growing.add(item);
		}
		if (growing.size === 0) break;
		for (const item of growing) lengths.set(item, (lengths.get(item) ?? 1) + 1);
	}

	// A conflict that is left is an error of the registry
	const registry = new NameRegistry(file);
	return new Map(
		[...items].map(([key, item]) => {
			const name = nameOf(item);
			registry.declare(item.declares(name), item.label);
			return [key, name];
		})
	);
}

function itemsByDeclaration(items: Map<string, NamedItem>, nameOf: (item: NamedItem) => string): NamedItem[][] {
	const groups = new Map<string, NamedItem[]>();
	for (const item of items.values()) {
		for (const declaration of item.declares(nameOf(item))) {
			groups.set(declaration, [...(groups.get(declaration) ?? []), item]);
		}
	}
	return [...groups.values()];
}
