/**
 * Checks of the adapter options.
 */

import {
	checkBoolean,
	checkDuration,
	checkOptions,
	invalidOption,
	isObject,
	type OptionCheck,
	required,
} from "testurio/internal";

const OWNER = "KafkaAdapter";
const ADDRESS = "a host with its port and without protocol";
const LOG_LEVELS = [0, 1, 2, 4, 5];

const checkObject: OptionCheck = (owner, path, value) => {
	if (!isObject(value)) throw invalidOption(owner, path, "an object", value);
};

const checkName: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || value === "") throw invalidOption(owner, path, "a text", value);
};

const checkBrokers: OptionCheck = (owner, path, value) => {
	const example = 'write brokers: ["localhost:9092"].';
	if (!Array.isArray(value) || value.length === 0) {
		throw invalidOption(owner, path, "a list of addresses", value, example);
	}
	for (const [index, broker] of value.entries()) {
		const place = `${path}[${index}]`;
		if (typeof broker === "string" && broker.includes("@")) {
			const hint = "user name and password belong to the option sasl.";
			throw invalidOption(owner, place, ADDRESS, "an address with credentials", hint);
		}
		if (typeof broker !== "string" || !/^[^\s/]+:\d+$/.test(broker)) {
			throw invalidOption(owner, place, ADDRESS, broker, example);
		}
	}
};

const checkLogLevel: OptionCheck = (owner, path, value) => {
	if (!LOG_LEVELS.some((level) => level === value)) {
		throw invalidOption(owner, path, `one of ${LOG_LEVELS.join(", ")}`, value);
	}
};

const checkSsl: OptionCheck = (owner, path, value) => {
	if (typeof value !== "boolean" && !isObject(value)) {
		throw invalidOption(owner, path, "true, false or an object of TLS options", value);
	}
};

const checkSubscribeParams: OptionCheck = (owner, path, value) => {
	checkObject(owner, path, value);
	const { groupId, fromBeginning } = Object(value);
	if (groupId !== undefined) checkName(owner, `${path}.groupId`, groupId);
	if (fromBeginning !== undefined) checkBoolean(owner, `${path}.fromBeginning`, fromBeginning);
};

/** Options of earlier versions */
const movedTo =
	(target: string): OptionCheck =>
	(owner, path, value) => {
		throw invalidOption(owner, path, "no option of this name", value, `use ${target}.`);
	};

export function checkKafkaConfig(config: unknown): void {
	checkOptions(OWNER, config, {
		brokers: required(checkBrokers),
		clientId: checkName,
		defaultSubscribeParams: checkSubscribeParams,
		connectionTimeout: checkDuration,
		requestTimeout: checkDuration,
		groupJoinTimeoutMs: checkDuration,
		ssl: checkSsl,
		sasl: checkObject,
		logLevel: checkLogLevel,
		kafkaOptions: checkObject,
		producerOptions: checkObject,
		consumerOptions: checkObject,
		testMode: checkBoolean,
		groupId: movedTo("defaultSubscribeParams.groupId"),
		fromBeginning: movedTo("defaultSubscribeParams.fromBeginning"),
	});
}
