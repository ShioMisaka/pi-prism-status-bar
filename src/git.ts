import { execFile } from "node:child_process";

// ── Git working tree ─────────────────────────────────────────────────────────

/**
 * The working tree against HEAD: lines added and deleted — staged and unstaged together, `null` when git could
 * not count them — and the untracked entries as `git status` lists them (a directory is one entry).
 */
export interface GitStatus {
	added: number | null;
	deleted: number | null;
	/** Untracked entries, or `null` when git could not list them. */
	untracked: number | null;
}

/** Runs git with `args` in `cwd`; `null` on any failure (not a repository, git missing). Substitutable so tests can script it. */
export type GitRunner = (args: string[], cwd: string) => Promise<string | null>;

/** How often the footer re-reads the working tree, so edits made outside pi show up without a run. */
export const GIT_POLL_MS = 5000;

/** A `git` call killed after this long reads as unknown: a wedged git must not pin the reader busy for the session. */
export const GIT_TIMEOUT_MS = 30_000;

/** The empty tree: `git diff` against it stands in for HEAD in a repository without commits. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Sums `git diff --numstat`: `added<TAB>deleted<TAB>path` per line, `-` for binary files. Anything else is skipped. */
export function parseNumstat(out: string): { added: number; deleted: number } {
	let added = 0;
	let deleted = 0;
	for (const line of out.split("\n")) {
		const cols = line.split("\t");
		if (cols.length >= 3 && /^\d+$/.test(cols[0]!) && /^\d+$/.test(cols[1]!)) {
			added += Number(cols[0]);
			deleted += Number(cols[1]);
		}
	}
	return { added, deleted };
}

/** Untracked entries in `git ls-files --others --directory` output: one per line. */
export function countUntracked(out: string): number {
	return out.split("\n").filter((line) => line !== "").length;
}

/**
 * The working tree's status for `cwd`. Two reads run side by side — the line counts from `git diff --numstat HEAD`,
 * the untracked entries from `ls-files` (over the whole repository: without `:/` it stops at `cwd`; with
 * `--no-empty-directory`, so a directory whose files are all ignored is not an entry — `git status` leaves it out too,
 * where `--directory` alone would list it) — and a HEAD that cannot be diffed (a repository without commits) falls
 * back to the empty tree. A half that fails reads as unknown (`null`), never as zero.
 */
export async function readGitStatus(run: GitRunner, cwd: string): Promise<GitStatus> {
	const [head, others] = await Promise.all([
		run(["diff", "--numstat", "HEAD"], cwd),
		run(["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory", "--", ":/"], cwd),
	]);
	const numstat = head ?? (await run(["diff", "--numstat", EMPTY_TREE], cwd));
	return {
		...(numstat === null ? { added: null, deleted: null } : parseNumstat(numstat)),
		untracked: others === null ? null : countUntracked(others),
	};
}

export const SYSTEM_GIT: GitRunner = (args, cwd) =>
	new Promise((resolve) => {
		// `--no-optional-locks`: never write the index, so a read cannot hold up a git command of the user's.
		execFile(
			"git",
			["--no-optional-locks", ...args],
			{ cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" },
			(error, stdout) => resolve(error ? null : stdout),
		);
	});

export interface GitReader {
	/** Reads the tree for `key` in the background; one read at a time, a request during a read becomes one follow-up. */
	refresh(key: string): void;
	/** The footer went away: a read in flight lands nowhere and a queued request is dropped. */
	stop(): void;
	/** The last read for `key`, or `null` — a render never waits for one. */
	for(key: string): GitStatus | null;
	/** Outside a repository: the old status goes, and like `stop()` a read in flight lands nowhere. */
	clear(): void;
}

/**
 * The working-tree read behind the branch name. A render only ever sees `for()`: the last read that landed, for
 * the directory it was taken in. `stop()` and `clear()` bump a generation, so a read still in flight is recognised
 * as stale when it lands — whether or not a new footer has started reading again meanwhile.
 */
export function gitReader(run: GitRunner, repaint: () => void): GitReader {
	let current: { key: string; status: GitStatus } | undefined;
	let busy = false;
	let queued: { key: string; gen: number } | undefined;
	let gen = 0;
	const refresh = (key: string): void => {
		if (busy) {
			queued = { key, gen };
			return;
		}
		const started = gen;
		busy = true;
		void readGitStatus(run, key)
			.catch(() => undefined)
			.then((status) => {
				busy = false;
				if (status && started === gen) {
					current = { key, status };
					repaint();
				}
				const next = queued;
				queued = undefined;
				if (next && next.gen === gen) refresh(next.key);
			});
	};
	// `stop()` and `clear()` both retire whatever is in flight or queued; `clear()` also forgets the last status.
	const retire = (): void => {
		gen++;
		queued = undefined;
	};
	return {
		refresh,
		stop: retire,
		for: (key) => (current?.key === key ? current.status : null),
		clear: () => {
			retire();
			current = undefined;
		},
	};
}
