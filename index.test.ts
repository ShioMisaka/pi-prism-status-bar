import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { RunState, Seg, SessStats, TpsView } from "./index.ts";
import { DEFAULTS, ICONS, TIERS, bar, fit, fmtDuration, fmtTps, fmtTokens, gauge, gradient, loadConfig, newRun, newToolState, paintTps, PrismCard, PRISM_VERSION, renderRows, row1, row2, row3, ROW_SEPS, safeFg, seg, sessionStats, sparkline, Tps, toolSeg, tokEst, tpsNum, tierAnsi, tierOf } from "./index.ts";

/** Structural stand-in for pi's Theme: colors by 256-index, throws on unknown tokens like the real one. */
function mockTheme(ap: "dark" | "light" = "dark", mode: "truecolor" | "256color" = "truecolor"): Theme {
	const idx: Record<string, number> = {
		text: 7, muted: 8, dim: 8, borderMuted: 8, accent: 13, success: 2, warning: 3, error: 1,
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
	assert.equal(fit([seg("日本", 1), seg("x", 1)], 4, ""), "日本");
	// Everything dropped → "" (how row 2 hides); sticky survives a lower-pri neighbour that does not fit.
	assert.equal(fit([seg("ab", 1)], 1, ""), "");
	assert.equal(fit([seg("m", 100, { sticky: true }), seg("x", 1)], 1, ""), "m");
});

test("tierOf: ten tiers with the spec's boundaries", () => {
	const ids = [-1, 39.9, 40, 69.9, 70, 149.9, 150, 199.9, 200, 299.9, 300, 499.9, 500, 799.9, 800, 999.9, 1000, 1999.9, 2000, 99_999].map((v) => tierOf(v).id);
	assert.deepEqual(ids, [
		"slow", "slow", "moderate", "moderate", "smooth", "smooth", "brisk", "brisk", "fast", "fast",
		"rapid", "rapid", "veryFast", "veryFast", "extreme", "extreme", "hyper", "hyper", "ultra", "ultra",
	]);
	assert.equal(TIERS.length, 10);
});

test("tierAnsi: truecolor dark/light variants and 256-color quantization", () => {
	const slow = TIERS[0]!;
	assert.equal(tierAnsi(slow, mockTheme("dark", "truecolor")), "\x1b[38;2;255;107;87m");
	assert.equal(tierAnsi(slow, mockTheme("light", "truecolor")), "\x1b[38;2;216;72;47m");
	const q = tierAnsi(slow, mockTheme("dark", "256color"));
	assert.ok(q.startsWith("\x1b[38;5;") && q.endsWith("m") && /^\d+$/.test(q.slice(7, -1)));
});

test("paintTps: ultra renders a per-character gradient only in truecolor", () => {
	const g = paintTps("abcd", 2500, mockTheme("dark", "truecolor"));
	assert.equal(g.split("\x1b[38;2;").length - 1, 4);
	assert.ok(g.endsWith("d\x1b[0m"));
	assert.equal(stripTerminalSequences(g), "abcd");
	const p = paintTps("abcd", 2500, mockTheme("dark", "256color"));
	assert.equal(p.split("\x1b[38;5;").length - 1, 1);
	assert.equal(p, `${tierAnsi(TIERS[9]!, mockTheme("dark", "256color"))}abcd\x1b[0m`);
});

test("paintTps: a single ultra character uses the fallback color; non-ultra is a flat color", () => {
	assert.equal(paintTps("x", 2500, mockTheme("dark", "truecolor")), "\x1b[38;2;167;139;250mx\x1b[0m");
	assert.equal(paintTps("x", 2500, mockTheme("light", "truecolor")), "\x1b[38;2;103;70;210mx\x1b[0m");
	assert.equal(paintTps("hi", 45, mockTheme("dark", "truecolor")), "\x1b[38;2;245;185;68mhi\x1b[0m");
});

test("fmtTps / tpsNum", () => {
	assert.equal(fmtTps(7.26), "7.3");
	assert.equal(fmtTps(47.2), "47");
	assert.equal(fmtTps(1234.5), "1235");
	assert.equal(stripTerminalSequences(tpsNum(2500, T)), "2500✦");
	assert.equal(stripTerminalSequences(tpsNum(100, T)), "100");
});

