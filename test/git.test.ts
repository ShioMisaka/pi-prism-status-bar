import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { countUntracked, type GitRunner, gitReader, parseNumstat, readGitStatus, SYSTEM_GIT } from "../src/git.ts";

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
	const LS = "ls-files --others --exclude-standard --directory --no-empty-directory -- :/";
	outputs.set("diff --numstat HEAD", "12\t3\ta.txt\n-\t-\tbin.dat\n0\t7\tb/c.txt\n");
	outputs.set(LS, "b.txt\nsub/\n");
	assert.deepEqual(await readGitStatus(run, "/repo/sub"), { added: 12, deleted: 10, untracked: 2 });
	assert.deepEqual(calls, [
		[["diff", "--numstat", "HEAD"], "/repo/sub"],
		[["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory", "--", ":/"], "/repo/sub"],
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
	// A half that fails is unknown (`null`), never zero: here ls-files, with the line counts still readable.
	outputs.set("diff --numstat HEAD", "3\t1\ta.txt\n");
	outputs.set(LS, null);
	assert.deepEqual(await readGitStatus(run, "/repo"), { added: 3, deleted: 1, untracked: null });
	// Nothing readable (not a repository): both halves unknown.
	outputs.clear();
	assert.deepEqual(await readGitStatus(run, "/tmp"), { added: null, deleted: null, untracked: null });
});

test("readGitStatus on real git: a directory holding only ignored files is not an untracked entry, a directory holding anything else is one", async () => {
	const repo = await mkdtemp(join(tmpdir(), "prism-git-"));
	try {
		// The committed `.gitignore` must not itself be an untracked entry; the identity and the signing off make the commit need nothing from the host.
		const git = (...args: string[]) =>
			execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
				cwd: repo,
				stdio: "ignore",
			});
		const put = (path: string, text: string) => writeFile(join(repo, path), text);
		git("init", "-q");
		await put(".gitignore", "*.log\n");
		// Ignored by the repository's own rule; `build/` itself matches nothing.
		await mkdir(join(repo, "build"));
		await put("build/a.log", "x");
		// Ignored by a `.gitignore` nested two levels below `a/`; neither `a/` nor `a/scratch/` matches anything.
		await mkdir(join(repo, "a/scratch/inner"), { recursive: true });
		await put("a/scratch/inner/.gitignore", "*\n");
		await put("a/scratch/inner/file.txt", "x");
		// A genuine untracked entry, so nothing passes by counting nothing.
		await mkdir(join(repo, "plain"));
		await put("plain/file.txt", "x");
		git("add", ".gitignore");
		git("commit", "-qm", "init");
		assert.deepEqual(await readGitStatus(SYSTEM_GIT, repo), { added: 0, deleted: 0, untracked: 1 });
	} finally {
		await rm(repo, { recursive: true, force: true });
	}
});

test("gitReader: a read in flight when clear() comes lands nowhere, and the request queued behind it is dropped", async () => {
	const calls: string[][] = [];
	let pending = new Promise<string | null>(() => {});
	let release!: (out: string | null) => void;
	const hold = () => {
		pending = new Promise<string | null>((r) => {
			release = r;
		});
	};
	hold();
	let repaints = 0;
	const reader = gitReader(
		(args) => {
			calls.push(args);
			return pending;
		},
		() => {
			repaints++;
		},
	);
	reader.refresh("/repo");
	reader.refresh("/repo");
	assert.equal(calls.length, 2, "one read in flight (two git calls); the second request waits");
	reader.clear();
	release("9\t9\told.txt\n");
	await new Promise<void>((r) => setImmediate(r));
	assert.equal(reader.for("/repo"), null, "the read that landed after clear() shows nowhere");
	assert.equal(calls.length, 2, "and nothing follows it");
	assert.equal(repaints, 0);
	// Reading works again afterwards.
	hold();
	reader.refresh("/repo");
	assert.equal(calls.length, 4);
	release("1\t0\ta.txt\n");
	await new Promise<void>((r) => setImmediate(r));
	assert.deepEqual(reader.for("/repo"), { added: 1, deleted: 0, untracked: 1 });
	assert.equal(repaints, 1);
});
