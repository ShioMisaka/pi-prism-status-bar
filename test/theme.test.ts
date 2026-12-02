import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToOklch, rgbColor } from "@earendil-works/pi-tui";
import { safeFg, tokenColor, tonal } from "../src/theme.ts";
import { paint, T } from "./support/theme.ts";

test("safeFg: falls back to muted when the theme lacks a token", () => {
	assert.equal(safeFg(T, "accent", "x"), paint("accent", "x"));
	assert.equal(safeFg(T, "nope" as never, "x"), paint("muted", "x"));
});

test("tokenColor: a token's concrete colour, undefined when the theme lacks it", () => {
	assert.deepEqual(tokenColor(T, "toolPendingBg"), rgbColor(0x34, 0x38, 0x3a));
	assert.equal(tokenColor({ ...T, colors: {} } as Theme, "toolPendingBg"), undefined);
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
