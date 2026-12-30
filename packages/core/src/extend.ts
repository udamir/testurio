/** Public entry `testurio/extend`: experimental until 1.0 */

export type { DescribedArguments } from "./components/base/hook-builder";
export type { ModuleCode } from "./errors/catalogue";
export { isSecretField } from "./errors/redact";
export { defineComponent, event, moduleError, timeLimit, type WithSteps, withSteps } from "./extend/define";
export type {
	Component,
	ComponentDefinition,
	Decide,
	EventOptions,
	EventType,
	FailedTestCase,
	Finding,
	HookOptions,
	HookSteps,
	MessageOf,
	MessageSteps,
	ModuleContext,
	Outcome,
	ResultSteps,
	SchemaOption,
	SecretOption,
	StepMaker,
	StepRun,
	TestCaseRef,
	TimeLimit,
	WaitOptions,
} from "./extend/types";
/** Named in the declarations of a module whose steps are those of the HttpProtocol that it is given */
export type { HttpServiceOfSchema, TransformHttpService } from "./protocols/http/http.types";