test("tierAnsi: every tier's dark and light hex resolves to its exact truecolor SGR", () => {
	const sgrOf = (hex: string) => {
		const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
		return `\x1b[38;2;${r};${g};${b}m`;
	};
	for (const tier of TIERS) {
		assert.equal(tierAnsi(tier, mockTheme("dark", "truecolor")), sgrOf(tier.dark), `${tier.id} dark`);
		assert.equal(tierAnsi(tier, mockTheme("light", "truecolor")), sgrOf(tier.light), `${tier.id} light`);
	}
});

test("gradient: endpoints are the exact stop colors and the middle is the blended stop", () => {
	// dark stops #60a5fa → #a78bfa → #c084fc
	assert.equal(gradient("abc", "dark"), "\x1b[38;2;96;165;250ma\x1b[38;2;167;139;250mb\x1b[38;2;192;132;252mc\x1b[0m");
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
	assert.equal(stripTerminalSequences(sparkline([40, 42, 45], 5, T)), "··▁▄█");
	assert.equal(visibleWidth(sparkline([40, 42, 45], 5, T)), 5);
	assert.equal(stripTerminalSequences(sparkline([1, 2, 3, 4, 5, 6], 3, T)), "▁▅█");
	assert.equal(stripTerminalSequences(sparkline([40, 42, 45], 3, T)), "▁▄█");
});

test("sparkline: flat series → mid bar, all-zero → bottom bar", () => {
	assert.equal(stripTerminalSequences(sparkline([50, 50], 4, T)), "··▄▄");
	assert.equal(stripTerminalSequences(sparkline([0, 0], 2, T)), "▁▁");
});

