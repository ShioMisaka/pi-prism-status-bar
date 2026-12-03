import assert from "node:assert/strict";
import { test } from "node:test";
import { rgbColor, visibleWidth } from "@earendil-works/pi-tui";
import { type Config, DEFAULTS } from "../../src/config.ts";
import { row3, row3Sep } from "../../src/rows/row3.ts";
import { newRun, type RunState } from "../../src/rows/state.ts";
import { fit, type Seg } from "../../src/segments.ts";
import type { SessStats } from "../../src/session.ts";
import type { TpsView } from "../../src/tps/index.ts";
import { PLAIN } from "../support/fixtures.ts";
import { ARROW, ARROW_L, paint, plain, RUN, T, TOK, TOOLS, UP } from "../support/theme.ts";

const run3: RunState = { status: "done", startMs: 0, endMs: 204_000, turns: 13 };
const sess3: SessStats = {
	startMs: 1_000_000 - 2 * 3_600_000 - 32 * 60_000,
	toolCalls: 84,
	tokens: 3_900_000,
	cacheHit: 98,
};
const tps3: TpsView = { streaming: false, live: null, spark: [40, 42, 45], mu: 94, p95: 115 };

const TPS = `${ARROW_L} ⣿ ·········▁▄█  45 tps · μ  94 · p95 115 ${ARROW}`;
const TPS_C = `${ARROW_L} ⣿ ·········▁▄█  45 tps ${ARROW}`;
const TPS_M = `${ARROW_L} ⣿  45 tps ${ARROW}`;
const HEAD = `${RUN}  ✓ 3m 24s`;

test("row3: full render and the drop order — the tps block shortens before anything else goes, keeps its block at every step", () => {
	const r = row3({ run: run3, cacheHit: 98, sess: sess3, tps: tps3 }, DEFAULTS, T, 1_000_000, 0);
	const tps = r.at(-1)!;
	assert.ok(tps.bg, "the segment names its block");
	assert.equal(plain(tps.fallback!()!.text), TPS_C);
	assert.equal(plain(tps.fallback!()!.fallback!()!.text), TPS_M);
	assert.ok(tps.fallback!()!.bg && tps.fallback!()!.fallback!()!.bg);
	assert.equal(tps.fallback!()!.fallback!()!.fallback, undefined);
	const expected = [
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m · ${TOOLS} 84 · ${TOK} 3.9M ${TPS}`,
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m · ${TOOLS} 84 ${TPS}`,
		`${HEAD} · cache 98% · turns 13 · ${UP} 2h 32m ${TPS}`,
		`${HEAD} · cache 98% · turns 13 ${TPS}`,
		`${HEAD} · cache 98% ${TPS}`,
		`${HEAD} · cache 98% ${TPS_C}`,
		`${HEAD} · cache 98% ${TPS_M}`,
		`${HEAD} ${TPS_M}`,
		HEAD,
	];
	let w = 999;
	for (const e of expected) {
		assert.equal(plain(fit(r, w, row3Sep)), e);
		w = visibleWidth(e) - 1;
	}
	assert.ok(plain(fit(r, w, row3Sep)).endsWith("…"), "truncated inside the sticky head, never wider than asked");
});

test("row3: the join before a block is one space, elsewhere ` · `", () => {
	const plainSeg = { text: "", w: 0, pri: 0 } as Seg;
	const block = { text: "", w: 0, pri: 0, bg: rgbColor(1, 2, 3) } as Seg;
	// `Join` unions the string form; narrow to the function to call it.
	const sep = row3Sep as (l: Seg, r: Seg) => string;
	assert.equal(sep(plainSeg, plainSeg), " · ");
	assert.equal(sep(plainSeg, block), " ");
});

