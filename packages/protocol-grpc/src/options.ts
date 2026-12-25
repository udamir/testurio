/**
 * Checks of the options that both protocols have.
 */

import { checkDuration, invalidOption, isObject, type OptionCheck, type OptionRules } from "testurio/internal";

export const checkName: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || value === "") throw invalidOption(owner, path, "a name", value);
};

const checkPaths: OptionCheck = (owner, path, value) => {
	if ([value].flat().every((item) => typeof item === "string")) return;
	throw invalidOption(owner, path, "the path of a .proto file, or a list of them", value);
};

const checkChannelOptions: OptionCheck = (owner, path, value) => {
	if (!isObject(value)) throw invalidOption(owner, path, "an object with options of @grpc/grpc-js", value);
};

export const NO_PATH_HINT = "remove it, the service and its method are the path of a call.";

export const COMMON_RULES: OptionRules = {
	protoPath: checkPaths,
	serviceName: checkName,
	timeout: checkDuration,
	channelOptions: checkChannelOptions,
};
