import assert from "node:assert/strict";
import { test } from "node:test";
import { backgroundAnsi, rgbColor, visibleWidth } from "@earendil-works/pi-tui";
import { gauge, sparkline } from "../../src/tps/sparkline.ts";
import { cellsOf } from "../support/cells.ts";
import { plain, T } from "../support/theme.ts";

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

test("sparkline live: the last cell is the live bar on a frozen min–max of the completed bars, clamped to ▁/█", () => {
	assert.equal(plain(sparkline([40, 42, 45], 5, T, 60)), "·▁▄██", "above the max → █");
	assert.equal(plain(sparkline([40, 42, 45], 5, T, 20)), "·▁▄█▁", "below the min → ▁");
	assert.equal(plain(sparkline([40, 42, 45], 5, T, 43)), "·▁▄█▅");
	assert.equal(
		plain(sparkline([40, 42, 45], 5, T, 99)),
		"·▁▄██",
		"the completed bars do not move with the live value",
	);
	assert.equal(
		plain(sparkline([1, 2, 3, 4, 5, 6], 3, T, 99)),
		"▁██",
		"the window shows len − 1 completed bars plus the live one",
	);
	assert.equal(plain(sparkline([40, 42, 45], 3, T, 60)), "▁██");
	assert.equal(plain(sparkline([1, 2, 3], 1, T, 5)), "▄", "len 1: no completed bar, the degenerate mid bar");
});

test("sparkline live: null → a dim ▁ placeholder; no history → ▄; flat history → ▄; memo keys on live", () => {
	assert.ok(sparkline([40, 42, 45], 5, T, null).endsWith("\x1b[38;5;8m▁\x1b[39m"));
	assert.equal(plain(sparkline([40, 42, 45], 5, T, null)), "·▁▄█▁");
	assert.equal(plain(sparkline([], 4, T, 61)), "···▄");
	assert.equal(plain(sparkline([], 4, T, null)), "···▁");
	// Window full: len − 1 completed bars + the live one, no room for dots.
	assert.equal(plain(sparkline([50, 50], 3, T, 80)), "▄▄▄");
	assert.equal(
		plain(sparkline([0, 0], 2, T, 80)),
		"▁▁",
		"all-zero history: the degenerate rule gives the live bar ▁ too",
	);
	assert.equal(plain(sparkline([50], 4, T, 60)), "··▄▄", "fewer samples than cells: dim dots, then bars");
	assert.equal(plain(sparkline([1, 2], 3, T, 2)), "▁██");
	assert.equal(plain(sparkline([1, 2], 3, T, 1.5)), "▁█▅");
	assert.equal(plain(sparkline([1, 2, 3], 3, T, 2)), "▁█▁", "live at the frozen min → ▁");
	// Live or not, null or not: always exactly `len` cells (spec §7.2).
	for (const live of [undefined, null, 1, 2, 5, 99]) assert.equal(visibleWidth(sparkline([1, 2], 3, T, live)), 3);
});

test("sparkline with a bg: dots and bars alike sit on it, the heights unchanged", () => {
	const BG = rgbColor(1, 2, 3);
	const k = backgroundAnsi(BG, "truecolor").slice("\x1b[48;".length, -1);
	assert.equal(plain(sparkline([40, 42], 3, T, 45, BG)), "▁██");
	assert.deepEqual([...new Set(cellsOf(sparkline([40, 42], 3, T, 45, BG)).map((c) => c.bg))], [k]);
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
