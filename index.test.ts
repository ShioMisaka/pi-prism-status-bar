import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prism, { PRISM_VERSION, type Timers } from "./index.ts";
import { GIT_POLL_MS, type GitRunner } from "./src/git.ts";
import type { EntryLike } from "./src/session.ts";
import type { ReasoningCapable, ThinkingLevel } from "./src/thinking.ts";
import { blocksOf, cellsOf, coveredCells } from "./test/support/cells.ts";
import { ARROW, CTX, DIR, GIT, MODEL, plain, RUN, T, TOOLS } from "./test/support/theme.ts";

test("version: PRISM_VERSION is the package version", () => {
	const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
	assert.equal(PRISM_VERSION, pkg.version);
});

// ── Extension entry: the event → state → render contract ─────────────────────

/** Drives the entry the way pi does: registered handlers fire by name against a fake context, timers are manual, git is scripted. */
function harness(settings: () => unknown = () => ({}), options: { branch?: string | null } = {}) {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const intervals = new Map<unknown, { fn: () => void; ms: number }>();
	const renders = { n: 0 };
	const toasts: [string, string][] = [];
	const session = { id: "s1", leaf: null as string | null, entries: [] as EntryLike[] };
	type Footer = { render(width: number): string[]; dispose(): void };
	let footer: Footer | undefined;
	const tui = {
		requestRender: () => {
			renders.n++;
		},
	} as unknown as TUI;
	let branch: string | null = options.branch ?? null;
	const branchCbs = new Set<() => void>();
	const gitCalls: [string[], string][] = [];
	let gitReply: GitRunner = async () => null;
	const git: GitRunner = (args, cwd) => {
		gitCalls.push([args, cwd]);
		return gitReply(args, cwd);
	};
	const timers: Timers = {
		setInterval: (fn, ms) => {
			const handle = { fn, ms };
			intervals.set(handle, handle);
			return handle;
		},
		clearInterval: (handle) => {
			intervals.delete(handle);
		},
	};
	const ctx = {
		mode: "tui",
		cwd: "/home/me/.pi",
		model: undefined as (ReasoningCapable & { id?: string; name?: string }) | undefined,
		thinkingLevel: undefined as ThinkingLevel | undefined,
		getContextUsage: (): { tokens: number; contextWindow: number; percent: number | null } => ({
			tokens: 0,
			contextWindow: 0,
			percent: 10,
		}),
		sessionManager: {
			getSessionId: () => session.id,
			getLeafId: () => session.leaf,
			getEntries: () => session.entries,
			getHeader: () => undefined,
		},
		ui: {
			setFooter: (
				f:
					| ((
							tui: TUI,
							theme: Theme,
							data: { getGitBranch(): string | null; onBranchChange(cb: () => void): () => void },
					  ) => Footer)
					| undefined,
			) => {
				footer?.dispose();
				footer = f?.(tui, T, {
					getGitBranch: () => branch,
					onBranchChange: (cb: () => void) => {
						branchCbs.add(cb);
						return () => branchCbs.delete(cb);
					},
				});
			},
			notify: (message: string, level: string) => {
				toasts.push([message, level]);
			},
			custom: async () => {},
		},
	};
	prism(
		{
			on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
				handlers.set(name, handler);
				return () => {};
			},
			registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
				commands.set(name, options);
			},
			getSettings: () => settings(),
		} as unknown as ExtensionAPI,
		timers,
		git,
	);
	const fire = (name: string, event: unknown = {}): void => {
		handlers.get(name)!(event, ctx);
	};
	return {
		ctx,
		session,
		intervals,
		renders,
		toasts,
		fire,
		prism: () => commands.get("prism")!.handler,
		footer: () => footer,
		rows: () => footer!.render(300),
		tick: (ms: number) => {
			for (const i of intervals.values()) if (i.ms === ms) i.fn();
		},
		setBranch: (b: string | null) => {
			branch = b;
		},
		branchChange: () => {
			for (const cb of branchCbs) cb();
		},
		branchCbs,
		gitCalls,
		/** Scripts what the next git runs return, by args. */
		reply: (r: GitRunner) => {
			gitReply = r;
		},
		/** Lets every pending read land (the chain is microtasks only). */
		settle: () => new Promise<void>((r) => setImmediate(r)),
	};
}

const rowWith = (rows: string[], re: RegExp): string => {
	const hit = rows.map(plain).find((r) => re.test(r));
	assert.ok(hit, `no row matches ${re}`);
	return hit;
};
const LEAD = " "; // under blocks (the default style) rows 2 and 3 start one cell in, under row 1's first block