test("gauge: 1/8 sub-cell fill with a 40 tps floor and peak scaling", () => {
	const plainG = (tps: number, peak = 0, len = 4) => stripTerminalSequences(gauge(tps, len, peak, T));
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

test("Tps.reset clears everything", () => {
	const t = new Tps(5);
	t.start();
	t.delta(400, 1000);
	t.end(100, 2000);
	t.reset();
	assert.deepEqual([t.win.length, t.all.length, t.spark.length, t.peak, t.streaming, t.live(3000)], [0, 0, 0, 0, false, null]);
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
const plainSeg = (s: Seg | undefined) => stripTerminalSequences(s?.text ?? "");

test("toolSeg: empty → undefined", () => {
	assert.equal(toolSeg(newToolState(), 4, ICONS.nerd, T, 0), undefined);
});

test("toolSeg: groups by (name, status) in first-seen order; running tools go last with elapsed", () => {
	const t = toolFixture();
	t.running.set("id1", { name: "read", startMs: 50_000 });
	assert.equal(plainSeg(toolSeg(t, 4, ICONS.nerd, T, 53_000)), "󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1 · ◐ read 3.0s");
});

test("toolSeg: folds beyond maxGroups into +N (sum of folded calls); fallback shows the total", () => {
	const t = toolFixture();
	t.running.set("id1", { name: "read", startMs: 0 });
	const s = toolSeg(t, 2, ICONS.nerd, T, 0)!;
	assert.equal(plainSeg(s), "󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · +2");
	assert.equal(s.pri, 100);
	assert.equal(plainSeg(s.fallback!()), "󱁤 5");
	assert.equal(s.fallback!()!.pri, 50);
	assert.equal(s.fallback!()!.fallback, undefined);
});

test("toolSeg: ascii icons", () => {
	const s = toolSeg(toolFixture(), 4, ICONS.ascii, T, 0)!;
	assert.equal(plainSeg(s), "✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1");
	assert.equal(plainSeg(s.fallback!()), "tools 4");
});

test("toolSeg: marks, names and counts are colored", () => {
	const text = toolSeg(toolFixture(), 4, ICONS.nerd, T, 0)!.text;
	assert.ok(text.includes("\x1b[38;5;2m✓\x1b[0m \x1b[38;5;7mbash\x1b[0m\x1b[38;5;8m ×2\x1b[0m"));
	assert.ok(text.includes("\x1b[38;5;1m✗\x1b[0m"));
});

test("sessionStats: empty → zeros and nulls", () => {
	assert.deepEqual(sessionStats([], undefined, 1000), { startMs: null, toolCalls: 0, tokens: 0, cacheHit: null });
});

test("sessionStats: sums usage across entry kinds, counts toolResults, keeps the last assistant's cache hit", () => {
	const now = Date.parse("2026-12-01T12:00:00Z");
	const entries = [
		{ type: "message", message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0 } } },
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

const row1In = {
	model: "GLM-5.4",
	thinking: "high" as ReturnType<ExtensionAPI["getThinkingLevel"]>,
	pct: 13.8,
	cwd: "/home/me/.pi",
	home: "/home/me",
	branch: "main",
};
const plain = (s: string) => stripTerminalSequences(s);
const w1 = (...s: Seg[]) => s.reduce((a, x) => a + x.w, 0) + (s.length - 1); // sep " "
const w3 = (...s: Seg[]) => s.reduce((a, x) => a + x.w, 0) + 3 * (s.length - 1); // sep " · "

test("row1: full render, unknown context, home dir, detached HEAD, no thinking", () => {
	const r = row1(row1In, DEFAULTS, T);
	assert.equal(plain(fit(r, 999, " ")), "\uF221 GLM-5.4(high) 󰆼 █░░░░░░░░░ 13.8% 󰉋 .pi  main");
	assert.equal(plain(fit(row1({ ...row1In, pct: null }, DEFAULTS, T), 999, " ")), "\uF221 GLM-5.4(high) 󰆼 ────────── ? 󰉋 .pi  main");
	assert.equal(plain(fit(row1({ ...row1In, pct: 91.2, cwd: "/home/me", branch: "detached" }, DEFAULTS, T), 999, " ")), "\uF221 GLM-5.4(high) 󰆼 █████████░ 91.2% 󰉋 ~  ⚠ detached");
	assert.equal(plain(fit(row1({ ...row1In, thinking: undefined, branch: null }, DEFAULTS, T), 999, " ")), "\uF221 GLM-5.4 󰆼 █░░░░░░░░░ 13.8% 󰉋 .pi");
	assert.equal(plain(fit(row1(row1In, { ...DEFAULTS, icons: "ascii" }, T), 999, " ")), "GLM-5.4(high) ctx #--------- 13.8% .pi  main");
});

test("row1: context colors follow thresholds; thinking level uses the theme's own colorizer", () => {
	const warn = fit(row1({ ...row1In, pct: 60 }, DEFAULTS, T), 999, " ");
	assert.ok(warn.includes("\x1b[38;5;3m██████░░░░\x1b[0m \x1b[38;5;3m60.0%\x1b[0m"));
	assert.ok(row1({ ...row1In, pct: 85 }, DEFAULTS, T)[1]!.text.includes("\x1b[38;5;1m█████████░\x1b[0m"));
	assert.ok(row1(row1In, DEFAULTS, T)[0]!.text.includes("\x1b[38;5;13m(high)\x1b[0m"));
});

test("row1: degrades branch → directory → 5-cell bar → percent only → model", () => {
	const r = row1(row1In, DEFAULTS, T);
	const [model, ctx, dir, branch] = r as [Seg, Seg, Seg, Seg];
	const mid = ctx.fallback!()!;
	const min = mid.fallback!()!;
	const at = (width: number) => plain(fit(r, width, " "));
	assert.equal(at(w1(model, ctx, dir, branch)), "\uF221 GLM-5.4(high) 󰆼 █░░░░░░░░░ 13.8% 󰉋 .pi  main");
	assert.equal(at(w1(model, ctx, dir, branch) - 1), "\uF221 GLM-5.4(high) 󰆼 █░░░░░░░░░ 13.8% 󰉋 .pi");
	assert.equal(at(w1(model, ctx, dir) - 1), "\uF221 GLM-5.4(high) 󰆼 █░░░░░░░░░ 13.8%");
	assert.equal(at(w1(model, mid)), "\uF221 GLM-5.4(high) 󰆼 █░░░░ 14%");
	assert.equal(at(w1(model, min)), "\uF221 GLM-5.4(high) 󰆼 14%");
	assert.equal(at(w1(model)), "\uF221 GLM-5.4(high)");
	assert.ok(at(w1(model) - 1).endsWith("…"));
});

test("row2: wraps toolSeg; empty when no tools", () => {
	assert.deepEqual(row2(newToolState(), DEFAULTS, T, 0), []);
	assert.equal(plain(fit(row2(toolFixture(), DEFAULTS, T, 0), 999, " · ")), "󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1");
});

const run3: RunState = { status: "done", startMs: 0, endMs: 204_000, turns: 13 };
const sess3: SessStats = { startMs: 1_000_000 - 2 * 3_600_000 - 32 * 60_000, toolCalls: 84, tokens: 3_900_000, cacheHit: 98 };
const tps3: TpsView = { streaming: false, live: null, spark: [40, 42, 45], avg: 96, mu: 94, p95: 115, peak: 96 };

test("row3: full render and the spec's drop order", () => {
	const r = row3({ run: run3, cacheHit: 98, sess: sess3, tps: tps3 }, DEFAULTS, T, 1_000_000, 0);
	const [head, cache, turns, up, toolCount, tok, tps] = r as [Seg, Seg, Seg, Seg, Seg, Seg, Seg];
	const tpsMid = tps.fallback!()!;
	const at = (width: number) => plain(fit(r, width, " · "));
	const HEAD = "󰐰  ✓ 3m 24s";
	const SPARK = "·········▁▄█";
	assert.equal(at(w3(head, cache, turns, up, toolCount, tok, tps)), `${HEAD} · cache 98% · turns 13 · 󰥔 2h 32m · 󱁤 84 · 󰊄 3.9M · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, turns, up, toolCount, tps)), `${HEAD} · cache 98% · turns 13 · 󰥔 2h 32m · 󱁤 84 · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, turns, up, tps)), `${HEAD} · cache 98% · turns 13 · 󰥔 2h 32m · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, turns, tps)), `${HEAD} · cache 98% · turns 13 · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, tps)), `${HEAD} · cache 98% · ${SPARK} 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, cache, tpsMid)), `${HEAD} · cache 98% · 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, tpsMid)), `${HEAD} · 96 tps · μ 94 · p95 115`);
	assert.equal(at(w3(head, tpsMid) - 1), `${HEAD} · 96 tps`);
	assert.equal(at(w3(head)), HEAD);
	assert.ok(at(w3(head) - 1).endsWith("…"));
});

