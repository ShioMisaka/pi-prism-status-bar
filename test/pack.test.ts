import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { promisify } from "node:util";

const pack = async () => {
	const { stdout } = await promisify(execFile)("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" });
	return (JSON.parse(stdout)[0] as { files: { path: string }[] }).files.map((f) => f.path);
};

test("pack: the npm tarball carries index.ts, every src module, the docs and the assets — and nothing from test/", async () => {
	const packed = await pack();
	const assets = readdirSync("assets", { encoding: "utf8" })
		.map((p) => `assets/${p}`)
		.sort();
	const onDisk = [
		"index.ts",
		...readdirSync("src", { recursive: true, encoding: "utf8" })
			.filter((p) => p.endsWith(".ts"))
			.map((p) => `src/${p}`),
		...assets,
	];
	for (const f of onDisk) assert.ok(packed.includes(f), `${f} is packed`);
	assert.ok(!packed.some((p) => p.startsWith("test/")));
	assert.deepEqual(
		packed.filter((p) => !p.endsWith(".ts")).sort(),
		["CHANGELOG.md", "LICENSE", "README.md", "README_zh.md", "package.json", ...assets].sort(),
	);
});
