import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import {
	backgroundAnsi,
	type Color,
	colorToOklch,
	foregroundAnsi,
	rgbColor,
	stripTerminalSequences,
	visibleWidth,
} from "@earendil-works/pi-tui";
import prism, {
	bar,
	type Config,
	cleanName,
	countUntracked,
	DEFAULTS,
	type EntryLike,
	fit,
	fmtDuration,
	fmtTokens,
	fmtTps,
	GIT_POLL_MS,
	type GitRunner,
	type GitStatus,
	gauge,
	gitStatusText,
	gradient,
	ICONS,
	loadConfig,
	newRun,
	newToolState,
	PRISM_VERSION,
	PrismCard,
	paintTps,
	parseNumstat,
	plainBrush,
	type ReasoningCapable,
	type Row,
	type RunState,
	rainbow,
	readGitStatus,
	renderRows,
	row1,
	row2,
	row3,
	type Seg,
	type SessStats,
	safeFg,
	seg,
	sessionStats,
	sparkline,
	type ThinkingLevel,
	TIERS,
	type Timers,
	Tps,
	type TpsView,
	tierAnsi,
	tierOf,
	tokEst,
	tokenColor,
	tonal,
	toolSeg,
	topThinkingLevel,
	tpsNum,
} from "./index.ts";

/** Each token's 256-colour index, and the colour pi's built-in dark theme gives it (what `colors` hands to blocks). */
const TOKENS: Record<string, readonly [index: number, hex: string]> = {
	text: [7, "#dee0e1"],
	muted: [8, "#9da5a9"],
	dim: [8, "#7e888e"],
	borderMuted: [8, "#768186"],
	accent: [13, "#a798d7"],
	success: [2, "#68b78d"],
	warning: [3, "#cd9a22"],
	error: [1, "#ea7f81"],
	mdLink: [12, "#69add0"],
	bashMode: [6, "#5eb286"],
	thinkingOff: [8, "#6c767b"],
	thinkingMinimal: [14, "#68808d"],
	thinkingLow: [14, "#5489a4"],
	thinkingMedium: [13, "#6185cc"],
	thinkingHigh: [13, "#9776e5"],
	thinkingXhigh: [5, "#de54c1"],
	thinkingMax: [1, "#fe5462"],
	toolPendingBg: [17, "#34383a"],
};
const hexRgb = (hex: string): Color =>
	rgbColor(
		Number.parseInt(hex.slice(1, 3), 16),
		Number.parseInt(hex.slice(3, 5), 16),
		Number.parseInt(hex.slice(5, 7), 16),
	);

/**
 * Structural stand-in for pi's Theme, faithful where rendering depends on it: `fg()` closes with SGR 39
 * and `bg()` with 49 (never a full reset), and `style()` closes in reverse order, so colours compose.
 */
function mockTheme(ap: "dark" | "light" = "dark", mode: "truecolor" | "256color" = "truecolor"): Theme {
	const code = (tok: string): string => {
		if (!(tok in TOKENS)) throw new Error(`Unknown theme color: ${tok}`);
		return `\x1b[38;5;${TOKENS[tok][0]}m`;
	};
	const ansi = (c: unknown, bg: boolean): string => {
		if (typeof c !== "string") return (bg ? backgroundAnsi : foregroundAnsi)(c as Color, mode);
		if (!(c in TOKENS)) throw new Error(`Unknown theme color: ${c}`);
		return `${bg ? "\x1b[48" : "\x1b[38"};5;${TOKENS[c][0]}m`;
	};
	return {
		appearance: ap,
		colors: Object.fromEntries(Object.keys(TOKENS).map((k) => [k, hexRgb(TOKENS[k]![1])])),
		style: (text: string, o: { fg?: unknown; bg?: unknown; bold?: boolean }): string => {
			let prefix = "";
			let suffix = "";
			if (o.fg !== undefined) {
				prefix += ansi(o.fg, false);
				suffix = "\x1b[39m";
			}
			if (o.bg !== undefined) {
				prefix += ansi(o.bg, true);
				suffix = `\x1b[49m${suffix}`;
			}
			if (o.bold) {
				prefix += "\x1b[1m";
				suffix = `\x1b[22m${suffix}`;
			}
			return `${prefix}${text}${suffix}`;
		},
		fg: (tok: string, s: string) => `${code(tok)}${s}\x1b[39m`,
		bg: (tok: string, s: string) => `${ansi(tok, true)}${s}\x1b[49m`,
		bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
		getColorMode: () => mode,
		getFgAnsi: (tok: string) => code(tok),
		getThinkingBorderColor: (lvl: string) => (s: string) =>
			`${code(`thinking${lvl[0]!.toUpperCase()}${lvl.slice(1)}`)}${s}\x1b[39m`,
	} as unknown as Theme;
}
const T = mockTheme();
const plain = (s: string): string => stripTerminalSequences(s);
const paint = (tok: string, s: string): string => `\x1b[38;5;${TOKENS[tok]![0]}m${s}\x1b[39m`;
const rgb = (hex: string): string => {
	const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
	return `\x1b[38;2;${r};${g};${b}m`;
};

// Nerd Font glyphs by name: oct-cpu, md-database, md-folder, dev-git_branch, md-tools, md-pulse, md-clock, md-sigma, pl triangle.
const MODEL = "\u{F4BC}",
	CTX = "\u{F01BC}",
	DIR = "\u{F024B}",
	GIT = "\uE725",
	TOOLS = "\u{F1064}",
	RUN = "\u{F0430}",
	UP = "\u{F0954}",
	TOK = "\u{F04A0}",
	ARROW = "\uE0B0";

test("version: PRISM_VERSION is the package version", () => {
	const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
	assert.equal(PRISM_VERSION, pkg.version);
});

