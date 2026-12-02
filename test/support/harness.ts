import assert from "node:assert/strict";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prism from "../../index.ts";
import type { GitRunner } from "../../src/git.ts";
import type { EntryLike } from "../../src/session.ts";
import type { ReasoningCapable, ThinkingLevel } from "../../src/thinking.ts";
import type { Timers } from "../../src/timers.ts";
import { plain, T } from "./theme.ts";

/** Drives the entry the way pi does: registered handlers fire by name against a fake context, timers are manual, git is scripted. */
export function harness(settings: () => unknown = () => ({}), options: { branch?: string | null } = {}) {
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
	const customCalls: { options: unknown; component: unknown }[] = [];
	const ctx = {
		mode: "tui",
		cwd: "/home/me/.pi",
		/** The agent's abort signal, as pi hands it to handlers: a run that was Esc'd has it aborted. */
		signal: { aborted: false },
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
			custom: async (factory: (...args: unknown[]) => unknown, options: unknown) => {
				// pi's contract: the factory gets (tui, theme, keybindings, done) and yields the component.
				customCalls.push({ options, component: await factory(tui, T, {}, () => {}) });
			},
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
		customCalls,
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

export const rowWith = (rows: string[], re: RegExp): string => {
	const hit = rows.map(plain).find((r) => re.test(r));
	assert.ok(hit, `no row matches ${re}`);
	return hit;
};
/** The first row whose plain text starts with `prefix` (row 3 by its icon, say) — no regex needed for a fixed prefix. */
export const rowStarting = (rows: string[], prefix: string): string => {
	const hit = rows.map(plain).find((r) => r.startsWith(prefix));
	assert.ok(hit, `no row starts with ${JSON.stringify(prefix)}`);
	return hit;
};
export const LEAD = " "; // under blocks (the default style) rows 2 and 3 start one cell in, under row 1's first block
