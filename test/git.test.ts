import assert from "node:assert/strict";
import { test } from "node:test";
import { countUntracked, type GitRunner, parseNumstat, readGitStatus } from "../src/git.ts";

test("parseNumstat: sums the two line columns over `git diff --numstat` output, skips binary `-` entries and junk, empty → zeros", () => {
	assert.deepEqual(parseNumstat("12\t3\ta.txt\n-\t-\tbin.dat\n0\t7\tb/c.txt\n"), { added: 12, deleted: 10 });
	assert.deepEqual(parseNumstat(""), { added: 0, deleted: 0 });
	assert.deepEqual(parseNumstat("1\t2\nnot\tnumbers\tx\n"), { added: 0, deleted: 0 });
});

test("countUntracked: one per `git ls-files --others --directory` line — a directory is one entry; empty → 0", () => {
	assert.equal(countUntracked("b.txt\nsub/\n"), 2);
	assert.equal(countUntracked(""), 0);
	assert.equal(countUntracked("\n"), 0);
});

test("readGitStatus: lines from `git diff --numstat HEAD` — the empty tree stands in on an unborn HEAD — and untracked entries from `ls-files` over the whole repository", async () => {
	const calls: [string[], string][] = [];
	const outputs = new Map<string, string | null>();
	const run: GitRunner = async (args, cwd) => {
		calls.push([args, cwd]);
		return outputs.get(args.join(" ")) ?? null;
	};
	const LS = "ls-files --others --exclude-standard --directory -- :/";
	outputs.set("diff --numstat HEAD", "12\t3\ta.txt\n-\t-\tbin.dat\n0\t7\tb/c.txt\n");
	outputs.set(LS, "b.txt\nsub/\n");
	assert.deepEqual(await readGitStatus(run, "/repo/sub"), { added: 12, deleted: 10, untracked: 2 });
	assert.deepEqual(calls, [
		[["diff", "--numstat", "HEAD"], "/repo/sub"],
		[["ls-files", "--others", "--exclude-standard", "--directory", "--", ":/"], "/repo/sub"],
	]);
	// Unborn HEAD: HEAD cannot be diffed, so the empty tree stands in; still one `ls-files` read.
	calls.length = 0;
	outputs.set("diff --numstat HEAD", null);
	outputs.set("diff --numstat 4b825dc642cb6eb9a060e54bf8d69288fbee4904", "3\t0\tf.txt\n");
	assert.deepEqual(await readGitStatus(run, "/repo"), { added: 3, deleted: 0, untracked: 2 });
	assert.deepEqual(
		calls.map(([a]) => a.join(" ")),
		["diff --numstat HEAD", LS, "diff --numstat 4b825dc642cb6eb9a060e54bf8d69288fbee4904"],
	);
	// Nothing readable (not a repository): the line counts are unknown rather than zero; nothing untracked.
	outputs.clear();
	assert.deepEqual(await readGitStatus(run, "/tmp"), { added: null, deleted: null, untracked: 0 });
});
