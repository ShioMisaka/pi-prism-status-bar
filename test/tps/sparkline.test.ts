import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { gauge, sparkline } from "../../src/tps/sparkline.ts";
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