test("wiring: under blocks every row starts one cell in — row 1 on its block's padding, rows 2 and 3 on a bare space under it; plain rows start at the edge", () => {
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	const rows = h.rows();
	assert.equal(rows.length, 3);
	// The three icons share a column: row 1's first cell carries the block's background, the others are bare.
	assert.deepEqual(
		rows.map((r) =>
			cellsOf(r)
				.slice(0, 2)
				.map((c) => [c.ch, c.bg]),
		),
		[
			[
				[" ", "2;40;52;71"],
				[MODEL, "2;40;52;71"],
			],
			[
				[" ", null],
				[TOOLS, null],
			],
			[
				[" ", null],
				[RUN, null],
			],
		],
	);
	const p = harness(() => ({ piPrism: { style: "plain" } }));
	p.fire("session_start");
	p.fire("agent_start");
	p.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	assert.deepEqual(
		p.rows().map((r) => [...plain(r)][0]),
		[MODEL, TOOLS, RUN],
	);
});

test("wiring: session_start loads settings, reports their warnings once and installs the footer (tui and enabled only)", () => {
	const h = harness(() => ({ piPrism: { context: { warn: 999 }, style: "plain" } }));
	h.ctx.mode = "json";
	h.fire("session_start");
	assert.equal(h.footer(), undefined);
	assert.equal(h.toasts.length, 1);
	assert.ok(h.toasts[0]![0]!.includes("piPrism.context.warn") && h.toasts[0]![1] === "warning");
	h.ctx.mode = "tui";
	h.fire("session_start");
	assert.ok(h.footer());
	// Idle with an empty session: the identity row and row 3's lone icon, plain because the settings say so.
	assert.equal(h.rows().length, 2);
	assert.ok(!h.rows()[0]!.includes("\x1b[48;"));
	// `ascii` icons bring no powerline glyphs, so blocks stay off whatever `style` says.
	const ascii = harness(() => ({ piPrism: { icons: "ascii" } }));
	ascii.fire("session_start");
	assert.ok(!ascii.rows()[0]!.includes("\x1b[48;") && !plain(ascii.rows()[0]!).includes(ARROW));
	const off = harness(() => ({ piPrism: { enabled: false } }));
	off.fire("session_start");
	assert.equal(off.footer(), undefined);
});

test("wiring: row 1 follows ctx — model name, top-level rainbow, no level for a model without reasoning — and blocks by default", () => {
	const h = harness();
	h.fire("session_start");
	h.ctx.model = { id: "zai/glm-5.4", name: "GLM\u200B-5.4", reasoning: true, thinkingLevelMap: { max: "max" } };
	h.ctx.thinkingLevel = "max";
	let row = h.rows()[0]!;
	assert.ok(row.includes("\x1b[48;"), "blocks are the default style");
	// The first rainbow colour, painted on the block rather than on the terminal.
	assert.ok(row.includes("\x1b[38;2;192;132;252m\x1b[48;2;"), "the top level is the rainbow");
	assert.ok(plain(row).includes(`${MODEL}  GLM-5.4(max)`));
	assert.equal(blocksOf(coveredCells(row, "entry")).length, 3);
	// Below the top level: the theme's colour, no rainbow.
	h.ctx.thinkingLevel = "high";
	row = h.rows()[0]!;
	assert.ok(!row.includes("\x1b[38;2;192;132;252m"));
	assert.ok(plain(row).includes(`${MODEL}  GLM-5.4(high)`));
	blocksOf(coveredCells(row, "entry: theme-coloured level"));
	// A model without reasoning reports `off`; the suffix is noise there and is dropped.
	h.ctx.model = { id: "no/reasoning", name: "Plain", reasoning: false };
	h.ctx.thinkingLevel = "off";
	assert.ok(plain(h.rows()[0]!).includes(`${MODEL}  Plain ${ARROW}`));
});

test("wiring: a throwing host read degrades to one line instead of failing the render", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness();
	h.fire("session_start");
	h.ctx.getContextUsage = () => {
		throw new Error("boom\n\u202E");
	};
	// The message is flattened to one clean line, narrows with the terminal, and closes like any other row.
	assert.deepEqual(h.rows().map(plain), ["prism: render failed (boom)"]);
	const narrow = h.footer()!.render(12);
	assert.deepEqual(narrow.map(plain), ["prism: rend…"]);
	assert.ok(narrow[0]!.endsWith("\x1b[0m"));
	assert.deepEqual(h.footer()!.render(0), []);
});

