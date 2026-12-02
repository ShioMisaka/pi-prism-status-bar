import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS } from "../../src/config.ts";
import { row2 } from "../../src/rows/row2.ts";
import { fit } from "../../src/segments.ts";
import { newToolState } from "../../src/tools.ts";
import { toolFixture } from "../support/fixtures.ts";
import { plain, T } from "../support/theme.ts";

test("row2: wraps toolSeg; empty when no tools", () => {
	assert.deepEqual(row2(newToolState(), DEFAULTS, T, 0), []);
	assert.equal(
		plain(fit(row2(toolFixture(), DEFAULTS, T, 0), 999, " · ")),
		"󱁤  ✓ bash ×2 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1",
	);
});
