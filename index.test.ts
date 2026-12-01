import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { DEFAULTS, ICONS, bar, fmtDuration, fmtTokens, loadConfig, PRISM_VERSION, safeFg } from "./index.ts";

/** Structural stand-in for pi's Theme: colors by 256-index, throws on unknown tokens like the real one. */
function mockTheme(ap: "dark" | "light" = "dark", mode: "truecolor" | "256color" = "truecolor"): Theme {
	const idx: Record<string, number> = {
		text: 7, muted: 8, dim: 8, accent: 13, success: 2, warning: 3, error: 1,
		mdLink: 12, bashMode: 6, thinkingOff: 8, thinkingMinimal: 14, thinkingLow: 14, thinkingMedium: 13,
		thinkingHigh: 13, thinkingXhigh: 5, thinkingMax: 1,
	};
	const code = (tok: string) => {
		if (!(tok in idx)) throw new Error(`Unknown theme color: ${tok}`);
		return `\x1b[38;5;${idx[tok]}m`;
	};
	return {
		appearance: ap,
		fg: (tok: string, s: string) => `${code(tok)}${s}\x1b[0m`,
		bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
		getColorMode: () => mode,
		getFgAnsi: (tok: string) => code(tok),
		getThinkingBorderColor: (lvl: string) => (s: string) => `${code(`thinking${lvl[0]!.toUpperCase()}${lvl.slice(1)}`)}${s}\x1b[0m`,
	} as unknown as Theme;
}
const T = mockTheme();

test("skeleton loads", () => {
	assert.equal(PRISM_VERSION, "0.1.0");
});

test("loadConfig: undefined → defaults, no warnings", () => {
	const r = loadConfig(undefined);
	assert.equal(r.cfg.enabled, true);
	assert.equal(r.cfg.icons, "nerd");
	assert.deepEqual(r.cfg.context, { warn: 50, danger: 80, barWidth: 10 });
	assert.deepEqual(r.cfg.cache, { good: 80, ok: 50 });
	assert.deepEqual(r.cfg.tools, { maxGroups: 4 });
	assert.deepEqual(r.cfg.tps, { enabled: true, sparkline: 12, gauge: 11 });
	assert.deepEqual(r.warnings, []);
});

test("loadConfig: valid values pass through and missing keys keep defaults", () => {
	const r = loadConfig({
		enabled: false,
		icons: "ascii",
		context: { warn: 60, barWidth: 6 },
		cache: { good: 90 },
		tools: { maxGroups: 2 },
		tps: { sparkline: 8, gauge: 9 },
	});
	assert.deepEqual(r.cfg, {
		enabled: false,
		icons: "ascii",
		context: { warn: 60, danger: 80, barWidth: 6 },
		cache: { good: 90, ok: 50 },
		tools: { maxGroups: 2 },
		tps: { enabled: true, sparkline: 8, gauge: 9 },
	});
	assert.deepEqual(r.warnings, []);
});

test("loadConfig: wrong types and out-of-range values fall back with one warning each; unknown keys ignored", () => {
	const r = loadConfig({
		enabled: "yes",
		icons: "emoji",
		context: { warn: 101, barWidth: 2.5 },
		cache: [],
		tps: { sparkline: 3, gauge: 99 },
		bogus: 1,
	});
	assert.equal(r.cfg.enabled, true);
	assert.equal(r.cfg.icons, "nerd");
	assert.deepEqual(r.cfg.context, { warn: 50, danger: 80, barWidth: 10 });
	assert.deepEqual(r.cfg.cache, { good: 80, ok: 50 });
	assert.deepEqual(r.cfg.tools, { maxGroups: 4 });
	assert.deepEqual(r.cfg.tps, { enabled: true, sparkline: 12, gauge: 11 });
	assert.equal(r.warnings.length, 7);
	assert.ok(r.warnings.some((w) => w.includes("piPrism.icons")));
	assert.ok(r.warnings.some((w) => w.includes("piPrism.cache")));
	assert.ok(r.warnings.every((w) => w.startsWith("piPrism.")));
	assert.ok(r.warnings.every((w) => !w.includes("bogus")));
});

test("loadConfig: a non-object namespace → one warning and full defaults", () => {
	for (const bad of [null, "piPrism", 42, []]) {
		const r = loadConfig(bad);
		assert.deepEqual(r.cfg, DEFAULTS);
		assert.equal(r.warnings.length, 1);
		assert.ok(r.warnings[0]!.startsWith("piPrism: expected an object"));
	}
});

test("fmtDuration: seconds with one decimal under 10s, then integer units", () => {
	assert.equal(fmtDuration(4200), "4.2s");
	assert.equal(fmtDuration(42_000), "42s");
	assert.equal(fmtDuration(204_000), "3m 24s");
	assert.equal(fmtDuration(2 * 3_600_000 + 32 * 60_000), "2h 32m");
	assert.equal(fmtDuration(27 * 3_600_000), "1d 3h");
	assert.equal(fmtDuration(-5), "0.0s");
	// Upper boundaries of each unit bucket.
	assert.equal(fmtDuration(59_999), "59s");
	assert.equal(fmtDuration(3_599_999), "59m 59s");
	assert.equal(fmtDuration(86_399_999), "23h 59m");
	assert.equal(fmtDuration(86_400_000), "1d 0h");
});

test("fmtTokens: matches pi's built-in formatTokens", () => {
	assert.deepEqual([999, 1234, 45_600, 3_900_000, 12_000_000].map(fmtTokens), ["999", "1.2k", "46k", "3.9M", "12M"]);
});

test("bar: rounds the filled cell count, clamps, and has an ascii variant", () => {
	assert.equal(bar(0.138, 10, "nerd"), "█░░░░░░░░░");
	assert.equal(bar(0.6, 5, "ascii"), "###--");
	assert.equal(bar(1.5, 3, "nerd"), "███");
	assert.equal(bar(-1, 3, "nerd"), "░░░");
	assert.equal(bar(0.95, 10, "nerd"), "██████████");
});

test("safeFg: falls back to muted when the theme lacks a token", () => {
	assert.equal(safeFg(T, "accent", "x"), "\x1b[38;5;13mx\x1b[0m");
	assert.equal(safeFg(T, "nope" as never, "x"), "\x1b[38;5;8mx\x1b[0m");
});

test("ICONS: both sets have every key", () => {
	assert.deepEqual(Object.keys(ICONS.nerd).sort(), Object.keys(ICONS.ascii).sort());
	assert.equal(ICONS.nerd.model, "\uF221");
});