test("loadConfig: undefined → defaults, no warnings", () => {
	const r = loadConfig(undefined);
	assert.equal(r.cfg.enabled, true);
	assert.equal(r.cfg.icons, "nerd");
	assert.equal(r.cfg.style, "blocks");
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
		style: "plain",
		context: { warn: 60, barWidth: 6 },
		cache: { good: 90 },
		tools: { maxGroups: 2 },
		tps: { sparkline: 8, gauge: 9 },
	});
	assert.deepEqual(r.cfg, {
		enabled: false,
		icons: "ascii",
		style: "plain",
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

test("loadConfig: every setting is validated — an invalid value on any path warns and falls back", () => {
	// Walks the defaults, so a setting added below without a validator fails here.
	const leaves = (o: object, prefix = ""): string[] =>
		Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? leaves(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
	for (const path of leaves(DEFAULTS)) {
		const bad: Record<string, unknown> = {};
		let at: Record<string, unknown> = bad;
		const parts = path.split(".");
		for (const p of parts.slice(0, -1)) at = at[p] = {} as Record<string, unknown>;
		at[parts.at(-1)!] = "__invalid__";
		const r = loadConfig(bad);
		assert.ok(
			r.warnings.some((w) => w.startsWith(`piPrism.${path}`)),
			`${path} warns`,
		);
		assert.deepEqual(r.cfg, DEFAULTS, `${path} falls back`);
	}
	assert.deepEqual(loadConfig({ style: "boxed" }).warnings, [
		'piPrism.style: expected "blocks" or "plain", got "boxed"; using "blocks"',
	]);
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

test("bar: rounds the filled cell count, clamps, keeps one cell for any non-zero fill, and has an ascii variant", () => {
	assert.equal(bar(0.138, 10, "nerd"), "█░░░░░░░░░");
	assert.equal(bar(0.03, 10, "nerd"), "█░░░░░░░░░");
	assert.equal(bar(0.6, 5, "ascii"), "###--");
	assert.equal(bar(1.5, 3, "nerd"), "███");
	assert.equal(bar(-1, 3, "nerd"), "░░░");
	assert.equal(bar(0, 3, "nerd"), "░░░");
	assert.equal(bar(0.95, 10, "nerd"), "██████████");
});

test("safeFg: falls back to muted when the theme lacks a token", () => {
	assert.equal(safeFg(T, "accent", "x"), paint("accent", "x"));
	assert.equal(safeFg(T, "nope" as never, "x"), paint("muted", "x"));
});

test("tokenColor: a token's concrete colour, undefined when the theme lacks it", () => {
	assert.deepEqual(tokenColor(T, "toolPendingBg"), rgbColor(0x34, 0x38, 0x3a));
	assert.equal(tokenColor({ ...T, colors: {} } as Theme, "toolPendingBg"), undefined);
});

test("ICONS: every nerd glyph is one pinned Nerd Font v3 code point; both sets share keys", () => {
	const ranges = /^[\uE0A0-\uE0D7\uE700-\uE810\uEA60-\uEC7F\uF000-\uF2E0\u{F0001}-\u{F1AF0}\u{F400}-\u{F533}]$/u;
	for (const [use, g] of Object.entries(ICONS.nerd))
		assert.ok(ranges.test(g), `${use}: U+${g.codePointAt(0)!.toString(16).toUpperCase()} is outside Nerd Font v3`);
	assert.deepEqual(Object.keys(ICONS.nerd).sort(), Object.keys(ICONS.ascii).sort());
	// oct-cpu · md-database · md-folder · dev-git_branch · md-tools · md-pulse · md-clock · md-sigma
	assert.deepEqual(ICONS.nerd, {
		model: "\u{F4BC}",
		ctx: "\u{F01BC}",
		dir: "\u{F024B}",
		git: "\uE725",
		tools: "\u{F1064}",
		run: "\u{F0430}",
		up: "\u{F0954}",
		toolCount: "\u{F1064}",
		tok: "\u{F04A0}",
	});
	assert.deepEqual(ICONS.ascii, {
		model: "",
		ctx: "ctx",
		dir: "",
		git: "git:",
		tools: "",
		run: "",
		up: "up",
		toolCount: "tools",
		tok: "tok",
	});
});

test("cleanName: strips control and format characters (bidi overrides, zero-width) and nothing else", () => {
	assert.equal(cleanName("web\u202Esearch\u200B\nok\u{F4BC} 宽度"), `websearchok${MODEL} 宽度`);
});

test("fit: joins with the separator when everything fits; counts separator width; empty → empty", () => {
	assert.equal(fit([seg("a", 1), seg("b", 2)], 10, " · "), "a · b");
	assert.equal(fit([seg("a", 1), seg("b", 1)], 2, " "), "a");
	assert.equal(fit([], 10, " "), "");
});

test("fit: drops the lowest priority first, rightmost on ties", () => {
	const s = [seg("aa", 5), seg("bb", 1), seg("cc", 1)];
	assert.equal(fit(s, 5, ""), "aabb");
	assert.equal(fit(s, 3, ""), "aa");
});

test("fit: swaps to a fallback before dropping, follows the chain, then drops", () => {
	const chain = seg("LONG", 90, { fallback: () => seg("mid", 50, { fallback: () => seg("x", 30) }) });
	const s = [seg("A", 100), chain];
	assert.equal(fit(s, 10, ""), "ALONG");
	assert.equal(fit(s, 4, ""), "Amid");
	assert.equal(fit(s, 2, ""), "Ax");
	assert.equal(fit(s, 1, ""), "A");
});

test("fit: sticky segments survive and the line is truncated when only sticky remain", () => {
	const s = [seg("abc", 100, { sticky: true }), seg("de", 1, { sticky: true })];
	assert.equal(fit(s, 5, ""), "abcde");
	const t = fit(s, 4, "");
	assert.equal(visibleWidth(t), 4);
	assert.ok(t.startsWith("abc") && t.includes("…"));
});

test("fit: widths ignore ANSI codes", () => {
	const colored = seg("\x1b[31mab\x1b[0m", 1);
	assert.equal(colored.w, 2);
	assert.equal(fit([colored, seg("c", 1)], 3, ""), "\x1b[31mab\x1b[0mc");
	assert.equal(fit([seg("宽度", 1), seg("x", 1)], 4, ""), "宽度");
	// Everything dropped → "" (how row 2 hides); sticky survives a lower-pri neighbour that does not fit.
	assert.equal(fit([seg("ab", 1)], 1, ""), "");
	assert.equal(fit([seg("m", 100, { sticky: true }), seg("x", 1)], 1, ""), "m");
});

test("fit: zero-width segments never leave a stray separator", () => {
	assert.equal(fit([seg("a", 2), seg("", 1), seg("b", 3)], 10, " "), "a b");
	assert.equal(fit([seg("a", 2), seg("", 1)], 10, " "), "a");
	assert.equal(
		fit([seg("a", 2), seg("", 1)], 10, " ", () => "]"),
		"a]",
	);
	// A fallback that shortens to nothing drops the segment instead of parking it.
	assert.equal(fit([seg("abc", 1, { fallback: () => seg("", 9) }), seg("de", 5)], 2, ""), "de");
});

test("fit: a separator function sees both neighbours; the tail lands only when everything fits", () => {
	const a = seg("aa", 3, { sticky: true }),
		b = seg("bb", 1),
		c = seg("cc", 2);
	const sep = (l: Seg, r: Seg): string => (l.pri < r.pri ? "|" : "/");
	const tail = (last: Seg): string => `[${last.text}]`;
	assert.equal(fit([a, b, c], 13, sep, tail), "aa/bb|cc[cc]");
	assert.equal(fit([a, b, c], 12, sep, tail), "aa/bb|cc[cc]");
	assert.equal(fit([a, b, c], 11, sep, tail), "aa/cc[cc]");
	assert.equal(fit([a, b, c], 6, sep, tail), "aa[aa]");
	assert.equal(fit([a, b, c], 3, sep, tail), "aa"); // the sticky segment fits alone, but not with the tail
	assert.equal(plain(fit([a, b, c], 1, sep, tail)), "…");
});

test("renderRows: fits each row, drops empty lines, and closes every attribute a line opened", () => {
	const r = (segs: Seg[], sep = " "): Row => ({ segs, sep });
	assert.deepEqual(renderRows([r([seg("a", 1)]), r([]), r([seg("b", 1)], " · ")], 10), ["a\x1b[0m", "b\x1b[0m"]);
	assert.deepEqual(renderRows([r([], " · ")], 10), []);
});

test("tierOf: ten tiers with the spec's boundaries", () => {
	const ids = [
		-1, 39.9, 40, 69.9, 70, 149.9, 150, 199.9, 200, 299.9, 300, 499.9, 500, 799.9, 800, 999.9, 1000, 1999.9, 2000,
		99_999,
	].map((v) => tierOf(v).id);
	assert.deepEqual(ids, [
		"slow",
		"slow",
		"moderate",
		"moderate",
		"smooth",
		"smooth",
		"brisk",
		"brisk",
		"fast",
		"fast",
		"rapid",
		"rapid",
		"veryFast",
		"veryFast",
		"extreme",
		"extreme",
		"hyper",
		"hyper",
		"ultra",
		"ultra",
	]);
});

test("tierAnsi: every tier's dark and light hex resolves to its exact truecolor SGR; 256-colour quantizes", () => {
	for (const tier of TIERS) {
		assert.equal(tierAnsi(tier, mockTheme("dark", "truecolor")), rgb(tier.dark), `${tier.id} dark`);
		assert.equal(tierAnsi(tier, mockTheme("light", "truecolor")), rgb(tier.light), `${tier.id} light`);
	}
	const q = tierAnsi(TIERS[0]!, mockTheme("dark", "256color"));
	assert.ok(q.startsWith("\x1b[38;5;") && q.endsWith("m") && /^\d+$/.test(q.slice(7, -1)));
});

test("paintTps: ultra renders a per-character gradient only in truecolor; colours close the foreground only", () => {
	const g = paintTps("abcd", 2500, mockTheme("dark", "truecolor"));
	assert.equal(g.split("\x1b[38;2;").length - 1, 4);
	assert.ok(g.endsWith(`d\x1b[39m`));
	assert.equal(plain(g), "abcd");
	const p = paintTps("abcd", 2500, mockTheme("dark", "256color"));
	assert.equal(p.split("\x1b[38;5;").length - 1, 1);
	assert.equal(p, `${tierAnsi(TIERS[9]!, mockTheme("dark", "256color"))}abcd\x1b[39m`);
});

test("paintTps: a single ultra character uses the fallback color; non-ultra is a flat color", () => {
	assert.equal(paintTps("x", 2500, mockTheme("dark", "truecolor")), "\x1b[38;2;167;139;250mx\x1b[39m");
	assert.equal(paintTps("x", 2500, mockTheme("light", "truecolor")), "\x1b[38;2;103;70;210mx\x1b[39m");
	assert.equal(paintTps("hi", 45, mockTheme("dark", "truecolor")), "\x1b[38;2;245;185;68mhi\x1b[39m");
});

test("fmtTps / tpsNum", () => {
	assert.equal(fmtTps(7.26), "7.3");
	assert.equal(fmtTps(47.2), "47");
	assert.equal(fmtTps(1234.5), "1235");
	assert.equal(plain(tpsNum(2500, T)), "2500✦");
	assert.equal(plain(tpsNum(100, T)), "100");
});

test("gradient: endpoints are the exact stop colors and the middle is the blended stop", () => {
	// dark stops #60a5fa → #a78bfa → #c084fc
	assert.equal(
		gradient("abc", "dark"),
		"\x1b[38;2;96;165;250ma\x1b[38;2;167;139;250mb\x1b[38;2;192;132;252mc\x1b[39m",
	);
	assert.equal(gradient("", "dark"), "");
});

test("paintTps: empty text is empty; tierOf maps non-finite input to the slowest tier", () => {
	assert.equal(paintTps("", 45, T), "");
	assert.equal(paintTps("", 2500, T), "");
	assert.equal(tierOf(Number.NaN).id, "slow");
	assert.equal(tierOf(Number.POSITIVE_INFINITY).id, "slow");
});

test("sparkline: empty → empty string", () => {
	assert.equal(sparkline([], 12, T), "");
});

test("sparkline: min–max normalizes over the window, dim-padded on the left, capped to len", () => {
	assert.equal(plain(sparkline([40, 42, 45], 5, T)), "··▁▄█");
	assert.equal(visibleWidth(sparkline([40, 42, 45], 5, T)), 5);
	assert.equal(plain(sparkline([1, 2, 3, 4, 5, 6], 3, T)), "▁▅█");
	assert.equal(plain(sparkline([40, 42, 45], 3, T)), "▁▄█");
});

test("sparkline: flat series → mid bar, all-zero → bottom bar", () => {
	assert.equal(plain(sparkline([50, 50], 4, T)), "··▄▄");
	assert.equal(plain(sparkline([0, 0], 2, T)), "▁▁");
});

test("gauge: 1/8 sub-cell fill with a 40 tps floor and peak scaling", () => {
	const plainG = (tps: number, peak = 0, len = 4) => plain(gauge(tps, len, peak, T));
	assert.equal(plainG(0), "▕····▏");
	assert.equal(plainG(5), "▕▌···▏");
	assert.equal(plainG(20), "▕██··▏");
	assert.equal(plainG(30), "▕███·▏");
	assert.equal(plainG(100), "▕████▏");
	assert.equal(plainG(10, 100), "▕▍···▏");
	assert.equal(plainG(1.25), "▕▏···▏");
	assert.equal(plainG(8.75), "▕▉···▏");
	assert.equal(visibleWidth(gauge(47, 11, 0, T)), 13);
});

test("tokEst: ceil(chars / 4)", () => {
	assert.deepEqual([0, 1, 4, 5, 8].map(tokEst), [0, 1, 1, 2, 2]);
});

test("Tps.live: null before the first delta and for the first 300ms, then chars/4 per second", () => {
	const t = new Tps(12);
	assert.equal(t.live(1000), null);
	t.start();
	assert.equal(t.live(1000), null);
	t.delta(400, 1000);
	assert.equal(t.live(1200), null);
	assert.equal(t.live(2000), 100);
	t.delta(400, 2100);
	assert.equal(t.live(3000), 100);
	assert.equal(t.live(5000), 50);
	t.abort();
	t.delta(400, 6000);
	assert.equal(t.live(7000), null);
});

test("Tps.end: real output wins, char estimate is the fallback, tiny/empty streams are skipped, buffers and peak update", () => {
	const t = new Tps(3);
	t.start();
	t.delta(400, 1000);
	assert.equal(t.end(120, 2000), 120);
	t.start();
	t.delta(400, 3000);
	assert.equal(t.end(undefined, 4000), 100);
	t.start();
	assert.equal(t.end(undefined, 5000), undefined);
	t.start();
	t.delta(400, 6000);
	assert.equal(t.end(10, 6050), undefined);
	t.start();
	t.delta(0, 7000);
	assert.equal(t.end(0, 8000), undefined);
	assert.deepEqual(t.spark, [120, 100]);
	assert.equal(t.peak, 120);
	assert.equal(t.all.length, 2);
	assert.equal(t.live(9000), null);
});

test("Tps: buffers are capped", () => {
	const t = new Tps(5, 60, 500);
	for (let i = 0; i < 600; i++) {
		t.start();
		t.delta(400, i * 10_000);
		t.end(100, i * 10_000 + 1000);
	}
	assert.equal(t.all.length, 500);
	assert.equal(t.win.length, 60);
	assert.equal(t.spark.length, 5);
	assert.equal(t.peak, 100);
	// Caps keep the NEWEST values: one distinctive final sample lands at the end of every buffer.
	t.start();
	t.delta(400, 6_000_000);
	t.end(200, 6_001_000);
	assert.deepEqual(t.spark, [100, 100, 100, 100, 200]);
	assert.equal(t.all.at(-1), 200);
	assert.equal(t.win.at(-1)!.v, 200);
});

test("Tps.stats: avg over the last 60s, all-time mean, p95 by sorted index; empty → zeros", () => {
	const t = new Tps(5);
	const now = 1_000_000;
	t.win.push({ v: 10, t: now - 120_000 }, { v: 20, t: now - 1000 }, { v: 30, t: now - 500 });
	for (const v of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) t.all.push(v);
	assert.deepEqual(t.stats(now), { avg: 25, mu: 5.5, p95: 10 });
	assert.deepEqual(new Tps(5).stats(0), { avg: 0, mu: 0, p95: 0 });
});

test("Tps.stats: order statistics are cached between renders and refresh on the next recorded sample", () => {
	const t = new Tps(5);
	t.start();
	t.delta(400, 1000);
	t.end(100, 2000);
	assert.deepEqual(t.stats(3000), { avg: 100, mu: 100, p95: 100 });
	// A write that bypasses `end()` is invisible until the next sample re-dates the cache — even at the buffer cap.
	t.all.push(300);
	assert.equal(t.stats(3000).mu, 100);
	t.start();
	t.delta(400, 3000);
	t.end(300, 4000);
	assert.deepEqual(t.stats(5000), { avg: 200, mu: 700 / 3, p95: 300 });
	t.reset();
	assert.deepEqual(t.stats(6000), { avg: 0, mu: 0, p95: 0 });
});

test("Tps.reset clears everything", () => {
	const t = new Tps(5);
	t.start();
	t.delta(400, 1000);
	t.end(100, 2000);
	t.reset();
	assert.deepEqual(
		[t.win.length, t.all.length, t.spark.length, t.peak, t.streaming, t.live(3000)],
		[0, 0, 0, 0, false, null],
	);
});

function toolFixture() {
	const t = newToolState();
	const add = (name: string, failed: boolean, n = 1) => {
		const key = `${failed ? "✗" : "✓"}${name}`;
		for (let i = 0; i < n; i++) {
			const g = t.done.get(key);
			if (g) g.n++;
			else t.done.set(key, { name, failed, n: 1 });
		}
	};
	add("bash", false, 2);
	add("web-search-prime_web_search_prime", false, 1);
	add("bash", true, 1);
	return t;
}
const plainSeg = (s: Seg | undefined) => plain(s?.text ?? "");

test("toolSeg: empty → undefined", () => {
	assert.equal(toolSeg(newToolState(), 4, ICONS.nerd, T, 0), undefined);
});

test("toolSeg: groups by (name, status) in first-seen order; running tools go last with elapsed", () => {
	const t = toolFixture();
	t.running.set("id1", { name: "read", startMs: 50_000 });
	assert.equal(
		plainSeg(toolSeg(t, 4, ICONS.nerd, T, 53_000)),
		"󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1 · ◐ read 3.0s",
	);
});

test("toolSeg: finished groups beyond the free slots fold into +N (their call count); running tools are never folded", () => {
	const t = toolFixture();
	t.running.set("id1", { name: "read", startMs: 0 });
	const s = toolSeg(t, 2, ICONS.nerd, T, 0)!;
	assert.equal(plainSeg(s), "󱁤  ✓ bash ×2 · ◐ read 0.0s · +2");
	assert.equal(s.pri, 100);
	assert.equal(plainSeg(s.fallback!()), "󱁤 5");
	assert.equal(s.fallback!()!.pri, 50);
	assert.equal(s.fallback!()!.fallback, undefined);
	// With no free slot at all, every finished group folds and the running one still shows.
	assert.equal(plainSeg(toolSeg(t, 1, ICONS.nerd, T, 0)), "󱁤  ◐ read 0.0s · +4");
});

test("toolSeg: a long run keeps the running tool visible past maxGroups distinct finished tools", () => {
	const t = newToolState();
	for (const name of ["bash", "read", "edit", "write", "grep", "find"])
		t.done.set(`✓${name}`, { name, failed: false, n: 1 });
	t.running.set("id9", { name: "bash", startMs: 3000 });
	assert.equal(
		plainSeg(toolSeg(t, 4, ICONS.nerd, T, 4000)),
		"󱁤  ✓ bash ×1 · ✓ read ×1 · ✓ edit ×1 · ◐ bash 1.0s · +3",
	);
});

test("toolSeg: ascii icons", () => {
	const s = toolSeg(toolFixture(), 4, ICONS.ascii, T, 0)!;
	assert.equal(plainSeg(s), "✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1");
	assert.equal(plainSeg(s.fallback!()), "tools 4");
});

test("toolSeg: marks, names and counts are colored", () => {
	const text = toolSeg(toolFixture(), 4, ICONS.nerd, T, 0)!.text;
	assert.ok(text.includes(`${paint("success", "✓")} ${paint("text", "bash")}${paint("dim", " ×2")}`));
	assert.ok(text.includes(paint("error", "✗")));
});

test("sessionStats: empty → zeros and nulls", () => {
	assert.deepEqual(sessionStats([], undefined, 1000), { startMs: null, toolCalls: 0, tokens: 0, cacheHit: null });
});

test("sessionStats: sums usage across entry kinds, counts toolResults, keeps the last assistant's cache hit", () => {
	const now = Date.parse("2026-12-01T12:00:00Z");
	const entries = [
		{
			type: "message",
			message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0 } },
		},
		{ type: "message", message: { role: "toolResult", usage: { input: 0, output: 5 } } },
		{ type: "usage", usage: { input: 50 } },
		{ type: "compaction", usage: { input: 10, cacheRead: 10 } },
		{ type: "branch_summary", usage: { input: 7 } },
		{ type: "message", message: { role: "toolResult" } },
		{ type: "message", message: { role: "user" } },
		{ type: "message", message: { role: "assistant", usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 } } },
	];
	assert.deepEqual(sessionStats(entries, "2026-12-01T10:00:00Z", now), {
		startMs: Date.parse("2026-12-01T10:00:00Z"),
		toolCalls: 2,
		tokens: 513,
		cacheHit: 0,
	});
	assert.equal(sessionStats(entries.slice(0, 1), undefined, now).cacheHit, 75);
});

test("sessionStats: garbage usage is ignored (zero prompt → null cache hit); invalid or far-future timestamps → null", () => {
	const garbage = [{ type: "message", message: { role: "assistant", usage: { input: "x", output: -1 } } }];
	assert.equal(sessionStats(garbage, undefined, 0).tokens, 0);
	assert.equal(sessionStats(garbage, undefined, 0).cacheHit, null);
	assert.equal(sessionStats([], "nope", 1000).startMs, null);
	assert.equal(sessionStats([], new Date(5000).toISOString(), 1000).startMs, 5000);
	assert.equal(sessionStats([], new Date(100_000).toISOString(), 1000).startMs, null);
});

test("topThinkingLevel: mirrors pi's getSupportedThinkingLevels", () => {
	const base: ReasoningCapable = { reasoning: true };
	assert.equal(topThinkingLevel(undefined), undefined);
	assert.equal(topThinkingLevel({ reasoning: false, thinkingLevelMap: { max: "max" } }), undefined);
	// xhigh and max need an explicit mapping; a null opts a level out without hiding the ones above it.
	assert.equal(topThinkingLevel(base), "high");
	assert.equal(topThinkingLevel({ ...base, thinkingLevelMap: { xhigh: "x", max: "m" } }), "max");
	assert.equal(topThinkingLevel({ ...base, thinkingLevelMap: { high: null } }), "medium");
	assert.equal(topThinkingLevel({ ...base, thinkingLevelMap: { high: null, max: "m" } }), "max");
	assert.equal(
		topThinkingLevel({ ...base, thinkingLevelMap: { minimal: null, low: null, medium: null, high: null } }),
		"off",
	);
});

test("rainbow: each character takes the nearest of seven stops, so a short label shows distinct hues", () => {
	// ( m a x ) sample stops 0, 2, 3, 5, 6 of #c084fc #f472b6 #fb923c #facc15 #4ade80 #22d3ee #60a5fa.
	const hues = (ap: "dark" | "light", mode: "truecolor" | "256color" = "truecolor"): string[] =>
		[
			...rainbow("(max)", mockTheme(ap, mode), plainBrush(mockTheme(ap, mode))).matchAll(
				/\x1b\[38;(?:2;(\d+;\d+;\d+)|5;(\d+))m/g,
			),
		].map((m) => m[1] ?? `5;${m[2]}`);
	assert.deepEqual(hues("dark"), ["192;132;252", "251;146;60", "250;204;21", "34;211;238", "96;165;250"]);
	assert.deepEqual(hues("light"), ["124;58;237", "234;88;12", "202;138;4", "8;145;178", "37;99;235"]);
	// Seven characters take all seven stops in order, and each closes its own colour.
	const seven = rainbow("1234567", T, plainBrush(T));
	assert.deepEqual(
		[...seven.matchAll(/\x1b\[38;2;(\d+;\d+;\d+)m/g)].map((m) => m[1]),
		["192;132;252", "244;114;182", "251;146;60", "250;204;21", "74;222;128", "34;211;238", "96;165;250"],
	);
	assert.equal(seven.split("\x1b[39m").length - 1, 7);
	assert.equal(rainbow("", T, plainBrush(T)), "");
	assert.equal(
		plain(rainbow("(max)", mockTheme("dark", "256color"), plainBrush(mockTheme("dark", "256color")))),
		"(max)",
	);
	assert.equal(hues("dark", "256color").length, 5);
});

const row1In = {
	model: "GLM-5.4",
	thinking: "high" as ThinkingLevel,
	top: false,
	pct: 13.8,
	cwd: "/home/me/.pi",
	home: "/home/me",
	branch: "main",
};
const w1 = (...s: Seg[]) => s.reduce((a, x) => a + x.w, 0) + (s.length - 1); // sep " "
const w3 = (...s: Seg[]) => s.reduce((a, x) => a + x.w, 0) + 3 * (s.length - 1); // sep " · "
const PLAIN: Config = { ...DEFAULTS, style: "plain" };
type Identity = Parameters<typeof row1>[0];
const row1Row = (d: Identity = row1In, cfg: Config = PLAIN, theme: Theme = T): Row => row1(d, cfg, theme);
const row1Segs = (d: Identity = row1In, cfg: Config = PLAIN, theme: Theme = T): readonly Seg[] =>
	row1Row(d, cfg, theme).segs;
const row1Text = (d: Identity = row1In, cfg: Config = PLAIN, theme: Theme = T): string => {
	const r = row1Row(d, cfg, theme);
	return plain(fit(r.segs, 999, r.sep, r.tail));
};

test("row1: full render, unknown context, home dir, detached HEAD, no thinking, ascii", () => {
	const r = row1Segs();
	assert.equal(row1Text(), `${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi ${GIT} main`);
	assert.equal(
		row1Text({ ...row1In, pct: null }),
		`${MODEL}  GLM-5.4(high) ${CTX} ────────── ? ${DIR} .pi ${GIT} main`,
	);
	assert.equal(
		row1Text({ ...row1In, pct: 91.2, cwd: "/home/me", branch: "detached" }),
		`${MODEL}  GLM-5.4(high) ${CTX} █████████░ 91.2% ${DIR} ~ ⚠ detached`,
	);
	assert.equal(
		row1Text({ ...row1In, thinking: undefined, branch: null }),
		`${MODEL}  GLM-5.4 ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi`,
	);
	assert.equal(row1Text(row1In, { ...PLAIN, icons: "ascii" }), "GLM-5.4(high) ctx #--------- 13.8% .pi git: main");
	// The branch carries its icon and nothing else: no leading-space hack.
	assert.equal(plain(r[3]!.text), `${GIT} main`);
	assert.equal(r[3]!.w, 6);
	assert.equal(row1Row().tail, undefined);
});

test("row1: context colors follow thresholds; a non-top thinking level uses the theme's own colorizer", () => {
	const warn = fit(row1Segs({ ...row1In, pct: 60 }), 999, " ");
	assert.ok(warn.includes(`${paint("warning", "██████░░░░ ")}${paint("warning", "60.0%")}`));
	assert.ok(row1Segs({ ...row1In, pct: 85 })[1]!.text.includes(paint("error", "█████████░ ")));
	assert.ok(row1Segs()[0]!.text.includes(paint("thinkingHigh", "(high)")));
	// Even the level named `max` stays in theme colors when it is not this model's top level.
	assert.ok(row1Segs({ ...row1In, thinking: "max" })[0]!.text.includes(paint("thinkingMax", "(max)")));
});

test("row1: the top thinking level is a bold rainbow", () => {
	const text = row1Segs({ ...row1In, thinking: "max", top: true })[0]!.text;
	assert.ok(text.includes(`\x1b[1m${rainbow("(max)", T, plainBrush(T))}\x1b[22m`));
	assert.equal(plain(text), `${MODEL}  GLM-5.4(max)`);
});

test("row1: each segment names the theme colour it is drawn in — the block's tint, except the identity block's fixed slate", () => {
	const tints = (pct: number | null, branch = "main" as string | null) =>
		row1Segs({ ...row1In, pct, branch }).map((s) => s.tint);
	assert.deepEqual(tints(13.8), ["text", "accent", "mdLink", "bashMode"]);
	assert.deepEqual(tints(60), ["text", "warning", "mdLink", "bashMode"]);
	assert.deepEqual(tints(95), ["text", "error", "mdLink", "bashMode"]);
	assert.deepEqual(tints(null, "detached"), ["text", "dim", "mdLink", "warning"]);
});

test("row1: degrades branch → directory → 5-cell bar → percent only → model", () => {
	const r = row1Segs();
	const [model, ctx, dir, branch] = [...r] as [Seg, Seg, Seg, Seg];
	const mid = ctx.fallback!()!;
	const min = mid.fallback!()!;
	const at = (width: number) => plain(fit(r, width, " "));
	assert.equal(
		at(w1(model, ctx, dir, branch)),
		`${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi ${GIT} main`,
	);
	assert.equal(at(w1(model, ctx, dir, branch) - 1), `${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi`);
	assert.equal(at(w1(model, ctx, dir) - 1), `${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8%`);
	assert.equal(at(w1(model, mid)), `${MODEL}  GLM-5.4(high) ${CTX} █░░░░ 14%`);
	assert.equal(at(w1(model, min)), `${MODEL}  GLM-5.4(high) ${CTX} 14%`);
	assert.equal(at(w1(model)), `${MODEL}  GLM-5.4(high)`);
	assert.ok(at(w1(model) - 1).endsWith("…"));
});

test("row1: thresholds are inclusive at warn and danger; the icon shares the bar's color (dim when unknown)", () => {
	const ctxText = (pct: number | null) => row1Segs({ ...row1In, pct })[1]!.text;
	assert.ok(ctxText(50).startsWith(paint("warning", `${CTX} `)));
	assert.ok(ctxText(49.9).startsWith(paint("accent", `${CTX} `)));
	assert.ok(ctxText(80).startsWith(paint("error", `${CTX} `)));
	assert.ok(ctxText(79.9).startsWith(paint("warning", `${CTX} `)));
	assert.ok(ctxText(null).startsWith(paint("dim", `${CTX} `)));
});

test("row1: the working-tree status follows the branch as `(+8 -8·?1)`; zero and unknown counts are left out, a clean tree shows nothing", () => {
	const DIRTY: GitStatus = { added: 8, deleted: 8, untracked: 1 };
	const head = `${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi `;
	const withStatus = (status: GitStatus | null | undefined) => row1Text({ ...row1In, status });
	assert.equal(withStatus(DIRTY), `${head}${GIT} main (+8 -8·?1)`);
	assert.equal(withStatus({ added: 8, deleted: 0, untracked: 0 }), `${head}${GIT} main (+8)`);
	assert.equal(withStatus({ added: 0, deleted: 3, untracked: 0 }), `${head}${GIT} main (-3)`);
	assert.equal(withStatus({ added: 0, deleted: 0, untracked: 2 }), `${head}${GIT} main (?2)`);
	assert.equal(withStatus({ added: 8, deleted: 0, untracked: 2 }), `${head}${GIT} main (+8·?2)`);
	// An unborn HEAD has no line counts (git cannot diff against it): only the untracked count remains.
	assert.equal(withStatus({ added: null, deleted: null, untracked: 1 }), `${head}${GIT} main (?1)`);
	assert.equal(withStatus({ added: 0, deleted: 0, untracked: 0 }), row1Text());
	assert.equal(withStatus(null), row1Text());
	assert.equal(withStatus(undefined), row1Text());
	assert.equal(
		row1Text({ ...row1In, cwd: "/home/me", branch: "detached", status: DIRTY }),
		`${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} ~ ⚠ detached (+8 -8·?1)`,
	);
	assert.equal(
		row1Text({ ...row1In, status: DIRTY }, { ...PLAIN, icons: "ascii" }),
		"GLM-5.4(high) ctx #--------- 13.8% .pi git: main (+8 -8·?1)",
	);
	// One segment: the branch and its status share a block, so the branch block still degrades as a whole.
	assert.deepEqual(
		row1Segs({ ...row1In, status: DIRTY }).map((s) => s.tint),
		["text", "accent", "mdLink", "bashMode"],
	);
});

test("row1: additions are success-green, deletions error-red, untracked warning-yellow, the punctuation dim", () => {
	const text = row1Segs({ ...row1In, status: { added: 8, deleted: 8, untracked: 1 } })[3]!.text;
	assert.ok(
		text.endsWith(
			`${paint("dim", " (")}${paint("success", "+8")}${paint("dim", " ")}${paint("error", "-8")}${paint("dim", "·")}${paint("warning", "?1")}${paint("dim", ")")}`,
		),
	);
	assert.equal(gitStatusText({ added: 0, deleted: 0, untracked: 0 }, plainBrush(T)), "");
});

test("row1: the status is the first thing to go when the row narrows — the branch name survives one step longer", () => {
	const r = row1Segs({ ...row1In, status: { added: 8, deleted: 8, untracked: 1 } });
	const [model, ctx, dir, branch] = [...r] as [Seg, Seg, Seg, Seg];
	const short = branch.fallback!()!;
	assert.equal(plain(short.text), `${GIT} main`);
	const at = (width: number) => plain(fit(r, width, " "));
	const head = `${MODEL}  GLM-5.4(high) ${CTX} █░░░░░░░░░ 13.8% ${DIR} .pi `;
	assert.equal(at(w1(model, ctx, dir, branch)), `${head}${GIT} main (+8 -8·?1)`);
	assert.equal(at(w1(model, ctx, dir, branch) - 1), `${head}${GIT} main`);
	assert.equal(at(w1(model, ctx, dir, short)), `${head}${GIT} main`);
	assert.equal(at(w1(model, ctx, dir, short) - 1), head.trimEnd());
	// Without a status there is nothing to fall back to.
	assert.equal(row1Segs()[3]!.fallback, undefined);
});

test("tonal: a block keeps its tint's hue with 30 % of its chroma (capped), at the surface's lightness plus the lift", () => {
	const surface = rgbColor(52, 56, 58); // dark theme's toolPendingBg
	const amber = rgbColor(205, 154, 34);
	const c = tonal(amber, surface, 0.035);
	const l = colorToOklch(c);
	const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
	assert.equal(c.kind, "oklch");
	assert.ok(near(l.l, colorToOklch(surface).l + 0.035));
	assert.ok(near(l.h, colorToOklch(amber).h));
	assert.ok(near(l.c, colorToOklch(amber).c * 0.3));
	// A garish tint is capped, and a near-neutral one stays near-neutral.
	assert.equal(colorToOklch(tonal(rgbColor(255, 0, 0), surface, 0)).c, 0.05);
	assert.ok(colorToOklch(tonal(rgbColor(222, 224, 225), surface, 0)).c < 0.01);
});

/** One rendered cell with the SGR colours in force on it (`null` = the terminal's own). */
interface Cell {
	ch: string;
	fg: string | null;
	bg: string | null;
}

/** Splits a styled line into cells, the way a terminal lays them out. */
function cellsOf(line: string): Cell[] {
	const out: Cell[] = [];
	let fg: string | null = null;
	let bg: string | null = null;
	const re = /\x1b\[([0-9;]*)m/g;
	let last = 0;
	let m: RegExpExecArray | null;
	const flush = (text: string): void => {
		for (const ch of text) out.push({ ch, fg, bg });
	};
	while ((m = re.exec(line))) {
		flush(line.slice(last, m.index));
		last = re.lastIndex;
		const p = m[1] === "" ? [0] : m[1].split(";").map(Number);
		for (let i = 0; i < p.length; i++) {
			const k = p[i]!;
			if (k === 0) {
				fg = null;
				bg = null;
			} else if (k === 39) fg = null;
			else if (k === 49) bg = null;
			else if (k === 38 || k === 48) {
				const key = p[i + 1] === 5 ? `5;${p[i + 2]}` : `2;${p[i + 2]};${p[i + 3]};${p[i + 4]}`;
				i += p[i + 1] === 5 ? 2 : 4;
				if (k === 38) fg = key;
				else bg = key;
			}
		}
	}
	flush(line.slice(last));
	return out;
}

/** A block row must be solid: every cell before the closing separator sits on a background. Returns the cells. */
function coveredCells(line: string, note: string): Cell[] {
	const cells = cellsOf(line);
	const cap = cells.at(-1)!;
	assert.equal(cap.ch, ARROW, `${note}: the row closes with a separator`);
	assert.equal(cap.bg, null, `${note}: the closing separator returns to the terminal`);
	assert.ok(
		cells.slice(0, -1).every((c) => c.bg !== null),
		`${note}: every cell — text, icon, padding, separator — carries a background`,
	);
	return cells;
}

/** Splits the cells of a block row into its blocks; each must be one flat colour. */
function blocksOf(cells: readonly Cell[]): { text: string; bg: string }[] {
	const out: { text: string; bg: string }[] = [];
	let cur: Cell[] = [];
	for (const c of cells) {
		if (c.ch !== ARROW) {
			cur.push(c);
			continue;
		}
		if (cur.length) {
			const text = cur.map((x) => x.ch).join("");
			assert.ok(
				cur.every((x) => x.bg === cur[0]!.bg),
				`the block "${text}" is one flat colour`,
			);
			out.push({ text, bg: cur[0]!.bg! });
		}
		cur = [];
	}
	return out;
}

test("row1 blocks: text, icon and padding alike sit on the block's background; separators take their neighbours' colours", () => {
	const r = row1Row(row1In, DEFAULTS, T);
	assert.equal(typeof r.sep, "function");
	const line = fit(r.segs, 200, r.sep, r.tail);
	const cells = coveredCells(line, "dark");
	const blocks = blocksOf(cells);
	assert.deepEqual(
		blocks.map((b) => b.text),
		[` ${MODEL}  GLM-5.4(high) `, ` ${CTX} █░░░░░░░░░ 13.8% `, ` ${DIR} .pi `, ` ${GIT} main `],
	);
	// Each block has its own colour, and the identity block is the one fixed colour — the slate #283447 — on which the icon and the name keep their theme colours.
	assert.equal(new Set(blocks.map((b) => b.bg)).size, 4);
	assert.equal(blocks[0]!.bg, "2;40;52;71");
	assert.deepEqual(
		cells.slice(0, 2).map((c) => [c.ch, c.fg]),
		[
			[" ", null],
			[MODEL, "5;8"],
		],
	);
	// A separator is drawn in the colour of the block it leaves, on the one it enters; the last returns to the terminal.
	const seps = cells.filter((c) => c.ch === ARROW);
	assert.deepEqual(
		seps.map((c) => [c.fg, c.bg]),
		[
			[blocks[0]!.bg, blocks[1]!.bg],
			[blocks[1]!.bg, blocks[2]!.bg],
			[blocks[2]!.bg, blocks[3]!.bg],
			[blocks[3]!.bg, null],
		],
	);
	// A cell of padding on each side of every block, plus the closing separator.
	assert.equal(visibleWidth(line), w1(...row1Segs()) + 2 * 4 + 1);
	assert.ok(!line.includes("\x1b[0m"), "no piece issues a full reset");
	// The level colour, the rainbow and the unknown-context form are pieces like any other.
	for (const d of [
		{ ...row1In, thinking: "max" as ThinkingLevel, top: true },
		{ ...row1In, pct: null },
		{ ...row1In, branch: "detached" },
	]) {
		const v = row1Row(d, DEFAULTS, T);
		assert.equal(blocksOf(coveredCells(fit(v.segs, 200, v.sep, v.tail), "variant")).length, 4);
	}
});

test("row1 blocks: the identity block's slate follows the appearance and the colour mode; the tints still follow the theme", () => {
	const modelBg = (ap: "dark" | "light", mode: "truecolor" | "256color"): string =>
		blocksOf(coveredCells(renderRows([row1(row1In, DEFAULTS, mockTheme(ap, mode))], 200)[0]!, `${ap}/${mode}`))[0]!
			.bg;
	const key = (r: number, g: number, b: number, mode: "truecolor" | "256color"): string =>
		backgroundAnsi(rgbColor(r, g, b), mode).slice("\x1b[48;".length, -1);
	assert.equal(modelBg("dark", "truecolor"), key(0x28, 0x34, 0x47, "truecolor"));
	assert.equal(modelBg("light", "truecolor"), key(0xd0, 0xd8, 0xe5, "truecolor"));
	assert.equal(modelBg("dark", "256color"), key(0x28, 0x34, 0x47, "256color"));
	// The slate is the same whatever the theme paints its surface; a tinted block is not.
	const other = { ...T, colors: { ...T.colors, toolPendingBg: rgbColor(70, 30, 90) } } as Theme;
	const bgs = (theme: Theme): string[] =>
		blocksOf(coveredCells(renderRows([row1(row1In, DEFAULTS, theme)], 200)[0]!, "")).map((b) => b.bg);
	assert.deepEqual(bgs(other).slice(0, 1), bgs(T).slice(0, 1));
	assert.notDeepEqual(bgs(other).slice(1), bgs(T).slice(1));
});

test("renderRows: a row's `lead` is a fixed prefix — counted against the width, kept when segments drop, never a row on its own", () => {
	const row: Row = { segs: [seg("ab", 10), seg("cd", 5)], sep: " · ", lead: " " };
	const out = renderRows([row], 8);
	assert.equal(plain(out[0]!), " ab · cd");
	assert.ok(out[0]!.endsWith("\x1b[0m"));
	// One column short: the lower-priority segment goes, not the lead.
	assert.equal(plain(renderRows([row], 7)[0]!), " ab");
	// A lead without segments is an empty row, dropped like any other.
	assert.deepEqual(renderRows([{ segs: [], sep: " · ", lead: " " }], 80), []);
	assert.deepEqual(renderRows([row], 0), []);
});

test("row1 blocks: a shortened segment keeps its block, and the row still sheds segments in order", () => {
	const r = row1Row(row1In, DEFAULTS, T);
	const at = (width: number) => fit(r.segs, width, r.sep, r.tail);
	// Full row: 57 columns. The branch (60) goes first, then the directory (70), then the context bar shortens.
	assert.equal(visibleWidth(at(57)), 57);
	assert.equal(
		plain(at(57)),
		` ${MODEL}  GLM-5.4(high) ${ARROW} ${CTX} █░░░░░░░░░ 13.8% ${ARROW} ${DIR} .pi ${ARROW} ${GIT} main ${ARROW}`,
	);
	assert.equal(
		plain(at(56)),
		` ${MODEL}  GLM-5.4(high) ${ARROW} ${CTX} █░░░░░░░░░ 13.8% ${ARROW} ${DIR} .pi ${ARROW}`,
	);
	assert.equal(plain(at(47)), ` ${MODEL}  GLM-5.4(high) ${ARROW} ${CTX} █░░░░░░░░░ 13.8% ${ARROW}`);
	assert.equal(plain(at(33)), ` ${MODEL}  GLM-5.4(high) ${ARROW} ${CTX} █░░░░ 14% ${ARROW}`);
	assert.equal(plain(at(32)), ` ${MODEL}  GLM-5.4(high) ${ARROW} ${CTX} 14% ${ARROW}`);
	// Whatever is left of the row is still solid blocks.
	for (const [width, count] of [
		[57, 4],
		[56, 3],
		[47, 2],
		[33, 2],
		[32, 2],
	] as const) {
		assert.equal(blocksOf(coveredCells(at(width), `${width} columns`)).length, count);
	}
	// Only the sticky model block is left: truncated, and never wider than asked.
	const tiny = at(9);
	assert.ok(visibleWidth(tiny) <= 9 && plain(tiny).endsWith("…"));
});

test("row1 blocks: the status sits on the branch block like the rest of it, counts in their own colours, punctuation dim", () => {
	const r = row1Row({ ...row1In, status: { added: 8, deleted: 8, untracked: 1 } }, DEFAULTS, T);
	const cells = coveredCells(fit(r.segs, 200, r.sep, r.tail), "status");
	const blocks = blocksOf(cells);
	assert.equal(blocks.at(-1)!.text, ` ${GIT} main (+8 -8·?1) `);
	// Within the branch block only: the model's own `GLM-5.4` has a hyphen too.
	assert.deepEqual(
		cells.filter((c) => "+-?".includes(c.ch) && c.bg === blocks.at(-1)!.bg).map((c) => [c.ch, c.fg, c.bg]),
		[
			["+", "5;2", blocks.at(-1)!.bg],
			["-", "5;1", blocks.at(-1)!.bg],
			["?", "5;3", blocks.at(-1)!.bg],
		],
	);
	// A detached HEAD's warning block carries its status the same way.
	const d = row1Row({ ...row1In, branch: "detached", status: { added: 1, deleted: 0, untracked: 0 } }, DEFAULTS, T);
	assert.equal(blocksOf(coveredCells(fit(d.segs, 200, d.sep, d.tail), "detached")).at(-1)!.text, " ⚠ detached (+1) ");
});

test("row1 blocks: themes without the surface colour and `ascii` icons render plain text", () => {
	const bare = { ...T, colors: {} } as Theme;
	const r = row1(row1In, DEFAULTS, bare);
	assert.equal(r.tail, undefined);
	assert.equal(fit(r.segs, 200, r.sep, r.tail), fit(row1Segs(), 200, " "));
	const ascii = row1(row1In, { ...DEFAULTS, icons: "ascii" }, T);
	assert.equal(ascii.tail, undefined);
	assert.ok(!fit(ascii.segs, 200, ascii.sep, ascii.tail).includes("\x1b[48;"));
});

test("row2: wraps toolSeg; empty when no tools", () => {
	assert.deepEqual(row2(newToolState(), DEFAULTS, T, 0), []);
	assert.equal(
		plain(fit(row2(toolFixture(), DEFAULTS, T, 0), 999, " · ")),
		"󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1",
	);
});

const run3: RunState = { status: "done", startMs: 0, endMs: 204_000, turns: 13 };
const sess3: SessStats = {
	startMs: 1_000_000 - 2 * 3_600_000 - 32 * 60_000,
	toolCalls: 84,
	tokens: 3_900_000,
	cacheHit: 98,
};
const tps3: TpsView = { streaming: false, live: null, spark: [40, 42, 45], avg: 96, mu: 94, p95: 115, peak: 96 };

test("row3: full render and the spec's drop order", () => {
	const r = row3({ run: run3, cacheHit: 98, sess: sess3, tps: tps3 }, DEFAULTS, T, 1_000_000, 0);
	const [head, cache, turns, up, toolCount, tok, tps] = r as [Seg, Seg, Seg, Seg, Seg, Seg, Seg];
	const tpsMid = tps.fallback!()!;
	const at = (width: number) => plain(fit(r, width, " · "));
	const HEAD = `${RUN}  ✓ 3m 24s`;
	const SPARK = "·········▁▄█";
	assert.equal(
		at(w3(head, cache, turns, up, toolCount, tok, tps)),
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m · ${TOOLS} 84 · ${TOK} 3.9M · ${SPARK} 96 tps · μ 94 · p95 115`,
	);
	assert.equal(
		at(w3(head, cache, turns, up, toolCount, tps)),
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m · ${TOOLS} 84 · ${SPARK} 96 tps · μ 94 · p95 115`,
	);
	assert.equal(
		at(w3(head, cache, turns, up, tps)),
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m · ${SPARK} 96 tps · μ 94 · p95 115`,
	);
	assert.equal(at(w3(head, cache, turns, tps)), `${HEAD} · cache 98% · turns 13 · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, tps)), `${HEAD} · cache 98% · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, tpsMid)), `${HEAD} · cache 98% · 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, tpsMid)), `${HEAD} · 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, tpsMid) - 1), `${HEAD} · 96 tps`);
	assert.equal(at(w3(head)), HEAD);
	assert.ok(at(w3(head) - 1).endsWith("…"));
});

test("row3: idle shows only the row icon; live tps shows spinner + gauge; tps null → no tps segment; ascii", () => {
	assert.deepEqual(
		row3({ run: newRun(), cacheHit: null, sess: null, tps: null }, DEFAULTS, T, 0, 0).map((s) => plain(s.text)),
		[RUN],
	);
	const live = row3(
		{
			run: { ...newRun(), status: "running", startMs: 0 },
			cacheHit: null,
			sess: null,
			tps: { streaming: true, live: 20, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 },
		},
		DEFAULTS,
		T,
		0,
		3,
	);
	assert.equal(plain(live[1]!.text), "⠸ ▕█████▌·····▏ 20 tps");
	assert.equal(plain(live[1]!.fallback!()!.text), "⠸ 20 tps");
	const noSamples = row3(
		{
			run: newRun(),
			cacheHit: null,
			sess: null,
			tps: { streaming: false, live: null, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 },
		},
		DEFAULTS,
		T,
		0,
		0,
	);
	assert.equal(noSamples.length, 1);
	const ascii = row3(
		{ run: { ...run3, turns: 1 }, cacheHit: 98, sess: { ...sess3, startMs: 0 }, tps: null },
		{ ...DEFAULTS, icons: "ascii" },
		T,
		0,
		0,
	);
	assert.equal(plain(fit(ascii, 999, " · ")), "✓ 3m 24s · cache 98% · turns 1 · up 0.0s · tools 84 · tok 3.9M");
});

test("row3: TTFT shows the spinner over an empty gauge with `--`; a drained 60 s window drops the avg number; cancelled → ✗", () => {
	const ttft = row3(
		{
			run: { ...newRun(), status: "running" },
			cacheHit: null,
			sess: null,
			tps: { streaming: true, live: null, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 },
		},
		DEFAULTS,
		T,
		0,
		3,
	);
	assert.equal(plain(ttft[1]!.text), "⠸ ▕···········▏ -- tps");
	assert.equal(plain(ttft[1]!.fallback!()!.text), "⠸ -- tps");
	const drained = row3(
		{
			run: newRun(),
			cacheHit: null,
			sess: null,
			tps: { streaming: false, live: null, spark: [40, 42], avg: 0, mu: 94, p95: 115, peak: 96 },
		},
		DEFAULTS,
		T,
		0,
		0,
	);
	assert.equal(plain(drained[1]!.text), "··········▁█ μ 94 · p95 115");
	assert.equal(plain(drained[1]!.fallback!()!.text), "μ 94 · p95 115");
	assert.equal(drained[1]!.fallback!()!.fallback, undefined);
	assert.deepEqual(
		row3(
			{ run: { ...newRun(), status: "cancelled", endMs: 1500 }, cacheHit: null, sess: null, tps: null },
			DEFAULTS,
			T,
			0,
			0,
		).map((s) => plain(s.text)),
		[`${RUN}  ✗ 1.5s`],
	);
});

test("row3: cache hit colors follow the good/ok thresholds, applied to the rounded value shown", () => {
	const seg = (cacheHit: number) =>
		row3({ run: newRun(), cacheHit, sess: null, tps: null }, DEFAULTS, T, 0, 0)[1]!.text;
	assert.ok(seg(80).includes(paint("success", "80%")));
	assert.ok(seg(79.9).includes(paint("success", "80%")));
	assert.ok(seg(79.4).includes(paint("warning", "79%")));
	assert.ok(seg(50).includes(paint("warning", "50%")));
	assert.ok(seg(49.4).includes(paint("error", "49%")));
});

test("PrismCard: fixed-width framed card with config summary, ten tier rows, stats line; any key closes", () => {
	let closed = false;
	const card = new PrismCard(DEFAULTS, T, "avg 96 · μ 94 · p95 115", () => {
		closed = true;
	});
	// Compile-time contract: pi's `ctx.ui.custom` factory must return a `Component` (render + invalidate).
	const asComponent: Component = card;
	assert.equal(asComponent, card);
	const lines = card.render(80);
	assert.equal(lines.length, 23);
	assert.equal(card.width, 46);
	assert.ok(lines.every((l) => visibleWidth(l) === card.width));
	const text = lines.map(plain);
	assert.ok(text[1]!.includes("prism"));
	assert.ok(lines[10]!.includes("\x1b[38;2;255;107;87m██\x1b[39m"), "tier swatch carries its real tier color");
	assert.ok(text[3]!.includes("enabled on") && text[3]!.includes("icons nerd · blocks"));
	assert.ok(text[4]!.includes("warn 50 · danger 80 · bar 10"));
	assert.ok(text[7]!.includes("sparkline 12 · gauge 11"));
	assert.ok(text[9]!.includes("Speed tiers"));
	assert.ok(text[10]!.includes("Slow") && text[10]!.includes("0–39"));
	assert.ok(text[19]!.includes("Ultra") && text[19]!.includes("≥ 2000") && text[19]!.includes("✦"));
	assert.ok(text[20]!.includes("avg 96 · μ 94 · p95 115"));
	assert.ok(text[21]!.includes("any key"));
	card.handleInput("x");
	assert.ok(closed);
	assert.equal(card.focused, false);
});

test("PrismCard: a value longer than the frame is truncated with an ellipsis instead of breaking the border", () => {
	const card = new PrismCard(
		{ ...DEFAULTS, context: { ...DEFAULTS.context, barWidth: 20 } },
		T,
		"x".repeat(80),
		() => {},
	);
	const lines = card.render(80);
	assert.ok(lines.every((l) => visibleWidth(l) === card.width));
	assert.ok(plain(lines[20]!).includes("…"));
});

/** pi's real `Theme`, by path: the package's `exports` map does not expose its internals. */
async function realTheme(name: "dark" | "light", mode: "truecolor" | "256color" = "truecolor"): Promise<Theme> {
	const dir = new URL("./node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/", import.meta.url);
	const { loadThemeFromPath } = (await import(new URL("theme.js", dir).href)) as {
		loadThemeFromPath(path: string, mode?: "truecolor" | "256color"): Theme;
	};
	return loadThemeFromPath(decodeURI(new URL(`${name}.json`, dir).pathname), mode);
}

test("integration: under pi's real themes every cell of row 1's blocks carries its background, and the row fits and closes cleanly", async () => {
	for (const [name, mode] of [
		["dark", "truecolor"],
		["light", "truecolor"],
		["dark", "256color"],
	] as const) {
		const theme = await realTheme(name, mode);
		const note = `${name}/${mode}`;
		const key = (hex: number): string =>
			backgroundAnsi(rgbColor((hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff), mode).slice("\x1b[48;".length, -1);
		for (const d of [{ ...row1In, thinking: "max" as ThinkingLevel, top: true }, row1In, { ...row1In, pct: null }]) {
			const line = renderRows([row1(d, DEFAULTS, theme)], 160)[0]!;
			const ctx = d.pct === null ? "────────── ?" : "█░░░░░░░░░ 13.8%";
			const blocks = blocksOf(coveredCells(line, note));
			assert.deepEqual(
				blocks.map((b) => b.text),
				[` ${MODEL}  GLM-5.4(${d.thinking}) `, ` ${CTX} ${ctx} `, ` ${DIR} .pi `, ` ${GIT} main `],
				note,
			);
			assert.equal(
				blocks[0]!.bg,
				key(name === "dark" ? 0x283447 : 0xd0d8e5),
				`${note}: the identity block is the fixed slate`,
			);
			assert.equal(
				visibleWidth(line),
				w1(...row1Segs(d, PLAIN, theme)) + 2 * 4 + 1,
				`${note}: text + padding + separators`,
			);
			assert.ok(line.endsWith(`${ARROW}\x1b[39m\x1b[0m`), `${note}: closed by a separator, then everything reset`);
			assert.equal(line.indexOf("\x1b[0m"), line.length - 4, `${note}: no full reset inside the row`);
		}
		// Narrow terminals shed blocks in drop order; only when the sticky model block alone is too wide does the row truncate.
		const top = { ...row1In, thinking: "max" as ThinkingLevel, top: true };
		const at = (width: number) => renderRows([row1(top, DEFAULTS, theme)], width)[0]!;
		assert.equal(plain(at(30)), ` ${MODEL}  GLM-5.4(max) ${ARROW} ${CTX} 14% ${ARROW}`, note);
		assert.equal(blocksOf(coveredCells(at(30), `${note} at 30 columns`)).length, 2);
		const tiny = at(12);
		assert.ok(visibleWidth(tiny) <= 12 && plain(tiny).includes("…"), note);
	}
});

// ── Extension entry: the event → state → render contract ─────────────────────

/** Drives the entry the way pi does: registered handlers fire by name against a fake context, timers are manual, git is scripted. */
function harness(settings: () => unknown = () => ({}), options: { branch?: string | null } = {}) {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const intervals = new Map<unknown, { fn: () => void; ms: number }>();
	const renders = { n: 0 };
	const toasts: [string, string][] = [];
	const session = { id: "s1", leaf: null as string | null, entries: [] as EntryLike[] };
	type Footer = { render(width: number): string[]; dispose(): void };
	let footer: Footer | undefined;
	const tui = {
		requestRender: () => {
			renders.n++;
		},
	} as unknown as TUI;
	let branch: string | null = options.branch ?? null;
	const branchCbs = new Set<() => void>();
	const gitCalls: [string[], string][] = [];
	let gitReply: GitRunner = async () => null;
	const git: GitRunner = (args, cwd) => {
		gitCalls.push([args, cwd]);
		return gitReply(args, cwd);
	};
	const timers: Timers = {
		setInterval: (fn, ms) => {
			const handle = { fn, ms };
			intervals.set(handle, handle);
			return handle;
		},
		clearInterval: (handle) => {
			intervals.delete(handle);
		},
	};
	const ctx = {
		mode: "tui",
		cwd: "/home/me/.pi",
		model: undefined as (ReasoningCapable & { id?: string; name?: string }) | undefined,
		thinkingLevel: undefined as ThinkingLevel | undefined,
		getContextUsage: (): { tokens: number; contextWindow: number; percent: number | null } => ({
			tokens: 0,
			contextWindow: 0,
			percent: 10,
		}),
		sessionManager: {
			getSessionId: () => session.id,
			getLeafId: () => session.leaf,
			getEntries: () => session.entries,
			getHeader: () => undefined,
		},
		ui: {
			setFooter: (
				f:
					| ((
							tui: TUI,
							theme: Theme,
							data: { getGitBranch(): string | null; onBranchChange(cb: () => void): () => void },
					  ) => Footer)
					| undefined,
			) => {
				footer?.dispose();
				footer = f?.(tui, T, {
					getGitBranch: () => branch,
					onBranchChange: (cb: () => void) => {
						branchCbs.add(cb);
						return () => branchCbs.delete(cb);
					},
				});
			},
			notify: (message: string, level: string) => {
				toasts.push([message, level]);
			},
			custom: async () => {},
		},
	};
	prism(
		{
			on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
				handlers.set(name, handler);
				return () => {};
			},
			registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
				commands.set(name, options);
			},
			getSettings: () => settings(),
		} as unknown as ExtensionAPI,
		timers,
		git,
	);
	const fire = (name: string, event: unknown = {}): void => {
		handlers.get(name)!(event, ctx);
	};
	return {
		ctx,
		session,
		intervals,
		renders,
		toasts,
		fire,
		prism: () => commands.get("prism")!.handler,
		footer: () => footer,
		rows: () => footer!.render(300),
		tick: (ms: number) => {
			for (const i of intervals.values()) if (i.ms === ms) i.fn();
		},
		setBranch: (b: string | null) => {
			branch = b;
		},
		branchChange: () => {
			for (const cb of branchCbs) cb();
		},
		branchCbs,
		gitCalls,
		/** Scripts what the next git runs return, by args. */
		reply: (r: GitRunner) => {
			gitReply = r;
		},
		/** Lets every pending read land (the chain is microtasks only). */
		settle: () => new Promise<void>((r) => setImmediate(r)),
	};
}

const rowWith = (rows: string[], re: RegExp): string => {
	const hit = rows.map(plain).find((r) => re.test(r));
	assert.ok(hit, `no row matches ${re}`);
	return hit;
};
const LEAD = " "; // under blocks (the default style) rows 2 and 3 start one cell in, under row 1's first block

test("wiring: under blocks every row starts one cell in — row 1 on its block's padding, rows 2 and 3 on a bare space under it; plain rows start at the edge", () => {
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	const rows = h.rows();
	assert.equal(rows.length, 3);
	// The three icons share a column: row 1's first cell carries the block's background, the others are bare.
	assert.deepEqual(
		rows.map((r) =>
			cellsOf(r)
				.slice(0, 2)
				.map((c) => [c.ch, c.bg]),
		),
		[
			[
				[" ", "2;40;52;71"],
				[MODEL, "2;40;52;71"],
			],
			[
				[" ", null],
				[TOOLS, null],
			],
			[
				[" ", null],
				[RUN, null],
			],
		],
	);
	const p = harness(() => ({ piPrism: { style: "plain" } }));
	p.fire("session_start");
	p.fire("agent_start");
	p.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	assert.deepEqual(
		p.rows().map((r) => [...plain(r)][0]),
		[MODEL, TOOLS, RUN],
	);
});

test("wiring: session_start loads settings, reports their warnings once and installs the footer (tui and enabled only)", () => {
	const h = harness(() => ({ piPrism: { context: { warn: 999 }, style: "plain" } }));
	h.ctx.mode = "json";
	h.fire("session_start");
	assert.equal(h.footer(), undefined);
	assert.equal(h.toasts.length, 1);
	assert.ok(h.toasts[0]![0]!.includes("piPrism.context.warn") && h.toasts[0]![1] === "warning");
	h.ctx.mode = "tui";
	h.fire("session_start");
	assert.ok(h.footer());
	// Idle with an empty session: the identity row and row 3's lone icon, plain because the settings say so.
	assert.equal(h.rows().length, 2);
	assert.ok(!h.rows()[0]!.includes("\x1b[48;"));
	// `ascii` icons bring no powerline glyphs, so blocks stay off whatever `style` says.
	const ascii = harness(() => ({ piPrism: { icons: "ascii" } }));
	ascii.fire("session_start");
	assert.ok(!ascii.rows()[0]!.includes("\x1b[48;") && !plain(ascii.rows()[0]!).includes(ARROW));
	const off = harness(() => ({ piPrism: { enabled: false } }));
	off.fire("session_start");
	assert.equal(off.footer(), undefined);
});

test("wiring: row 1 follows ctx — model name, top-level rainbow, no level for a model without reasoning — and blocks by default", () => {
	const h = harness();
	h.fire("session_start");
	h.ctx.model = { id: "zai/glm-5.4", name: "GLM\u200B-5.4", reasoning: true, thinkingLevelMap: { max: "max" } };
	h.ctx.thinkingLevel = "max";
	let row = h.rows()[0]!;
	assert.ok(row.includes("\x1b[48;"), "blocks are the default style");
	// The first rainbow colour, painted on the block rather than on the terminal.
	assert.ok(row.includes("\x1b[38;2;192;132;252m\x1b[48;2;"), "the top level is the rainbow");
	assert.ok(plain(row).includes(`${MODEL}  GLM-5.4(max)`));
	assert.equal(blocksOf(coveredCells(row, "entry")).length, 3);
	// Below the top level: the theme's colour, no rainbow.
	h.ctx.thinkingLevel = "high";
	row = h.rows()[0]!;
	assert.ok(!row.includes("\x1b[38;2;192;132;252m"));
	assert.ok(plain(row).includes(`${MODEL}  GLM-5.4(high)`));
	blocksOf(coveredCells(row, "entry: theme-coloured level"));
	// A model without reasoning reports `off`; the suffix is noise there and is dropped.
	h.ctx.model = { id: "no/reasoning", name: "Plain", reasoning: false };
	h.ctx.thinkingLevel = "off";
	assert.ok(plain(h.rows()[0]!).includes(`${MODEL}  Plain ${ARROW}`));
});

test("wiring: a throwing host read degrades to one line instead of failing the render", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness();
	h.fire("session_start");
	h.ctx.getContextUsage = () => {
		throw new Error("boom\n\u202E");
	};
	// The message is flattened to one clean line, narrows with the terminal, and closes like any other row.
	assert.deepEqual(h.rows().map(plain), ["prism: render failed (boom)"]);
	const narrow = h.footer()!.render(12);
	assert.deepEqual(narrow.map(plain), ["prism: rend…"]);
	assert.ok(narrow[0]!.endsWith("\x1b[0m"));
	assert.deepEqual(h.footer()!.render(0), []);
});

test("wiring: a run drives rows, timers and status end to end", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	// The footer's own 5 s poll sits under the run's timers.
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	t.mock.timers.tick(3000);
	h.fire("turn_start");
	h.fire("turn_start");
	h.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	assert.equal(rowWith(h.rows(), /bash/), `${LEAD}${TOOLS}  ◐ bash 0.0s`);
	assert.equal(rowWith(h.rows(), /turns/), `${LEAD}${RUN}  ◐ 3.0s · turns 2`);
	// Streaming: a 200 ms spinner timer joins the 1 s one and asks for repaints.
	h.fire("message_start", { message: { role: "assistant" } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000, 200],
	);
	t.mock.timers.tick(1000);
	h.fire("message_update", {
		message: { role: "assistant" },
		assistantMessageEvent: { type: "text_delta", delta: "x".repeat(400) },
	});
	t.mock.timers.tick(1000);
	const before = h.renders.n;
	h.tick(200);
	assert.equal(h.renders.n, before + 1);
	assert.match(rowWith(h.rows(), /tps/), / ◐ 5\.0s · turns 2 · . ▕███████████▏ 100 tps$/);
	// Message end records the sample (400 chars ≈ 100 tokens in 2 s) and stops the spinner timer.
	t.mock.timers.tick(1000);
	h.fire("message_end", { message: { role: "assistant", usage: { output: 100 } } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	const spark = "···········▄"; // one sample: padded to the sparkline width
	assert.equal(rowWith(h.rows(), /μ/), `${LEAD}${RUN}  ◐ 6.0s · turns 2 · ${spark} 50 tps · μ 50 · p95 50`);
	t.mock.timers.tick(2000);
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "bash", result: "", isError: false });
	assert.equal(rowWith(h.rows(), /bash/), `${LEAD}${TOOLS}  ✓ bash ×1`);
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
	assert.equal(h.intervals.size, 1, "the run's timers are gone; the footer's poll stays");
	assert.equal(
		rowWith(h.rows(), new RegExp(`^${LEAD}${RUN}`)),
		`${LEAD}${RUN}  ✓ 8.0s · turns 2 · ${spark} 50 tps · μ 50 · p95 50`,
	);
	// The next run starts clean (tools and turns reset; session-wide tps statistics stay); an aborted one ends as ✗.
	h.fire("agent_start");
	assert.equal(
		h.rows().some((r) => plain(r).includes("bash")),
		false,
	);
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
	assert.equal(
		rowWith(h.rows(), new RegExp(`^${LEAD}${RUN}`)),
		`${LEAD}${RUN}  ✗ 0.0s · ${spark} 50 tps · μ 50 · p95 50`,
	);
});

test("wiring: timers resume after a mid-run /prism off then on", async () => {
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("message_start", { message: { role: "assistant" } });
	await h.prism()("off", h.ctx);
	assert.equal(h.intervals.size, 0);
	assert.equal(h.footer(), undefined);
	await h.prism()("on", h.ctx);
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000, 200],
	);
	assert.ok(h.footer());
});

test("wiring: /prism reload re-reads settings; unknown arguments print usage; non-tui modes refuse", async () => {
	let settings: unknown = { piPrism: { style: "plain" } };
	const h = harness(() => settings);
	h.fire("session_start");
	assert.ok(!h.rows()[0]!.includes("\x1b[48;"));
	settings = { piPrism: { style: "blocks", tps: { sparkline: 8 } } };
	await h.prism()("reload", h.ctx);
	assert.ok(h.rows()[0]!.includes("\x1b[48;"));
	assert.deepEqual(h.toasts.at(-1), ["prism reloaded", "info"]);
	settings = { piPrism: { enabled: false, tps: { gauge: 1 } } };
	await h.prism()("reload", h.ctx);
	assert.equal(h.footer(), undefined);
	assert.ok(h.toasts.at(-1)![0]!.includes("piPrism.tps.gauge"));
	await h.prism()("on", h.ctx);
	assert.ok(h.footer());
	await h.prism()("bogus", h.ctx);
	assert.deepEqual(h.toasts.at(-1), ["Usage: /prism [on|off|reload]", "info"]);
	h.ctx.mode = "rpc";
	await h.prism()("", h.ctx);
	assert.deepEqual(h.toasts.at(-1), ["piPrism requires terminal mode", "info"]);
});

test("wiring: tps disabled → no spinner timer and no tps segment, while the rest of the run still shows", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness(() => ({ piPrism: { tps: { enabled: false } } }));
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("message_start", { message: { role: "assistant" } });
	t.mock.timers.tick(5000);
	h.fire("message_update", {
		message: { role: "assistant" },
		assistantMessageEvent: { type: "text_delta", delta: "x".repeat(400) },
	});
	h.fire("message_end", { message: { role: "assistant", usage: { output: 100 } } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	assert.deepEqual(h.rows().map(plain), [
		` ${MODEL}  no-model ${ARROW} ${CTX} █░░░░░░░░░ 10.0% ${ARROW} ${DIR} .pi ${ARROW}`,
		`${LEAD}${RUN}  ◐ 5.0s`,
	]);
});

test("wiring: the working-tree status is read in the background once the footer is up, and again after tools, run ends, branch changes and the poll", async () => {
	const h = harness(undefined, { branch: "main" });
	h.reply(async (args) => (args[0] === "diff" ? "3\t1\ta.txt\n" : "b.txt\nsub/\n"));
	h.fire("session_start");
	const reads = () => h.gitCalls.filter(([a]) => a[0] === "ls-files").length;
	assert.deepEqual(
		h.gitCalls.map(([args, cwd]) => [args.join(" "), cwd]),
		[
			["diff --numstat HEAD", "/home/me/.pi"],
			["ls-files --others --exclude-standard --directory -- :/", "/home/me/.pi"],
		],
	);
	// The read never blocks a render: until it lands the row shows the bare branch, then repaints once.
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main ${ARROW}`));
	const before = h.renders.n;
	await h.settle();
	assert.equal(h.renders.n, before + 1);
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main (+3 -1·?2) ${ARROW}`));
	// A finished tool, a finished run and the poll each read again.
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "edit", result: "", isError: false });
	await h.settle();
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
	await h.settle();
	h.tick(GIT_POLL_MS);
	await h.settle();
	assert.equal(reads(), 4);
	// A branch switch (pi's own HEAD watcher) reads again and the row follows; a clean tree shows nothing.
	h.reply(async () => "");
	h.setBranch("feature");
	h.branchChange();
	await h.settle();
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} feature ${ARROW}`));
	// Outside a repository nothing is read, and the old status does not linger.
	h.setBranch(null);
	h.branchChange();
	h.tick(GIT_POLL_MS);
	await h.settle();
	assert.equal(reads(), 5);
	assert.ok(plain(h.rows()[0]!).endsWith(`${DIR} .pi ${ARROW}`));
	// Off: the poll stops and pi's branch watcher is let go.
	await h.prism()("off", h.ctx);
	assert.equal(h.branchCbs.size, 0);
	assert.equal(h.intervals.size, 0);
});