test("row3: idle shows only the row icon; live tps shows spinner + gauge; tps null → no tps segment; ascii", () => {
	assert.deepEqual(row3({ run: newRun(), cacheHit: null, sess: null, tps: null }, DEFAULTS, T, 0, 0).map((s) => plain(s.text)), ["󰐰"]);
	const live = row3({ run: { ...newRun(), status: "running", startMs: 0 }, cacheHit: null, sess: null, tps: { streaming: true, live: 20, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 } }, DEFAULTS, T, 0, 3);
	assert.equal(plain(live[1]!.text), "⠸ ▕█████▌·····▏ 20 tps");
	assert.equal(plain(live[1]!.fallback!()!.text), "⠸ 20 tps");
	const noSamples = row3({ run: newRun(), cacheHit: null, sess: null, tps: { streaming: false, live: null, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 } }, DEFAULTS, T, 0, 0);
	assert.equal(noSamples.length, 1);
	const ascii = row3({ run: { ...run3, turns: 1 }, cacheHit: 98, sess: { ...sess3, startMs: 0 }, tps: null }, { ...DEFAULTS, icons: "ascii" }, T, 0, 0);
	assert.equal(plain(fit(ascii, 999, " · ")), "✓ 3m 24s · cache 98% · turns 1 · up 0.0s · tools 84 · tok 3.9M");
});

