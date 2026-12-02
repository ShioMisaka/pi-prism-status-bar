import { homedir } from "node:os";
import type {
	ExtensionAPI,
	ExtensionContext,
	ReadonlyFooterDataProvider,
	Theme,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { PrismCard } from "./src/card.ts";
import { type Config, DEFAULTS, loadConfig } from "./src/config.ts";
import { GIT_POLL_MS, type GitRunner, gitReader, SYSTEM_GIT } from "./src/git.ts";
import { row1 } from "./src/rows/row1.ts";
import { row2 } from "./src/rows/row2.ts";
import { row3 } from "./src/rows/row3.ts";
import { newRun, type TpsView } from "./src/rows/state.ts";
import { Tps } from "./src/sampler.ts";
import { closed, type Row, renderRows, type Seg } from "./src/segments.ts";
import { type SessStats, sessionStats } from "./src/session.ts";
import { fmtTps } from "./src/speed.ts";
import { cleanName } from "./src/text.ts";
import { topThinkingLevel } from "./src/thinking.ts";
import { newToolState } from "./src/tools.ts";

// pi-prism-status-bar — three-row status bar with a ten-tier tps meter for the pi coding agent.
// Pure functions are exported for `node --test`; the default export wires them into pi.

/** Kept equal to `version` in package.json by a test. */
export const PRISM_VERSION = "0.3.0";

// ── Extension entry ──────────────────────────────────────────────────────────

/** Everything the footer reads from its host on every render. */
interface FooterHost {
	tui: TUI;
	theme: Theme;
	footerData: ReadonlyFooterDataProvider;
}

/** Interval functions; substitutable so tests can drive the footer's ticks deterministically. */
export interface Timers {
	setInterval(fn: () => void, ms: number): unknown;
	clearInterval(handle: unknown): void;
}

const SYSTEM_TIMERS: Timers = {
	setInterval: (fn, ms) => {
		const handle = setInterval(fn, ms);
		handle.unref();
		return handle;
	},
	clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** Settings warnings are merged into one notification; long lists are summarized so the toast stays readable. */
function notifyWarnings(c: ExtensionContext, warnings: readonly string[]): void {
	if (warnings.length === 0) return;
	const shown = warnings.slice(0, 3).join(" · ");
	c.ui.notify(`piPrism: ${shown}${warnings.length > 3 ? ` · (+${warnings.length - 3} more)` : ""}`, "warning");
}

export default function prism(pi: ExtensionAPI, timers: Timers = SYSTEM_TIMERS, git: GitRunner = SYSTEM_GIT): void {
	let cfg: Config = DEFAULTS;
	const run = newRun();
	const tools = newToolState();
	let tps = new Tps(DEFAULTS.tps.sparkline);
	let sess: { key: string; stats: SessStats } | undefined;
	let host: FooterHost | undefined;
	let ctx: ExtensionContext | undefined;
	let slow: unknown;
	let fast: unknown;
	let poll: unknown;
	let spin = 0;

	const repaint = (): void => host?.tui.requestRender();
	const reader = gitReader(git, repaint);
	const stopSlow = (): void => {
		if (slow !== undefined) timers.clearInterval(slow);
		slow = undefined;
	};
	const stopFast = (): void => {
		if (fast !== undefined) timers.clearInterval(fast);
		fast = undefined;
	};
	const stopAll = (): void => {
		stopSlow();
		stopFast();
	};
	const stopPoll = (): void => {
		if (poll !== undefined) timers.clearInterval(poll);
		poll = undefined;
	};
	const startSlow = (): void => {
		stopSlow();
		if (!host) return;
		slow = timers.setInterval(repaint, 1000);
	};
	const startFast = (): void => {
		if (fast !== undefined || !host) return;
		fast = timers.setInterval(() => {
			spin++;
			repaint();
		}, 200);
	};

	// `getEntries()` allocates a copy on every call, so the stats are cached per (session, leaf); every append moves the leaf.
	const sessionStatsCached = (): SessStats | null => {
		if (!ctx) return null;
		const m = ctx.sessionManager;
		const key = `${m.getSessionId()}:${m.getLeafId()}`;
		if (!sess || sess.key !== key)
			sess = { key, stats: sessionStats(m.getEntries(), m.getHeader()?.timestamp, Date.now()) };
		return sess.stats;
	};

	const tpsView = (): TpsView | null => {
		if (!cfg.tps.enabled) return null;
		const now = Date.now();
		const s = tps.stats(now);
		return {
			streaming: tps.streaming,
			live: tps.live(now),
			spark: tps.spark,
			avg: s.avg,
			mu: s.mu,
			p95: s.p95,
			peak: tps.peak,
		};
	};

	/** pi's own branch lookup says null outside a repository: nothing to read there, and the old status goes. */
	const refreshGit = (): void => {
		if (!host || !ctx) return;
		if (host.footerData.getGitBranch() === null) reader.clear();
		else reader.refresh(ctx.cwd);
	};

	const lines = (width: number): string[] => {
		if (!ctx || !host) return [];
		try {
			const cu = ctx.getContextUsage();
			const now = Date.now();
			const sessNow = sessionStatsCached();
			const top = ctx.thinkingLevel === undefined ? false : ctx.thinkingLevel === topThinkingLevel(ctx.model);
			const identity = row1(
				{
					model: cleanName(ctx.model?.name || ctx.model?.id || "no-model"),
					// A model without reasoning always reports `off`; the level is noise there, so it is not shown.
					thinking: ctx.model?.reasoning ? ctx.thinkingLevel : undefined,
					top,
					pct: cu?.percent ?? null,
					cwd: ctx.cwd,
					home: homedir(),
					branch: host.footerData.getGitBranch(),
					status: reader.for(ctx.cwd),
				},
				cfg,
				host.theme,
			);
			// Under blocks, row 1's first cell is the model block's padding; the rows below start there too, so every icon sits in one column.
			const below = (segs: Seg[], sep: string): Row => ({ segs, sep, ...(identity.tail ? { lead: " " } : {}) });
			return renderRows(
				[
					identity,
					below(row2(tools, cfg, host.theme, now), " · "),
					below(
						row3(
							{ run, cacheHit: sessNow?.cacheHit ?? null, sess: sessNow, tps: tpsView() },
							cfg,
							host.theme,
							now,
							spin,
						),
						" · ",
					),
				],
				width,
			);
		} catch (error) {
			// A footer must never take the editor down with it: one readable line beats a throwing render.
			const message = cleanName(error instanceof Error ? error.message : String(error));
			return closed(truncateToWidth(`prism: render failed (${message})`, Math.max(0, width), "…"));
		}
	};

	// The `theme` argument is pi's live Proxy (always the current theme); caches elsewhere key on appearance/color mode, never on identity.
	const factory = (tui: TUI, theme: Theme, footerData: ReadonlyFooterDataProvider) => {
		host = { tui, theme, footerData };
		// pi's own HEAD watcher: a branch switch is a different tree to describe.
		const unsubscribe = footerData.onBranchChange(refreshGit);
		// Idle too, the footer re-reads the tree now and then, so edits made outside pi show up without a run.
		poll = timers.setInterval(refreshGit, GIT_POLL_MS);
		refreshGit();
		return {
			render: (width: number) => lines(width),
			invalidate() {},
			dispose() {
				stopAll();
				stopPoll();
				unsubscribe();
				reader.stop();
				host = undefined;
			},
		};
	};

	const install = (): void => {
		if (ctx?.mode !== "tui") return;
		ctx.ui.setFooter(cfg.enabled ? factory : undefined);
		// `setFooter` disposes the previous footer, which clears the timers; resume them when a run is in flight.
		if (run.status === "running") {
			startSlow();
			if (tps.streaming) startFast();
		}
	};

	const reset = (): void => {
		stopAll();
		Object.assign(run, newRun());
		tools.running.clear();
		tools.done.clear();
		tps = new Tps(cfg.tps.sparkline);
		sess = undefined;
		spin = 0;
	};

	pi.on("session_start", (_event, c) => {
		ctx = c;
		const loaded = loadConfig((pi.getSettings() as { piPrism?: unknown }).piPrism);
		cfg = loaded.cfg;
		notifyWarnings(c, loaded.warnings);
		reset();
		install();
	});
	pi.on("session_shutdown", stopAll);
	pi.on("agent_start", (_event, c) => {
		ctx = c;
		Object.assign(run, newRun(), { status: "running", startMs: Date.now() });
		tools.running.clear();
		tools.done.clear();
		stopAll();
		startSlow();
		repaint();
	});
	pi.on("agent_end", (event) => {
		run.endMs = Date.now();
		const last = event.messages.at(-1);
		run.status =
			last?.role === "assistant" && last.stopReason === "aborted"
				? "cancelled"
				: last?.role === "assistant" && last.stopReason === "error"
					? "failed"
					: "done";
		tps.abort();
		stopAll();
		refreshGit();
		repaint();
	});
	pi.on("turn_start", () => {
		run.turns++;
		repaint();
	});
	pi.on("tool_execution_start", (event, c) => {
		ctx = c;
		tools.running.set(event.toolCallId, { name: cleanName(event.toolName), startMs: Date.now() });
		repaint();
	});
	pi.on("tool_execution_end", (event, c) => {
		ctx = c;
		tools.running.delete(event.toolCallId);
		// Tools are what change the tree: read again now rather than waiting for the poll.
		refreshGit();
		// A tool cut short by Esc is not a failure; the run status already says "cancelled".
		if (event.isError && c.signal?.aborted) {
			repaint();
			return;
		}
		const name = cleanName(event.toolName);
		const key = `${event.isError ? "✗" : "✓"}${name}`;
		const g = tools.done.get(key);
		if (g) g.n++;
		else tools.done.set(key, { name, failed: event.isError, n: 1 });
		repaint();
	});
	pi.on("message_start", (event) => {
		if (event.message.role !== "assistant" || !cfg.tps.enabled || !host) return;
		tps.start();
		spin = 0;
		startFast();
		repaint();
	});
	pi.on("message_update", (event) => {
		if (event.message.role !== "assistant" || !cfg.tps.enabled) return;
		const e = event.assistantMessageEvent;
		if (e.type === "text_delta" || e.type === "thinking_delta" || e.type === "toolcall_delta")
			tps.delta(e.delta.length, Date.now());
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		tps.end(event.message.usage.output, Date.now());
		stopFast();
		repaint();
	});

	pi.registerCommand("prism", {
		description: "prism status bar: show info, or on | off | reload",
		handler: async (args, c) => {
			ctx = c;
			if (c.mode !== "tui") {
				c.ui.notify("piPrism requires terminal mode", "info");
				return;
			}
			const cmd = args.trim();
			if (cmd === "on" || cmd === "off") {
				cfg = { ...cfg, enabled: cmd === "on" };
				install();
				c.ui.notify(`prism ${cmd}`, "info");
				return;
			}
			if (cmd === "reload") {
				const loaded = loadConfig((pi.getSettings() as { piPrism?: unknown }).piPrism);
				cfg = loaded.cfg;
				tps = new Tps(cfg.tps.sparkline);
				install();
				notifyWarnings(c, loaded.warnings);
				if (loaded.warnings.length === 0) c.ui.notify("prism reloaded", "info");
				return;
			}
			if (cmd) {
				c.ui.notify("Usage: /prism [on|off|reload]", "info");
				return;
			}
			const s = tps.stats(Date.now());
			const nowLine =
				s.mu > 0 ? `avg ${fmtTps(s.avg)} · μ ${fmtTps(s.mu)} · p95 ${fmtTps(s.p95)}` : "no samples yet";
			await c.ui.custom<void>((_tui, theme, _keys, done) => new PrismCard(cfg, theme, nowLine, () => done()), {
				overlay: true,
			});
		},
	});
}
