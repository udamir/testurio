/**
 * The address of the other side, which may be a function that is asked at the start.
 */

import type { Address, IBaseProtocol, TargetAddress } from "../../protocols/base";
import type { Component } from "./base.types";
import { addressCheck, componentRef } from "./component-options";
import { callUser } from "./user-function";

type Owner = Pick<Component, "name"> & { readonly kind: string; readonly protocol: IBaseProtocol };

export async function resolveTarget({ kind, name, protocol }: Owner, target: TargetAddress): Promise<Address> {
	if (typeof target !== "function") return target;
	const place = { component: name, componentType: kind, function: "targetAddress" };
	const address = await callUser(target, place);
	addressCheck(protocol)(componentRef(kind, name), "targetAddress()", address);
	// The function may return the same object again with another port. Its fields may be getters.
	const { host, port, path, tls } = address;
	return { host, port, ...(path !== undefined && { path }), ...(tls !== undefined && { tls }) };
}
