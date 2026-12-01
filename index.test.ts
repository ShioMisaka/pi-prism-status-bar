import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, loadConfig, PRISM_VERSION } from "./index.ts";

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