test("wiring: a run drives rows, timers and status end to end", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	// The footer's own 5 s poll sits under the run's timers.
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	t.mock.timers.tick(3000);
	h.fire("turn_start");
	h.fire("turn_start");
	h.fire("tool_execution_start", { toolCallId: "t1", toolName: "bash" });
	assert.equal(rowWith(h.rows(), /bash/), `${LEAD}${TOOLS}  ◐ bash 0.0s`);
	assert.equal(rowWith(h.rows(), /turns/), `${LEAD}${RUN}  ◐ 3.0s · turns 2`);
	// Streaming: a 200 ms spinner timer joins the 1 s one and asks for repaints.
	h.fire("message_start", { message: { role: "assistant" } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000, 200],
	);
	t.mock.timers.tick(1000);
	h.fire("message_update", {
		message: { role: "assistant" },
		assistantMessageEvent: { type: "text_delta", delta: "x".repeat(400) },
	});
	t.mock.timers.tick(1000);
	const before = h.renders.n;
	h.tick(200);
	assert.equal(h.renders.n, before + 1);
	assert.match(rowWith(h.rows(), /tps/), / ◐ 5\.0s · turns 2 · . ▕███████████▏ 100 tps$/);
	// Message end records the sample (400 chars ≈ 100 tokens in 2 s) and stops the spinner timer.
	t.mock.timers.tick(1000);
	h.fire("message_end", { message: { role: "assistant", usage: { output: 100 } } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	const spark = "···········▄"; // one sample: padded to the sparkline width
	assert.equal(rowWith(h.rows(), /μ/), `${LEAD}${RUN}  ◐ 6.0s · turns 2 · ${spark} 50 tps · μ 50 · p95 50`);
	t.mock.timers.tick(2000);
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "bash", result: "", isError: false });
	assert.equal(rowWith(h.rows(), /bash/), `${LEAD}${TOOLS}  ✓ bash ×1`);
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
	assert.equal(h.intervals.size, 1, "the run's timers are gone; the footer's poll stays");
	assert.equal(
		rowWith(h.rows(), new RegExp(`^${LEAD}${RUN}`)),
		`${LEAD}${RUN}  ✓ 8.0s · turns 2 · ${spark} 50 tps · μ 50 · p95 50`,
	);
	// The next run starts clean (tools and turns reset; session-wide tps statistics stay); an aborted one ends as ✗.
	h.fire("agent_start");
	assert.equal(
		h.rows().some((r) => plain(r).includes("bash")),
		false,
	);
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
	assert.equal(
		rowWith(h.rows(), new RegExp(`^${LEAD}${RUN}`)),
		`${LEAD}${RUN}  ✗ 0.0s · ${spark} 50 tps · μ 50 · p95 50`,
	);
});

test("wiring: timers resume after a mid-run /prism off then on", async () => {
	const h = harness();
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("message_start", { message: { role: "assistant" } });
	await h.prism()("off", h.ctx);
	assert.equal(h.intervals.size, 0);
	assert.equal(h.footer(), undefined);
	await h.prism()("on", h.ctx);
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000, 200],
	);
	assert.ok(h.footer());
});

test("wiring: /prism reload re-reads settings; unknown arguments print usage; non-tui modes refuse", async () => {
	let settings: unknown = { piPrism: { style: "plain" } };
	const h = harness(() => settings);
	h.fire("session_start");
	assert.ok(!h.rows()[0]!.includes("\x1b[48;"));
	settings = { piPrism: { style: "blocks", tps: { sparkline: 8 } } };
	await h.prism()("reload", h.ctx);
	assert.ok(h.rows()[0]!.includes("\x1b[48;"));
	assert.deepEqual(h.toasts.at(-1), ["prism reloaded", "info"]);
	settings = { piPrism: { enabled: false, tps: { gauge: 1 } } };
	await h.prism()("reload", h.ctx);
	assert.equal(h.footer(), undefined);
	assert.ok(h.toasts.at(-1)![0]!.includes("piPrism.tps.gauge"));
	await h.prism()("on", h.ctx);
	assert.ok(h.footer());
	await h.prism()("bogus", h.ctx);
	assert.deepEqual(h.toasts.at(-1), ["Usage: /prism [on|off|reload]", "info"]);
	h.ctx.mode = "rpc";
	await h.prism()("", h.ctx);
	assert.deepEqual(h.toasts.at(-1), ["piPrism requires terminal mode", "info"]);
});