test("wiring: reads asked for while one is in flight coalesce into one follow-up; one that lands after the footer is gone is dropped", async () => {
	const h = harness(undefined, { branch: "main" });
	let pending = new Promise<string | null>(() => {});
	let release!: (out: string | null) => void;
	const hold = () => {
		pending = new Promise<string | null>((r) => {
			release = r;
		});
	};
	hold();
	h.reply(() => pending);
	h.fire("session_start");
	const reads = () => h.gitCalls.filter(([a]) => a[0] === "ls-files").length;
	assert.equal(reads(), 1);
	// Both calls of a read share the scripted promise: the diff sees +2 -0, ls-files sees one entry.
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "edit", result: "", isError: false });
	h.tick(GIT_POLL_MS);
	release("2\t0\ta.txt\n");
	await h.settle();
	assert.equal(reads(), 2, "two requests during one read → one follow-up");
	await h.settle();
	assert.equal(reads(), 2);
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main (+2·?1) ${ARROW}`));
	// A read in flight when the footer is disposed lands nowhere: no repaint, no throw, no follow-up.
	hold();
	h.tick(GIT_POLL_MS);
	assert.equal(reads(), 3);
	await h.prism()("off", h.ctx);
	const before = h.renders.n;
	release("");
	await h.settle();
	assert.equal(h.renders.n, before);
	assert.equal(reads(), 3);
});

test("parseNumstat: sums the two line columns over `git diff --numstat` output, skips binary `-` entries and junk, empty → zeros", () => {
	assert.deepEqual(parseNumstat("12\t3\ta.txt\n-\t-\tbin.dat\n0\t7\tb/c.txt\n"), { added: 12, deleted: 10 });
	assert.deepEqual(parseNumstat(""), { added: 0, deleted: 0 });
	assert.deepEqual(parseNumstat("1\t2\nnot\tnumbers\tx\n"), { added: 0, deleted: 0 });
});

test("countUntracked: one per `git ls-files --others --directory` line — a directory is one entry; empty → 0", () => {
	assert.equal(countUntracked("b.txt\nsub/\n"), 2);
	assert.equal(countUntracked(""), 0);
	assert.equal(countUntracked("\n"), 0);
});

test("readGitStatus: lines from `git diff --numstat HEAD` — the empty tree stands in on an unborn HEAD — and untracked entries from `ls-files` over the whole repository", async () => {
	const calls: [string[], string][] = [];
	const outputs = new Map<string, string | null>();
	const run: GitRunner = async (args, cwd) => {
		calls.push([args, cwd]);
		return outputs.get(args.join(" ")) ?? null;
	};
	const LS = "ls-files --others --exclude-standard --directory -- :/";
	outputs.set("diff --numstat HEAD", "12\t3\ta.txt\n-\t-\tbin.dat\n0\t7\tb/c.txt\n");
	outputs.set(LS, "b.txt\nsub/\n");
	assert.deepEqual(await readGitStatus(run, "/repo/sub"), { added: 12, deleted: 10, untracked: 2 });
	assert.deepEqual(calls, [
		[["diff", "--numstat", "HEAD"], "/repo/sub"],
		[["ls-files", "--others", "--exclude-standard", "--directory", "--", ":/"], "/repo/sub"],
	]);
	// Unborn HEAD: HEAD cannot be diffed, so the empty tree stands in; still one `ls-files` read.
	calls.length = 0;
	outputs.set("diff --numstat HEAD", null);
	outputs.set("diff --numstat 4b825dc642cb6eb9a060e54bf8d69288fbee4904", "3\t0\tf.txt\n");
	assert.deepEqual(await readGitStatus(run, "/repo"), { added: 3, deleted: 0, untracked: 2 });
	assert.deepEqual(
		calls.map(([a]) => a.join(" ")),
		["diff --numstat HEAD", LS, "diff --numstat 4b825dc642cb6eb9a060e54bf8d69288fbee4904"],
	);
	// Nothing readable (not a repository): the line counts are unknown rather than zero; nothing untracked.
	outputs.clear();
	assert.deepEqual(await readGitStatus(run, "/tmp"), { added: null, deleted: null, untracked: 0 });
});
