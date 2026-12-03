import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS } from "../../src/config.ts";
import { row3 } from "../../src/rows/row3.ts";
import { newRun, type RunState } from "../../src/rows/state.ts";
import { fit, type Seg } from "../../src/segments.ts";
import type { SessStats } from "../../src/session.ts";
import type { TpsView } from "../../src/tps/index.ts";
import { paint, plain, RUN, T, TOK, TOOLS, UP } from "../support/theme.ts";

const w3 = (...s: Seg[]) => s.reduce((a, x) => a + x.w, 0) + 3 * (s.length - 1); // sep " · "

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
