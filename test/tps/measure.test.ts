import assert from "node:assert/strict";
import { test } from "node:test";
import { Tps, tokEst } from "../../src/tps/measure.ts";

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

test("Tps.end: real output wins, char estimate is the fallback, tiny/empty streams are skipped, buffers update", () => {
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
	assert.equal(t.all.length, 2);
	assert.equal(t.live(9000), null);
});

test("Tps: buffers are capped", () => {
	const t = new Tps(5, 500);
	for (let i = 0; i < 600; i++) {
		t.start();
		t.delta(400, i * 10_000);
		t.end(100, i * 10_000 + 1000);
	}
	assert.equal(t.all.length, 500);
	assert.equal(t.spark.length, 5);
	// Caps keep the NEWEST values: one distinctive final sample lands at the end of every buffer.
	t.start();
	t.delta(400, 6_000_000);
	t.end(200, 6_001_000);
	assert.deepEqual(t.spark, [100, 100, 100, 100, 200]);
	assert.equal(t.all.at(-1), 200);
});

test("Tps.stats: all-time mean and p95 by sorted index; empty → zeros", () => {
	const t = new Tps(5);
	for (const v of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) t.all.push(v);
	assert.deepEqual(t.stats(), { mu: 5.5, p95: 10 });
	assert.deepEqual(new Tps(5).stats(), { mu: 0, p95: 0 });
});

test("Tps.stats: order statistics are cached between renders and refresh on the next recorded sample", () => {
	const t = new Tps(5);
	t.start();
	t.delta(400, 1000);
	t.end(100, 2000);
	assert.deepEqual(t.stats(), { mu: 100, p95: 100 });
	// A write that bypasses `end()` is invisible until the next sample re-dates the cache — even at the buffer cap.
	t.all.push(300);
	assert.equal(t.stats().mu, 100);
	t.start();
	t.delta(400, 3000);
	t.end(300, 4000);
	assert.deepEqual(t.stats(), { mu: 700 / 3, p95: 300 });
	t.reset();
	assert.deepEqual(t.stats(), { mu: 0, p95: 0 });
});

test("Tps.reset clears everything", () => {
	const t = new Tps(5);
	t.start();
	t.delta(400, 1000);
	t.end(100, 2000);
	t.reset();
	assert.deepEqual([t.all.length, t.spark.length, t.streaming, t.live(3000)], [0, 0, false, null]);
});

test("Tps.view: a per-render snapshot — live while streaming, the history by reference, stats from all samples", () => {
	const t = new Tps();
	assert.equal(t.historyLen, 24);
	assert.equal(new Tps(2).historyLen, 2);
	t.start();
	t.delta(400, 1000);
	assert.deepEqual(t.view(2000), { streaming: true, live: 100, spark: [], mu: 0, p95: 0 });
	t.end(100, 2000);
	const v = t.view(3000);
	assert.deepEqual(v, { streaming: false, live: null, spark: [100], mu: 100, p95: 100 });
	assert.equal(v.spark, t.spark, "the view hands out the sampler's own buffer, not a copy");
});
