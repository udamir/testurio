/**
 * T-24: a browser that is not installed, and wrong options.
 */

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Browser, type BrowserOptions } from "@testurio/browser";
import { chromium } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAlive } from "../helpers/browser-processes";
import { FILES } from "../helpers/browser-site";
import { runCase } from "../helpers/run-case";

// Playwright reads it when it loads
vi.hoisted(() => {
	process.env.PLAYWRIGHT_BROWSERS_PATH = `${process.cwd()}/temp/no-browsers`;
});

const targetAddress = { host: "localhost", port: 1 };
const start = async (options: Partial<BrowserOptions>) => {
	const browser = new Browser("ui", { targetAddress, ...options });
	const { failure, error = "" } = await runCase([browser], () => {});
	return { code: failure?.code, error };
};

describe("T-24: a missing browser", () => {
	it("names the command that installs it", async () => {
		const { code, error } = await start({});
		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toContain(
			[
				'Browser "ui" could not start: Chromium is not installed.',
				"  Fix: npx playwright install chromium",
				'  or use the installed Chrome: launch: { channel: "chrome" }',
			].join("\n")
		);
		expect(error).not.toMatch(/[╔║]/);
		expect((await start({ browser: "webkit" })).error).toContain(
			"WebKit is not installed.\n  Fix: npx playwright install webkit"
		);
	});

	it("also of a channel", async () => {
		// Nobody has the version of the developers of this browser. It exists for Linux too, unlike "msedge-canary"
		const { code, error } = await start({ launch: { channel: "msedge-dev" } });
		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toContain('the browser "msedge-dev" is not installed.\n  Fix: npx playwright install msedge-dev');
	});

	it("another error of the start keeps its text", async () => {
		const { code, error } = await start({ launch: { executablePath: path.resolve("package.json") } });
		expect(code).toBe("ERR_COMPONENT_START");
		expect(error).toMatch(/Browser "ui" could not start: .*(EACCES|Failed to launch|spawn)/);
	});
});

describe("T-37: a browser that does not start in time", () => {
	afterEach(() => void vi.restoreAllMocks());

	it.each<[string, BrowserOptions["launch"], number]>([
		["30 s without options", undefined, 30_000],
		["30 s beside other options", { channel: "chrome" }, 30_000],
		["30 s for undefined", { timeout: undefined }, 30_000],
		["a shorter one of the user", { timeout: 1234 }, 1234],
		["a longer one of the user", { timeout: 60_000 }, 60_000],
		["0, no limit", { timeout: 0 }, 0],
	])("%s", async (_, launch, timeout) => {
		const spy = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("not now"));
		await start({ launch });
		expect(spy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...launch, timeout }));
	});

	it.skipIf(process.platform === "win32")("is an error of the start that names the limit", async () => {
		const dir = path.join(FILES, `slow-start-${process.pid}`);
		const [program, note] = [path.join(dir, "browser.sh"), path.join(dir, "pid")];
		mkdirSync(dir, { recursive: true });
		try {
			writeFileSync(program, `#!/bin/sh\necho $$ > "${note}"\nexec sleep 60\n`);
			chmodSync(program, 0o755);
			const { code, error } = await start({ launch: { executablePath: program, timeout: 2000 } });
			expect(code).toBe("ERR_COMPONENT_START");
			expect(error).toMatch(/Browser "ui" could not start: .*Timeout 2000ms exceeded/);
		} finally {
			// Playwright itself does that 30 s later
			const pid = Number(readFileSync(note, "utf8"));
			if (isAlive(pid)) process.kill(pid, "SIGKILL");
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("options", () => {
	it.each<[string, unknown, RegExp]>([
		["targetAddress", undefined, /"targetAddress"/],
		["targetAddress", { host: "localhost", port: 1, path: "/shop" }, /"targetAddress.path"[\s\S]*definePage/],
		["browser", "chrome", /one of "chromium", "firefox", "webkit"/],
		["launch", { handleSIGINT: true }, /"launch.handleSIGINT"/],
		["launch", "chrome", /options of Playwright/],
		["context", { baseURL: "http://localhost" }, /"context.baseURL"/],
		["timeout", -1, /"timeout"/],
		["trace", "on", /"trace"/],
		["withoutScreenshots", 1, /"withoutScreenshots"/],
		["outputDir", "", /"outputDir"/],
		["lifetime", "day", /"lifetime"/],
		["headless", true, /"headless"/],
	])("a wrong %s is refused at once", (name, value, text) => {
		expect(() => Reflect.construct(Browser, ["ui", { targetAddress, [name]: value }])).toThrow(text);
	});

	it("tells its address only when it is known", () => {
		expect(new Browser("ui", { targetAddress }).getAddresses()).toEqual({ target: targetAddress });
		expect(new Browser("ui", { targetAddress: () => targetAddress }).getAddresses()).toEqual({ target: undefined });
	});
});