test("wiring: tps disabled → no spinner timer and no tps segment, while the rest of the run still shows", (t: TestContext) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const h = harness(() => ({ piPrism: { tps: { enabled: false } } }));
	h.fire("session_start");
	h.fire("agent_start");
	h.fire("message_start", { message: { role: "assistant" } });
	t.mock.timers.tick(5000);
	h.fire("message_update", {
		message: { role: "assistant" },
		assistantMessageEvent: { type: "text_delta", delta: "x".repeat(400) },
	});
	h.fire("message_end", { message: { role: "assistant", usage: { output: 100 } } });
	assert.deepEqual(
		[...h.intervals.values()].map((i) => i.ms),
		[GIT_POLL_MS, 1000],
	);
	assert.deepEqual(h.rows().map(plain), [
		` ${MODEL}  no-model ${ARROW} ${CTX} █░░░░░░░░░ 10.0% ${ARROW} ${DIR} .pi ${ARROW}`,
		`${LEAD}${RUN}  ◐ 5.0s`,
	]);
});

test("wiring: the working-tree status is read in the background once the footer is up, and again after tools, run ends, branch changes and the poll", async () => {
	const h = harness(undefined, { branch: "main" });
	h.reply(async (args) => (args[0] === "diff" ? "3\t1\ta.txt\n" : "b.txt\nsub/\n"));
	h.fire("session_start");
	const reads = () => h.gitCalls.filter(([a]) => a[0] === "ls-files").length;
	assert.deepEqual(
		h.gitCalls.map(([args, cwd]) => [args.join(" "), cwd]),
		[
			["diff --numstat HEAD", "/home/me/.pi"],
			["ls-files --others --exclude-standard --directory -- :/", "/home/me/.pi"],
		],
	);
	// The read never blocks a render: until it lands the row shows the bare branch, then repaints once.
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main ${ARROW}`));
	const before = h.renders.n;
	await h.settle();
	assert.equal(h.renders.n, before + 1);
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main (+3 -1·?2) ${ARROW}`));
	// A finished tool, a finished run and the poll each read again.
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "edit", result: "", isError: false });
	await h.settle();
	h.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
	await h.settle();
	h.tick(GIT_POLL_MS);
	await h.settle();
	assert.equal(reads(), 4);
	// A branch switch (pi's own HEAD watcher) reads again and the row follows; a clean tree shows nothing.
	h.reply(async () => "");
	h.setBranch("feature");
	h.branchChange();
	await h.settle();
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} feature ${ARROW}`));
	// Outside a repository nothing is read, and the old status does not linger.
	h.setBranch(null);
	h.branchChange();
	h.tick(GIT_POLL_MS);
	await h.settle();
	assert.equal(reads(), 5);
	assert.ok(plain(h.rows()[0]!).endsWith(`${DIR} .pi ${ARROW}`));
	// Off: the poll stops and pi's branch watcher is let go.
	await h.prism()("off", h.ctx);
	assert.equal(h.branchCbs.size, 0);
	assert.equal(h.intervals.size, 0);
});

test("wiring: reads asked for while one is in flight coalesce into one follow-up; one that lands after the footer is gone is dropped", async () => {
	const h = harness(undefined, { branch: "main" });
	let pending = new Promise<string | null>(() => {});
	let release!: (out: string | null) => void;
	const hold = () => {
		pending = new Promise<string | null>((r) => {
			release = r;
		});
	};
	hold();
	h.reply(() => pending);
	h.fire("session_start");
	const reads = () => h.gitCalls.filter(([a]) => a[0] === "ls-files").length;
	assert.equal(reads(), 1);
	// Both calls of a read share the scripted promise: the diff sees +2 -0, ls-files sees one entry.
	h.fire("tool_execution_end", { toolCallId: "t1", toolName: "edit", result: "", isError: false });
	h.tick(GIT_POLL_MS);
	release("2\t0\ta.txt\n");
	await h.settle();
	assert.equal(reads(), 2, "two requests during one read → one follow-up");
	await h.settle();
	assert.equal(reads(), 2);
	assert.ok(plain(h.rows()[0]!).endsWith(`${GIT} main (+2·?1) ${ARROW}`));
	// A read in flight when the footer is disposed lands nowhere: no repaint, no throw, no follow-up.
	hold();
	h.tick(GIT_POLL_MS);
	assert.equal(reads(), 3);
	await h.prism()("off", h.ctx);
	const before = h.renders.n;
	release("");
	await h.settle();
	assert.equal(h.renders.n, before);
	assert.equal(reads(), 3);
});
