import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fmtTps, gauge, gradient, paintTps, sparkline, TIERS, tierAnsi, tierOf, tpsNum } from "../src/speed.ts";
import { mockTheme, plain, rgb, T } from "./support/theme.ts";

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
