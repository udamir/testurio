/**
 * The address of the other side, which may be a function that is asked at the start.
 */

import { checkAddress } from "../../errors/checks";
import type { Address, TargetAddress } from "../../protocols/base";
import type { Component } from "./base.types";
import { componentRef } from "./component-options";
import { callUser } from "./user-function";

type Owner = Pick<Component, "name"> & { readonly kind: string };

export async function resolveTarget({ kind, name }: Owner, target: TargetAddress): Promise<Address> {
	if (typeof target !== "function") return target;
	const place = { component: name, componentType: kind, function: "targetAddress" };
	const address = await callUser(target, place);
	checkAddress(componentRef(kind, name), "targetAddress()", address);
	return address;
}
