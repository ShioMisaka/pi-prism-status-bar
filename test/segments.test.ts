import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fit, type Row, renderRows, type Seg, seg } from "../src/segments.ts";
import { plain } from "./support/theme.ts";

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