test("row3: streaming keeps the sparkline — only the spinner and the last cell move; `--` before the first delta", () => {
	const live = row3(
		{
			run: { ...newRun(), status: "running" },
			cacheHit: null,
			sess: null,
			tps: { ...tps3, streaming: true, live: 60 },
		},
		DEFAULTS,
		T,
		0,
		3,
	);
	assert.equal(plain(live[1]!.text), `${ARROW_L} ⠸ ········▁▄██  60 tps · μ  94 · p95 115 ${ARROW}`);
	assert.equal(plain(live[1]!.fallback!()!.text), `${ARROW_L} ⠸ ········▁▄██  60 tps ${ARROW}`);
	const ttft = row3(
		{
			run: { ...newRun(), status: "running" },
			cacheHit: null,
			sess: null,
			tps: { ...tps3, streaming: true, live: null },
		},
		DEFAULTS,
		T,
		0,
		3,
	);
	assert.equal(plain(ttft[1]!.text), `${ARROW_L} ⠸ ········▁▄█▁  -- tps · μ  94 · p95 115 ${ARROW}`);
	const first = row3(
		{
			run: { ...newRun(), status: "running" },
			cacheHit: null,
			sess: null,
			tps: { streaming: true, live: null, spark: [], mu: 0, p95: 0 },
		},
		DEFAULTS,
		T,
		0,
		9,
	);
	assert.equal(plain(first[1]!.text), `${ARROW_L} ⠏ ···········▁  -- tps · μ  -- · p95  -- ${ARROW}`);
});

test("row3: config maps to options — stats setting, no bars, plain style, ascii icons, no samples", () => {
	// The tps segment is last; under `ascii` icons an idle run emits no head segment at all, so `[1]` would not do.
	const at = (cfg: Config): string =>
		plain(row3({ run: newRun(), cacheHit: null, sess: null, tps: tps3 }, cfg, T, 0, 0).at(-1)!.text);
	assert.equal(
		at({ ...DEFAULTS, tps: { enabled: true, sparkline: 12, stats: "mu" } }),
		`${ARROW_L} ⣿ ·········▁▄█  45 tps · μ  94 ${ARROW}`,
	);
	assert.equal(at({ ...DEFAULTS, tps: { enabled: true, sparkline: 12, stats: "none" } }), TPS_C);
	assert.equal(
		at({ ...DEFAULTS, tps: { enabled: true, sparkline: 0, stats: "both" } }),
		`${ARROW_L} ⣿  45 tps · μ  94 · p95 115 ${ARROW}`,
	);
	assert.equal(at(PLAIN), "⣿ ·········▁▄█  45 tps · μ  94 · p95 115", "plain style: no caps, no bg");
	assert.equal(row3({ run: newRun(), cacheHit: null, sess: null, tps: tps3 }, PLAIN, T, 0, 0).at(-1)!.bg, undefined);
	assert.equal(at({ ...DEFAULTS, icons: "ascii" }), "⣿ ·········▁▄█  45 tps · μ  94 · p95 115");
	assert.equal(
		row3(
			{ run: newRun(), cacheHit: null, sess: null, tps: { streaming: false, live: null, spark: [], mu: 0, p95: 0 } },
			DEFAULTS,
			T,
			0,
			0,
		).length,
		1,
	);
});

test("row3: idle shows only the row icon; tps null → no tps segment; ascii icons", () => {
	assert.deepEqual(
		row3({ run: newRun(), cacheHit: null, sess: null, tps: null }, DEFAULTS, T, 0, 0).map((s) => plain(s.text)),
		[RUN],
	);
	const ascii = row3(
		{ run: { ...run3, turns: 1 }, cacheHit: 98, sess: { ...sess3, startMs: 0 }, tps: null },
		{ ...DEFAULTS, icons: "ascii" },
		T,
		0,
		0,
	);
	assert.equal(plain(fit(ascii, 999, " · ")), "✓ 3m 24s · cache 98% · turns 1 · up 0.0s · tools 84 · tok 3.9M");
});

test("row3: a cancelled run ends as ✗", () => {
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
