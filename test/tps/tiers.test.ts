import assert from "node:assert/strict";
import { test } from "node:test";
import { rgbColor } from "@earendil-works/pi-tui";
import { fmtTps, gradient, paintTps, TIERS, tierAnsi, tierOf, tpsNum } from "../../src/tps/tiers.ts";
import { mockTheme, plain, rgb, T } from "../support/theme.ts";

const BG = rgbColor(1, 2, 3);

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
	assert.equal(gradient("abc", T), "\x1b[38;2;96;165;250ma\x1b[38;2;167;139;250mb\x1b[38;2;192;132;252mc\x1b[39m");
	assert.equal(gradient("", T), "");
});

test("paintTps: empty text is empty; tierOf maps non-finite input to the slowest tier", () => {
	assert.equal(paintTps("", 45, T), "");
	assert.equal(paintTps("", 2500, T), "");
	assert.equal(tierOf(Number.NaN).id, "slow");
	assert.equal(tierOf(Number.POSITIVE_INFINITY).id, "slow");
});

test("paintTps with a bg: the tier colour unchanged, the piece opens and closes its own background", () => {
	assert.equal(paintTps("hi", 45, T, BG), "\x1b[38;2;245;185;68m\x1b[48;2;1;2;3mhi\x1b[49m\x1b[39m");
	assert.equal(paintTps("", 45, T, BG), "");
	const q = paintTps("hi", 45, mockTheme("dark", "256color"), BG);
	assert.ok(q.startsWith("\x1b[38;5;") && q.includes("\x1b[48;5;") && q.endsWith("\x1b[49m\x1b[39m"));
});

test("gradient with a bg: still one piece per character, each on the background; light stops unchanged", () => {
	const piece = (r: number, g: number, b: number, ch: string): string =>
		`\x1b[38;2;${r};${g};${b}m\x1b[48;2;1;2;3m${ch}\x1b[49m\x1b[39m`;
	assert.equal(
		gradient("abc", T, BG),
		piece(96, 165, 250, "a") + piece(167, 139, 250, "b") + piece(192, 132, 252, "c"),
	);
	assert.equal(
		gradient("x", mockTheme("light"), BG),
		piece(103, 70, 210, "x"),
		"a single character takes the middle stop",
	);
	assert.equal(gradient("", T, BG), "");
	assert.equal(paintTps("x", 2500, mockTheme("light"), BG), piece(103, 70, 210, "x"), "ultra on a bg is the gradient");
});

test("tpsNum: width right-aligns the number before the ultra mark; width 0 is the old output", () => {
	assert.equal(tpsNum(54, T, undefined, 3), "\x1b[38;2;245;185;68m 54\x1b[39m");
	assert.equal(plain(tpsNum(9.5, T, undefined, 3)), "9.5");
	assert.equal(plain(tpsNum(7.26, T, undefined, 4)), " 7.3");
	assert.equal(plain(tpsNum(2500, T, undefined, 3)), "2500✦");
	assert.equal(tpsNum(100, T, undefined, 0), tpsNum(100, T));
});
