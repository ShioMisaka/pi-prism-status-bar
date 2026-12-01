import assert from "node:assert/strict";
import { test } from "node:test";
import { PRISM_VERSION } from "./index.ts";

test("skeleton loads", () => {
	assert.equal(PRISM_VERSION, "0.1.0");
});