test("row3: TTFT shows the spinner over an empty gauge with `--`; a drained 60 s window drops the avg number; cancelled → ✗", () => {
	const ttft = row3({ run: { ...newRun(), status: "running" }, cacheHit: null, sess: null, tps: { streaming: true, live: null, spark: [], avg: 0, mu: 0, p95: 0, peak: 0 } }, DEFAULTS, T, 0, 3);
	assert.equal(plain(ttft[1]!.text), "⠸ ▕···········▏ -- tps");
	assert.equal(plain(ttft[1]!.fallback!()!.text), "⠸ -- tps");
	const drained = row3({ run: newRun(), cacheHit: null, sess: null, tps: { streaming: false, live: null, spark: [40, 42], avg: 0, mu: 94, p95: 115, peak: 96 } }, DEFAULTS, T, 0, 0);
	assert.equal(plain(drained[1]!.text), "··········▁█ μ 94 · p95 115");
	assert.equal(plain(drained[1]!.fallback!()!.text), "μ 94 · p95 115");
	assert.equal(drained[1]!.fallback!()!.fallback, undefined);
	assert.deepEqual(row3({ run: { ...newRun(), status: "cancelled", endMs: 1500 }, cacheHit: null, sess: null, tps: null }, DEFAULTS, T, 0, 0).map((s) => plain(s.text)), ["󰐰  ✗ 1.5s"]);
});

test("row1: thresholds are inclusive at warn and danger; the icon shares the bar's color (dim when unknown)", () => {
	assert.ok(row1({ ...row1In, pct: 50 }, DEFAULTS, T)[1]!.text.includes("\x1b[38;5;3m"));
	assert.ok(row1({ ...row1In, pct: 49.9 }, DEFAULTS, T)[1]!.text.includes("\x1b[38;5;13m"));
	assert.ok(row1({ ...row1In, pct: 80 }, DEFAULTS, T)[1]!.text.startsWith("\x1b[38;5;1m󰆼\x1b[0m "));
	assert.ok(row1({ ...row1In, pct: 79.9 }, DEFAULTS, T)[1]!.text.includes("\x1b[38;5;3m"));
	assert.ok(row1({ ...row1In, pct: null }, DEFAULTS, T)[1]!.text.startsWith("\x1b[38;5;8m󰆼\x1b[0m "));
});

test("row3: cache hit colors follow the good/ok thresholds, applied to the rounded value shown", () => {
	const seg = (cacheHit: number) => row3({ run: newRun(), cacheHit, sess: null, tps: null }, DEFAULTS, T, 0, 0)[1]!.text;
	assert.ok(seg(80).includes("\x1b[38;5;2m80%\x1b[0m"));
	assert.ok(seg(79.9).includes("\x1b[38;5;2m80%\x1b[0m"));
	assert.ok(seg(79.4).includes("\x1b[38;5;3m79%\x1b[0m"));
	assert.ok(seg(50).includes("\x1b[38;5;3m50%\x1b[0m"));
	assert.ok(seg(49.4).includes("\x1b[38;5;1m49%\x1b[0m"));
});

test("renderRows: drops empty lines", () => {
	assert.deepEqual(renderRows([[seg("a", 1)], [], [seg("b", 1)]], 10), ["a", "b"]);
	assert.deepEqual(renderRows([[], [], []], 10, ROW_SEPS), []);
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
	assert.ok(lines[10]!.includes("\x1b[38;2;255;107;87m██\x1b[0m"), "tier swatch carries its real tier color");
	assert.ok(text[3]!.includes("enabled on") && text[3]!.includes("icons nerd"));
	assert.ok(text[4]!.includes("warn 50 · danger 80 · bar 10"));
	assert.ok(text[7]!.includes("sparkline 12 · gauge 11"));
	assert.ok(text[9]!.includes("Speed tiers"));
	assert.ok(text[10]!.includes("Slow") && text[10]!.includes("0–39"));
	assert.ok(text[19]!.includes("Ultra") && text[19]!.includes("≥ 2000") && text[19]!.includes("✦"));
	assert.ok(text[20]!.includes("avg 96 · μ 94 · p95 115"));
	assert.ok(text[21]!.includes("Esc"));
	card.handleInput("x");
	assert.ok(closed);
	assert.equal(card.focused, false);
});
