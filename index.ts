import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
	ReadonlyFooterDataProvider,
	Theme,
	ThemeAppearance,
	ThemeColor,
	ThemeToken,
} from "@earendil-works/pi-coding-agent";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import {
	backgroundAnsi,
	type Color,
	colorToOklch,
	foregroundAnsi,
	mixColors,
	parseColor,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

// pi-prism-status-bar — three-row status bar with a ten-tier tps meter for the pi coding agent.
// Pure functions are exported for `node --test`; the default export wires them into pi.

/** Kept equal to `version` in package.json by a test. */
export const PRISM_VERSION = "0.3.0";

// ── Config ────────────────────────────────────────────────────────────────────

export interface Config {
	enabled: boolean;
	icons: "nerd" | "ascii";
	/** `blocks`: row 1 as tinted blocks joined by powerline separators. `plain`: text separated by spaces. */
	style: "blocks" | "plain";
	context: { warn: number; danger: number; barWidth: number };
	cache: { good: number; ok: number };
	tools: { maxGroups: number };
	tps: { enabled: boolean; sparkline: number; gauge: number };
}

export const DEFAULTS: Config = {
	enabled: true,
	icons: "nerd",
	style: "blocks",
	context: { warn: 50, danger: 80, barWidth: 10 },
	cache: { good: 80, ok: 50 },
	tools: { maxGroups: 4 },
	tps: { enabled: true, sparkline: 12, gauge: 11 },
};

const RANGES = {
	"context.warn": [0, 100],
	"context.danger": [0, 100],
	"context.barWidth": [3, 20],
	"cache.good": [0, 100],
	"cache.ok": [0, 100],
	"tools.maxGroups": [1, 10],
	"tps.sparkline": [4, 24],
	"tps.gauge": [5, 20],
} satisfies Record<string, readonly [number, number]>;

/** The eight numeric setting paths; a typo at a `num()` call site is a compile error. */
type NumPath = keyof typeof RANGES;

type Warnings = string[];

/** `JSON.stringify` for warning messages, capped so a pathological value cannot flood the notify line. */
function show(v: unknown): string {
	const s = String(JSON.stringify(v));
	return s.length > 40 ? `${s.slice(0, 39)}…` : s;
}

function obj(raw: unknown, path: string, warnings: Warnings): Record<string, unknown> {
	if (raw === undefined) return {};
	if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	warnings.push(`${path}: expected an object, got ${show(raw)}; ignored`);
	return {};
}

function num(raw: unknown, path: NumPath, def: number, warnings: Warnings): number {
	const [lo, hi] = RANGES[path];
	if (typeof raw === "number" && Number.isInteger(raw) && raw >= lo && raw <= hi) return raw;
	if (raw !== undefined)
		warnings.push(`piPrism.${path}: expected an integer ${lo}–${hi}, got ${show(raw)}; using ${def}`);
	return def;
}

function bool(raw: unknown, path: string, def: boolean, warnings: Warnings): boolean {
	if (typeof raw === "boolean") return raw;
	if (raw !== undefined) warnings.push(`${path}: expected a boolean, got ${show(raw)}; using ${def}`);
	return def;
}

function oneOf<T extends string>(raw: unknown, path: string, allowed: readonly [T, ...T[]], warnings: Warnings): T {
	if ((allowed as readonly unknown[]).includes(raw)) return raw as T;
	if (raw !== undefined)
		warnings.push(
			`${path}: expected ${allowed.map((a) => `"${a}"`).join(" or ")}, got ${show(raw)}; using "${allowed[0]}"`,
		);
	return allowed[0];
}

/** Validates the `piPrism` settings namespace. Unknown keys are ignored; invalid values fall back to defaults with a warning. */
export function loadConfig(raw: unknown): { cfg: Config; warnings: Warnings } {
	const warnings: Warnings = [];
	const r = obj(raw, "piPrism", warnings);
	const context = obj(r.context, "piPrism.context", warnings);
	const cache = obj(r.cache, "piPrism.cache", warnings);
	const tools = obj(r.tools, "piPrism.tools", warnings);
	const tps = obj(r.tps, "piPrism.tps", warnings);
	return {
		cfg: {
			enabled: bool(r.enabled, "piPrism.enabled", DEFAULTS.enabled, warnings),
			icons: oneOf(r.icons, "piPrism.icons", ["nerd", "ascii"], warnings),
			style: oneOf(r.style, "piPrism.style", ["blocks", "plain"], warnings),
			context: {
				warn: num(context.warn, "context.warn", DEFAULTS.context.warn, warnings),
				danger: num(context.danger, "context.danger", DEFAULTS.context.danger, warnings),
				barWidth: num(context.barWidth, "context.barWidth", DEFAULTS.context.barWidth, warnings),
			},
			cache: {
				good: num(cache.good, "cache.good", DEFAULTS.cache.good, warnings),
				ok: num(cache.ok, "cache.ok", DEFAULTS.cache.ok, warnings),
			},
			tools: { maxGroups: num(tools.maxGroups, "tools.maxGroups", DEFAULTS.tools.maxGroups, warnings) },
			tps: {
				enabled: bool(tps.enabled, "piPrism.tps.enabled", DEFAULTS.tps.enabled, warnings),
				sparkline: num(tps.sparkline, "tps.sparkline", DEFAULTS.tps.sparkline, warnings),
				gauge: num(tps.gauge, "tps.gauge", DEFAULTS.tps.gauge, warnings),
			},
		},
		warnings,
	};
}

// ── Icons and formatters ─────────────────────────────────────────────────────

export type Icons = Record<"model" | "ctx" | "dir" | "git" | "tools" | "run" | "up" | "toolCount" | "tok", string>;

/**
 * Nerd Font v3 code points, by glyph name on https://www.nerdfonts.com/cheat-sheet. Icons are written as
 * code points, never as raw characters: private-use glyphs are blank in editors and on GitHub, which is
 * how the model icon once read as `fa-venus`.
 */
const NF = {
	octCpu: 0xf4bc, // nf-oct-cpu
	mdDatabase: 0xf01bc, // nf-md-database
	mdFolder: 0xf024b, // nf-md-folder
	devGitBranch: 0xe725, // nf-dev-git_branch
	mdTools: 0xf1064, // nf-md-tools
	mdPulse: 0xf0430, // nf-md-pulse
	mdClock: 0xf0954, // nf-md-clock
	mdSigma: 0xf04a0, // nf-md-sigma
	powerline: 0xe0b0, // nf-pl-left_hard_divider: the block separator
} as const;
const glyph = (cp: number): string => String.fromCodePoint(cp);

/** Nerd Font glyphs and their plain-ASCII stand-ins. Empty string = no icon. */
export const ICONS: Record<"nerd" | "ascii", Icons> = {
	nerd: {
		model: glyph(NF.octCpu),
		ctx: glyph(NF.mdDatabase),
		dir: glyph(NF.mdFolder),
		git: glyph(NF.devGitBranch),
		tools: glyph(NF.mdTools),
		run: glyph(NF.mdPulse),
		up: glyph(NF.mdClock),
		toolCount: glyph(NF.mdTools),
		tok: glyph(NF.mdSigma),
	},
	ascii: { model: "", ctx: "ctx", dir: "", git: "git:", tools: "", run: "", up: "up", toolCount: "tools", tok: "tok" },
};

const BAR_CHARS: Record<"nerd" | "ascii", readonly [string, string]> = { nerd: ["█", "░"], ascii: ["#", "-"] };

/** `4.2s` under 10s, then `42s`, `3m 24s`, `2h 32m`, `1d 3h`. */
export function fmtDuration(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	if (total < 10) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
	if (total < 60) return `${total}s`;
	const m = Math.floor(total / 60);
	if (m < 60) return `${m}m ${total % 60}s`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ${m % 60}m`;
	return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Same buckets as pi's built-in footer: `999`, `1.2k`, `46k`, `3.9M`, `12M`. */
export function fmtTokens(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	if (n < 10_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	return `${Math.round(n / 1_000_000)}M`;
}

/** A `frac`-filled bar of `width` cells. Any non-zero fill shows at least one cell. */
export function bar(frac: number, width: number, icons: "nerd" | "ascii"): string {
	const [on, off] = BAR_CHARS[icons];
	const clamped = Math.max(0, Math.min(1, frac));
	const filled = clamped > 0 ? Math.max(1, Math.round(clamped * width)) : 0;
	return on.repeat(filled) + off.repeat(width - filled);
}

/** `theme.fg()` throws on tokens a custom theme lacks; fall back to `muted`. All tokens used here are schema-required on pi 1.7, so this is cross-version insurance for custom themes. */
export function safeFg(theme: Theme, token: ThemeColor, text: string): string {
	try {
		return theme.fg(token, text);
	} catch {
		return theme.fg("muted", text);
	}
}

/** A theme token's concrete colour, or `undefined` when the theme lacks the token. */
export function tokenColor(theme: Theme, token: ThemeToken): Color | undefined {
	try {
		return theme.colors[token];
	} catch {
		return undefined;
	}
}

// ── Segment model ────────────────────────────────────────────────────────────

/**
 * Drop order. Each row sheds its lowest-priority segment first (rightmost on ties); a fallback's shorter
 * form carries a lower priority, so it is shortened further before anything else goes.
 */
const PRI = {
	model: 100,
	ctx: 90,
	dir: 70,
	branch: 60,
	ctxMid: 50,
	ctxMin: 30,

	tools: 100,
	toolsCount: 50,

	head: 100,
	tpsStats: 54,
	cache: 50,
	tps: 46,
	turns: 40,
	sessAge: 30,
	sessTools: 20,
	sessTokens: 10,
	tpsAvg: 90,
} as const;

/** One visible element of a row. `fallback` yields a shorter form; `sticky` is never dropped. */
export interface Seg {
	text: string;
	w: number;
	pri: number;
	sticky?: boolean;
	/** Theme token this segment is drawn in. Under `style: "blocks"` it also tints the block's background, unless the block has a fixed colour of its own (the identity block). */
	tint?: ThemeColor;
	/** The block's background; set by `row1()`, read when separators are drawn. */
	bg?: Color;
	fallback?: () => Seg | undefined;
}

export function seg(text: string, pri: number, opts: Omit<Seg, "text" | "w" | "pri"> = {}): Seg {
	return { text, w: visibleWidth(text), pri, ...opts };
}

/** Between neighbouring segments: a string, or a function of the two (blocks draw separators from their backgrounds). */
export type Join = string | ((left: Seg, right: Seg) => string);

/**
 * Joins segments, dropping or shortening the lowest-priority non-sticky segment until the line and the
 * optional `tail` fit `width`. Ties drop the rightmost. Only sticky segments left → truncate.
 * Zero-width segments are dropped: they could only leave a stray separator behind.
 */
export function fit(segs: readonly Seg[], width: number, sep: Join = " ", tail?: (last: Seg) => string): string {
	const list = segs.filter((s) => s.w > 0);
	const between = (l: Seg[], i: number): string => (typeof sep === "function" ? sep(l[i - 1]!, l[i]!) : sep);
	const end = (l: Seg[]): string => (tail && l.length > 0 ? tail(l.at(-1)!) : "");
	const widthOf = (l: Seg[]): number =>
		l.reduce((a, s, i) => a + s.w + (i > 0 ? visibleWidth(between(l, i)) : 0), visibleWidth(end(l)));
	for (let guard = 0; guard < 64 && list.length > 0 && widthOf(list) > width; guard++) {
		let idx = -1;
		for (let i = 0; i < list.length; i++) {
			const s = list[i]!;
			if (s.sticky) continue;
			if (idx < 0 || s.pri <= list[idx]!.pri) idx = i;
		}
		if (idx < 0) break;
		const next = list[idx]!.fallback?.();
		if (next && next.w > 0) list[idx] = next;
		else list.splice(idx, 1);
	}
	if (list.length === 0) return "";
	const line = list.map((s, i) => (i > 0 ? between(list, i) : "") + s.text).join("");
	const full = `${line}${end(list)}`;
	return visibleWidth(full) <= width ? full : visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

/** One status line: its segments, what joins them, and (for blocks) how it ends. */
export interface Row {
	segs: readonly Seg[];
	sep: Join;
	/** Appended after the last segment when it fits: a block's closing separator. */
	tail?: (last: Seg) => string;
	/** A fixed prefix before the first segment: counted against the width, never dropped. Under `blocks`, rows 2 and 3 carry one cell so their icons line up with row 1's inside its first block. */
	lead?: string;
}

const plain = (segs: readonly Seg[], sep: string): Row => ({ segs, sep });

/** A fitted line with every attribute it opened closed; empty lines are dropped. */
const closed = (line: string): string[] => (line ? [`${line}\x1b[0m`] : []);

/** Fits each row to `width` less its `lead`, and drops empty lines (a lead alone never makes a row). */
export function renderRows(rows: readonly Row[], width: number): string[] {
	return rows.flatMap((r) => {
		const lead = r.lead ?? "";
		const body = fit(r.segs, Math.max(0, width - visibleWidth(lead)), r.sep, r.tail);
		return closed(body ? lead + body : "");
	});
}

// ── Speed tiers ──────────────────────────────────────────────────────────────

export interface Tier {
	id: string;
	label: string;
	from: number;
	/** Hex for dark backgrounds (bright variant). For `ultra` this is the 256-color fallback. */
	dark: string;
	/** Hex for light backgrounds (deep variant). For `ultra` this is the 256-color fallback. */
	light: string;
}

export const TIERS: readonly Tier[] = [
	{ id: "slow", label: "Slow", from: 0, dark: "#ff6b57", light: "#d8482f" },
	{ id: "moderate", label: "Moderate", from: 40, dark: "#f5b944", light: "#b6791a" },
	{ id: "smooth", label: "Smooth", from: 70, dark: "#3ecf8e", light: "#0f9d6c" },
	{ id: "brisk", label: "Brisk", from: 150, dark: "#2dd4bf", light: "#087d74" },
	{ id: "fast", label: "Fast", from: 200, dark: "#38bdf8", light: "#0875a8" },
	{ id: "rapid", label: "Rapid", from: 300, dark: "#6d9fff", light: "#405fd0" },
	{ id: "veryFast", label: "Very fast", from: 500, dark: "#9b8cff", light: "#6249c6" },
	{ id: "extreme", label: "Extreme", from: 800, dark: "#bb86fc", light: "#8042bd" },
	{ id: "hyper", label: "Hyper", from: 1000, dark: "#d88cff", light: "#9638a8" },
	{ id: "ultra", label: "Ultra", from: 2000, dark: "#a78bfa", light: "#6746d2" },
];

const ULTRA_STOPS: Record<ThemeAppearance, readonly [string, string, string]> = {
	dark: ["#60a5fa", "#a78bfa", "#c084fc"],
	light: ["#3156cb", "#6746d2", "#9139bf"],
};

/** Closes a foreground colour only, unlike `\x1b[0m`, so tier colours compose inside a block or a bold span. */
const FG_END = "\x1b[39m";

/** The tier whose range contains `tps`; non-finite input reads as the slowest tier. */
export function tierOf(tps: number): Tier {
	let found = TIERS[0]!;
	if (!Number.isFinite(tps)) return found;
	for (const t of TIERS) {
		if (tps < t.from) break;
		found = t;
	}
	return found;
}

const sgrCache = new Map<string, string>();

/** Opening SGR for a tier in the theme's appearance and color mode (cached per `(tier, appearance, mode)`). */
export function tierAnsi(tier: Tier, theme: Theme): string {
	const appearance = theme.appearance;
	const mode = theme.getColorMode();
	const key = `${tier.id}|${appearance}|${mode}`;
	let sgr = sgrCache.get(key);
	if (!sgr) {
		sgr = foregroundAnsi(parseColor(appearance === "light" ? tier.light : tier.dark), mode);
		sgrCache.set(key, sgr);
	}
	return sgr;
}

const stopsCache = new Map<ThemeAppearance, Color[]>();
function ultraStops(appearance: ThemeAppearance): Color[] {
	let stops = stopsCache.get(appearance);
	if (!stops) {
		stops = ULTRA_STOPS[appearance].map((h) => parseColor(h));
		stopsCache.set(appearance, stops);
	}
	return stops;
}

/** Per-character three-stop gradient in OKLCH (truecolor only; callers fall back to `tierAnsi` otherwise). */
export function gradient(text: string, appearance: ThemeAppearance): string {
	const [a, b, c] = ultraStops(appearance);
	const chars = [...text];
	const n = chars.length;
	if (n === 0) return "";
	if (n === 1) return `${foregroundAnsi(b, "truecolor")}${text}${FG_END}`;
	let out = "";
	for (let i = 0; i < n; i++) {
		const t = i / (n - 1);
		const color = t < 0.5 ? mixColors(a, b, t * 2, "oklch") : mixColors(b, c, (t - 0.5) * 2, "oklch");
		out += `${foregroundAnsi(color, "truecolor")}${chars[i]}`;
	}
	return out + FG_END;
}

/** Colors `text` by speed: flat tier color, or the ultra gradient when the terminal is truecolor. Empty text → empty string. */
export function paintTps(text: string, tps: number, theme: Theme): string {
	if (text === "") return "";
	const tier = tierOf(tps);
	if (tier.id === "ultra" && theme.getColorMode() === "truecolor") return gradient(text, theme.appearance);
	return `${tierAnsi(tier, theme)}${text}${FG_END}`;
}

/** `< 10` keeps one decimal; otherwise a rounded integer. */
export function fmtTps(v: number): string {
	return v < 10 ? v.toFixed(1) : String(Math.round(v));
}

/** A colored tps number, with the `✦` marker on the ultra tier. */
export function tpsNum(v: number, theme: Theme): string {
	return paintTps(`${fmtTps(v)}${tierOf(v).id === "ultra" ? "✦" : ""}`, v, theme);
}

// ── TPS rendering ────────────────────────────────────────────────────────────────────

const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;
const HBLOCKS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const; // index + 1 = filled eighths

let sparkMemo = { key: "", out: "" };

/** Last `len` values, min–max normalized to 8 block heights, right-aligned with dim dots; each bar colored by its own speed. */
export function sparkline(values: readonly number[], len: number, theme: Theme): string {
	if (values.length === 0) return "";
	const key = `${values.join(",")}|${len}|${theme.appearance}|${theme.getColorMode()}|${theme.getFgAnsi("dim")}`;
	if (sparkMemo.key === key) return sparkMemo.out;
	const vals = values.slice(-len);
	let min = Infinity;
	let max = -Infinity;
	for (const v of vals) {
		if (v < min) min = v;
		if (v > max) max = v;
	}
	const range = max - min;
	let out = theme.fg("dim", "·".repeat(len - vals.length));
	for (const v of vals) {
		const level = range < 1e-6 ? (max > 0 ? 3 : 0) : Math.min(7, Math.max(0, Math.round(((v - min) / range) * 7)));
		out += paintTps(BLOCKS[level]!, v, theme);
	}
	sparkMemo = { key, out };
	return out;
}

/** Horizontal sub-cell gauge: `▕███▋····▏`, scaled to `max(peak, 40)`, fill colored by speed. */
export function gauge(tps: number, len: number, peak: number, theme: Theme): string {
	const frac = Math.max(0, Math.min(1, tps / Math.max(peak, 40)));
	const eighths = Math.round(frac * len * 8);
	const full = Math.floor(eighths / 8);
	let fill = "█".repeat(full);
	if (full < len && eighths % 8 > 0) fill += HBLOCKS[(eighths % 8) - 1]!;
	const track = "·".repeat(Math.max(0, len - visibleWidth(fill)));
	return `${theme.fg("dim", "▕")}${paintTps(fill, tps, theme)}${theme.fg("dim", `${track}▏`)}`;
}

// ── TPS sampler ──────────────────────────────────────────────────────────────

export function tokEst(chars: number): number {
	return Math.ceil(chars / 4);
}

export interface TpsStats {
	avg: number;
	mu: number;
	p95: number;
}

/**
 * Measures generation speed per assistant message, from the first delta (TTFT excluded).
 * `win` feeds the 60s rolling average, `all` the session mean and p95, `spark` the sparkline.
 */
export class Tps {
	readonly win: { v: number; t: number }[] = [];
	readonly all: number[] = [];
	readonly spark: number[] = [];
	peak = 0;
	streaming = false;
	private firstMs = 0;
	private chars = 0;
	/** Samples ever recorded. `all` stops growing at `allLen`, so its length cannot date the p95 cache. */
	private recorded = 0;
	private sorted: number[] = [];
	private sortedAt = -1;

	// Explicit fields, not parameter properties: `erasableSyntaxOnly` (and Node's type stripping) reject them.
	readonly sparkLen: number;
	readonly winLen: number;
	readonly allLen: number;

	constructor(sparkLen: number, winLen = 60, allLen = 500) {
		this.sparkLen = sparkLen;
		this.winLen = winLen;
		this.allLen = allLen;
	}

	reset(): void {
		this.win.length = 0;
		this.all.length = 0;
		this.spark.length = 0;
		this.peak = 0;
		this.streaming = false;
		this.firstMs = 0;
		this.chars = 0;
		this.recorded = 0;
		this.sorted = [];
		this.sortedAt = -1;
	}

	start(): void {
		this.streaming = true;
		this.firstMs = 0;
		this.chars = 0;
	}

	/** Streaming stopped without a `message_end` (Esc / error). */
	abort(): void {
		this.streaming = false;
	}

	delta(chars: number, now: number): void {
		if (!this.streaming) return;
		if (this.firstMs === 0) this.firstMs = now;
		this.chars += chars;
	}

	/** Current speed while streaming; `null` until the first delta plus 300ms, or when not streaming. */
	live(now: number): number | null {
		if (!this.streaming || this.firstMs === 0 || now - this.firstMs < 300) return null;
		return tokEst(this.chars) / ((now - this.firstMs) / 1000);
	}

	/** Records one sample and returns it; `undefined` when nothing is streaming (so a repeated or post-abort `end()` never double-records) or the message is not measurable. */
	end(output: number | undefined, now: number): number | undefined {
		if (!this.streaming) return undefined;
		this.streaming = false;
		if (this.firstMs === 0) return undefined;
		const tokens = output !== undefined && output > 0 ? output : tokEst(this.chars);
		const elapsed = (now - this.firstMs) / 1000;
		if (elapsed < 0.1 || tokens === 0) return undefined;
		const v = tokens / elapsed;
		this.win.push({ v, t: now });
		if (this.win.length > this.winLen) this.win.shift();
		this.all.push(v);
		if (this.all.length > this.allLen) this.all.shift();
		this.spark.push(v);
		if (this.spark.length > this.sparkLen) this.spark.shift();
		if (v > this.peak) this.peak = v;
		this.recorded++;
		return v;
	}

	/** `avg` over the 60 s window, `mu` and `p95` (nearest-rank) over all samples; zeros when empty. */
	stats(now: number): TpsStats {
		let sum = 0;
		let n = 0;
		for (const s of this.win) {
			if (s.t >= now - 60_000) {
				sum += s.v;
				n++;
			}
		}
		// The footer renders every frame; the order statistics only change when a sample is recorded.
		if (this.sortedAt !== this.recorded) {
			this.sorted = [...this.all].sort((a, b) => a - b);
			this.sortedAt = this.recorded;
		}
		const mu = this.sorted.length === 0 ? 0 : this.sorted.reduce((a, b) => a + b, 0) / this.sorted.length;
		const p95 = this.sorted.length === 0 ? 0 : this.sorted[Math.ceil(this.sorted.length * 0.95) - 1]!;
		return { avg: n === 0 ? 0 : sum / n, mu, p95 };
	}
}

// ── Row 2: this run's tools ──────────────────────────────────────────────────

export interface ToolState {
	/** Running tools by call id, in start order. */
	running: Map<string, { name: string; startMs: number }>;
	/** Finished calls keyed by `✓name` / `✗name`, in first-seen order. */
	done: Map<string, { name: string; failed: boolean; n: number }>;
}

export function newToolState(): ToolState {
	return { running: new Map(), done: new Map() };
}

/**
 * `󱁤  ✓ bash ×2 · ◐ read 3s` as one segment. Running tools are always listed; finished groups fill the
 * remaining `maxGroups` slots, and the rest fold into `+N`. Fallback `󱁤 N`; `undefined` when nothing ran.
 */
export function toolSeg(t: ToolState, maxGroups: number, icons: Icons, theme: Theme, now: number): Seg | undefined {
	let total = 0;
	const done: { text: string; n: number }[] = [];
	for (const g of t.done.values()) {
		const mark = theme.fg(g.failed ? "error" : "success", g.failed ? "✗" : "✓");
		done.push({ text: `${mark} ${theme.fg("text", g.name)}${theme.fg("dim", ` ×${g.n}`)}`, n: g.n });
		total += g.n;
	}
	const running: string[] = [];
	for (const r of t.running.values()) {
		running.push(
			`${theme.fg("warning", "◐")} ${theme.fg("text", r.name)} ${theme.fg("dim", fmtDuration(now - r.startMs))}`,
		);
		total++;
	}
	if (done.length + running.length === 0) return undefined;
	const shown = done.slice(0, Math.max(0, maxGroups - running.length));
	const folded = done.slice(shown.length).reduce((a, g) => a + g.n, 0);
	const parts = [...shown.map((g) => g.text), ...running];
	if (folded > 0) parts.push(theme.fg("dim", `+${folded}`));
	const head = icons.tools ? `${theme.fg("muted", icons.tools)}  ` : "";
	const count = plainCount(icons.toolCount, total, theme);
	return seg(`${head}${parts.join(theme.fg("dim", " · "))}`, PRI.tools, {
		fallback: () => seg(count, PRI.toolsCount),
	});
}

function plainCount(icon: string, total: number, theme: Theme): string {
	const count = theme.fg("text", String(total));
	return icon ? `${theme.fg("muted", icon)} ${count}` : count;
}

// ── Session statistics ───────────────────────────────────────────────────────

interface UsageLike {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
}

/** Structural subset of pi's `SessionEntry`, so tests can pass plain objects. */
export interface EntryLike {
	type: string;
	usage?: UsageLike;
	message?: { role?: string; usage?: UsageLike };
}

export interface SessStats {
	startMs: number | null;
	toolCalls: number;
	tokens: number;
	/** Last assistant message's `cacheRead / (input + cacheRead + cacheWrite)` in percent. */
	cacheHit: number | null;
}

const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const usageTotal = (u: UsageLike | undefined): number =>
	u ? finite(u.input) + finite(u.output) + finite(u.cacheRead) + finite(u.cacheWrite) : 0;

/** Same accounting as pi's built-in footer: every entry kind that carries `usage` contributes. */
export function sessionStats(entries: readonly EntryLike[], timestamp: string | undefined, now: number): SessStats {
	let toolCalls = 0;
	let tokens = 0;
	let cacheHit: number | null = null;
	for (const e of entries) {
		if (e.type === "usage" || e.type === "compaction" || e.type === "branch_summary") {
			tokens += usageTotal(e.usage);
		} else if (e.type === "message" && e.message) {
			const u = e.message.usage;
			if (e.message.role === "assistant") {
				tokens += usageTotal(u);
				const prompt = finite(u?.input) + finite(u?.cacheRead) + finite(u?.cacheWrite);
				cacheHit = prompt > 0 ? (finite(u?.cacheRead) / prompt) * 100 : null;
			} else if (e.message.role === "toolResult") {
				toolCalls++;
				tokens += usageTotal(u);
			}
		}
	}
	const ms = timestamp ? Date.parse(timestamp) : Number.NaN;
	return { startMs: Number.isFinite(ms) && ms <= now + 60_000 ? ms : null, toolCalls, tokens, cacheHit };
}

// ── Thinking level ───────────────────────────────────────────────────────────

export type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** pi's thinking levels, lowest first. */
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly ThinkingLevel[];

/** Fails to compile when pi gains a level this file does not know about. */
export type AllLevelsListed = [Exclude<ThinkingLevel, (typeof LEVELS)[number]>] extends [never] ? true : never;

/** The reasoning fields `ctx.model` carries; a structural subset, so tests can pass plain objects. */
export interface ReasoningCapable {
	reasoning?: boolean;
	thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
}

/**
 * The highest thinking level a model supports, or `undefined` when it does not reason. Mirrors pi's own
 * `getSupportedThinkingLevels()`: `xhigh` and `max` need an explicit mapping, and a `null` mapping opts a
 * level out. Kept here so the extension keeps pi-tui as its only runtime import.
 */
export function topThinkingLevel(model: ReasoningCapable | undefined): ThinkingLevel | undefined {
	if (!model?.reasoning) return undefined;
	let top: ThinkingLevel = "off";
	for (const level of LEVELS) {
		const mapped = model.thinkingLevelMap?.[level];
		if (mapped !== null && ((level !== "xhigh" && level !== "max") || mapped !== undefined)) top = level;
	}
	return top;
}

/** The identity block's fixed background: a dark slate that anchors the row, apart from the tinted blocks after it. Light themes get the same hue lifted. */
const MODEL_BG: Record<ThemeAppearance, Color> = { dark: parseColor("#283447"), light: parseColor("#d0d8e5") };

/** The top level's rainbow, sampled per character; deeper hues on light backgrounds. */
const RAINBOW: Record<ThemeAppearance, readonly Color[]> = {
	dark: ["#c084fc", "#f472b6", "#fb923c", "#facc15", "#4ade80", "#22d3ee", "#60a5fa"].map(parseColor),
	light: ["#7c3aed", "#db2777", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#2563eb"].map(parseColor),
};

/** `text` with each character taking the nearest rainbow stop, so `(max)` reads as five distinct hues. */
export function rainbow(text: string, theme: Theme, brush: Brush): string {
	const stops = RAINBOW[theme.appearance];
	const chars = [...text];
	return chars
		.map((c, i) => brush.color(stops[Math.round((i * (stops.length - 1)) / Math.max(1, chars.length - 1))]!, c))
		.join("");
}

// ── Git working tree ─────────────────────────────────────────────────────────

/**
 * The working tree against HEAD: lines added and deleted — staged and unstaged together, `null` when git could
 * not count them — and the untracked entries as `git status` lists them (a directory is one entry).
 */
export interface GitStatus {
	added: number | null;
	deleted: number | null;
	untracked: number;
}

/** Runs git with `args` in `cwd`; `null` on any failure (not a repository, git missing). Substitutable so tests can script it. */
export type GitRunner = (args: string[], cwd: string) => Promise<string | null>;

/** How often the footer re-reads the working tree, so edits made outside pi show up without a run. */
export const GIT_POLL_MS = 5000;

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
 * the untracked entries from `ls-files` (over the whole repository: without `:/` it stops at `cwd`) — and a HEAD
 * that cannot be diffed (a repository without commits) falls back to the empty tree.
 */
export async function readGitStatus(run: GitRunner, cwd: string): Promise<GitStatus> {
	const [head, others] = await Promise.all([
		run(["diff", "--numstat", "HEAD"], cwd),
		run(["ls-files", "--others", "--exclude-standard", "--directory", "--", ":/"], cwd),
	]);
	const numstat = head ?? (await run(["diff", "--numstat", EMPTY_TREE], cwd));
	return {
		...(numstat === null ? { added: null, deleted: null } : parseNumstat(numstat)),
		untracked: countUntracked(others ?? ""),
	};
}

const SYSTEM_GIT: GitRunner = (args, cwd) =>
	new Promise((resolve) => {
		// `--no-optional-locks`: never write the index, so a read cannot hold up a git command of the user's.
		execFile(
			"git",
			["--no-optional-locks", ...args],
			{ cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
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
	/** Outside a repository: the old status goes. */
	clear(): void;
}

/**
 * The working-tree read behind the branch name. A render only ever sees `for()`: the last read that landed, for
 * the directory it was taken in. `stop()` bumps a generation, so a read still in flight is recognised as stale
 * when it lands — whether or not a new footer has started reading again meanwhile.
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
	return {
		refresh,
		stop: () => {
			gen++;
			queued = undefined;
		},
		for: (key) => (current?.key === key ? current.status : null),
		clear: () => {
			current = undefined;
		},
	};
}

// ── Row 1 ────────────────────────────────────────────────────────────────────

/**
 * How row 1 colours the pieces of a segment. A plain brush sets the foreground only. A block's brush also
 * carries the block's background on every piece it paints (the way pi-statusline styles its parts), so
 * no piece can punch a hole in the block.
 */
export interface Brush {
	/** `text` in a theme token's colour; `muted` when the theme lacks the token. */
	fg(token: ThemeColor, text: string): string;
	/** `text` in any colour: the rainbow. */
	color(color: Color, text: string): string;
	/** The thinking level in the theme's own level colour. */
	level(level: ThinkingLevel, text: string): string;
	bold(text: string): string;
}

/** Foreground colours only. */
export function plainBrush(theme: Theme): Brush {
	return {
		fg: (token, text) => safeFg(theme, token, text),
		color: (color, text) => `${foregroundAnsi(color, theme.getColorMode())}${text}${FG_END}`,
		level: (level, text) => theme.getThinkingBorderColor(level)(text),
		bold: (text) => theme.bold(text),
	};
}

/** Every piece carries `bg`. The level colour reopens it around the theme's own colorizer, so the level → token map is not duplicated here. */
function blockBrush(theme: Theme, bg: Color): Brush {
	return {
		fg: (token, text) => {
			try {
				return theme.style(text, { fg: token, bg });
			} catch {
				return theme.style(text, { fg: theme.colors.muted, bg });
			}
		},
		color: (color, text) => theme.style(text, { fg: color, bg }),
		level: (level, text) => `${backgroundAnsi(bg, theme.getColorMode())}${theme.getThinkingBorderColor(level)(text)}`,
		bold: (text) => theme.bold(text),
	};
}

/** A block background for `fg`: its hue with 30 % of its chroma, at the surface's lightness shifted by `lift` (OKLCH). */
export function tonal(fg: Color, surface: Color, lift: number): Color {
	const s = colorToOklch(surface);
	const f = colorToOklch(fg);
	return { kind: "oklch", l: s.l + lift, c: Math.min(f.c * 0.3, 0.05), h: f.h };
}

/** The powerline separator: coloured as the block it leaves, on the block it enters (or the terminal). */
function powerline(theme: Theme, fg: Color, bg?: Color): string {
	return theme.style(glyph(NF.powerline), { fg, ...(bg ? { bg } : {}) });
}

/** One segment's painter and constructor: a brush under the segment's tint, and the block's padding when it has one. */
interface Piece {
	brush: Brush;
	make(text: string, pri: number, opts?: Omit<Seg, "text" | "w" | "pri" | "tint" | "bg">): Seg;
}

// ── Rows 1 and 3 ─────────────────────────────────────────────────────────────

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export interface RunState {
	status: "idle" | "running" | "done" | "cancelled" | "failed";
	startMs: number;
	endMs: number;
	turns: number;
}

export function newRun(): RunState {
	return { status: "idle", startMs: 0, endMs: 0, turns: 0 };
}

/** Everything row 3 needs from the sampler for one render. */
export interface TpsView {
	/** A message is streaming (spinner shown; `--` until the first delta arrives). */
	streaming: boolean;
	live: number | null;
	spark: readonly number[];
	avg: number;
	mu: number;
	p95: number;
	peak: number;
}

/** `󰆼 █░░░░░░░░░ 13.8%` → `󰆼 █░░░░ 14%` → `󰆼 14%`; icon, bar and percent share the threshold color (dim when unknown). */
function ctxSeg(pct: number | null, cfg: Config, icon: string, piece: (tint: ThemeColor) => Piece): Seg {
	const token: ThemeColor =
		pct === null ? "dim" : pct >= cfg.context.danger ? "error" : pct >= cfg.context.warn ? "warning" : "accent";
	const p = piece(token);
	const { brush } = p;
	// A piece's trailing space is part of the piece, so it shares the block's background.
	const prefix = icon ? brush.fg(token, `${icon} `) : "";
	if (pct === null) return p.make(`${prefix}${brush.fg(token, `${"─".repeat(cfg.context.barWidth)} ?`)}`, PRI.ctx);
	const rounded = `${Math.round(pct)}%`;
	const min = p.make(`${prefix}${brush.fg(token, rounded)}`, PRI.ctxMin);
	const mid = p.make(
		`${prefix}${brush.fg(token, `${bar(pct / 100, 5, cfg.icons)} `)}${brush.fg(token, rounded)}`,
		PRI.ctxMid,
		{ fallback: () => min },
	);
	return p.make(
		`${prefix}${brush.fg(token, `${bar(pct / 100, cfg.context.barWidth, cfg.icons)} `)}${brush.fg(token, `${pct.toFixed(1)}%`)}`,
		PRI.ctx,
		{ fallback: () => mid },
	);
}

/**
 * Identity row: model (+thinking level), context bar, directory, git branch and its working-tree status.
 * `top` marks the model's highest thinking level. Under `style: "blocks"` each segment sits on a block — tinted
 * from its token, the identity block on its fixed slate — and powerline separators join them; the first block's
 * padding is the column the rows below lead with (`Row.lead`). `ascii` icons and themes without the surface
 * colour render plain.
 */
export function row1(
	d: {
		model: string;
		thinking: ThinkingLevel | undefined;
		top: boolean;
		pct: number | null;
		cwd: string;
		home: string;
		branch: string | null;
		status?: GitStatus | null;
	},
	cfg: Config,
	theme: Theme,
): Row {
	const icons = ICONS[cfg.icons];
	const surface = cfg.style === "blocks" && cfg.icons !== "ascii" ? tokenColor(theme, "toolPendingBg") : undefined;
	const lift = theme.appearance === "dark" ? 0.035 : -0.035;
	const piece = (tint: ThemeColor, own?: Color): Piece => {
		const fg = surface ? tokenColor(theme, tint) : undefined;
		// A block's background: its own fixed colour when it has one, else a tint of the surface.
		const bg = surface ? (own ?? (fg ? tonal(fg, surface, lift) : undefined)) : undefined;
		const brush = bg ? blockBrush(theme, bg) : plainBrush(theme);
		const pad = bg ? theme.style(" ", { bg }) : "";
		const make = (text: string, pri: number, opts: Omit<Seg, "text" | "w" | "pri" | "tint" | "bg"> = {}): Seg =>
			seg(`${pad}${text}${pad}`, pri, { tint, ...(bg ? { bg } : {}), ...opts });
		return { brush, make };
	};
	const model = piece("text", MODEL_BG[theme.appearance]);
	const level = d.thinking
		? d.top
			? model.brush.bold(rainbow(`(${d.thinking})`, theme, model.brush))
			: model.brush.level(d.thinking, `(${d.thinking})`)
		: "";
	// Two cells between the identity icon and the name: bold text reads cramped against the glyph at one.
	const modelIcon = icons.model ? model.brush.fg("muted", `${icons.model}  `) : "";
	// Drawn in `text` on the fixed slate, so the identity block stays neutral and distinct from the context block's accent tint.
	const segs = [
		model.make(`${modelIcon}${model.brush.bold(model.brush.fg("text", d.model))}${level}`, PRI.model, {
			sticky: true,
		}),
	];
	segs.push(ctxSeg(d.pct, cfg, icons.ctx, piece));
	const dir = piece("mdLink");
	const name = d.cwd === d.home ? "~" : basename(d.cwd);
	segs.push(
		dir.make(
			icons.dir
				? `${dir.brush.fg("mdLink", `${icons.dir} `)}${dir.brush.fg("mdLink", name)}`
				: dir.brush.fg("mdLink", name),
			PRI.dir,
		),
	);
	const git = d.branch === "detached" ? piece("warning") : d.branch ? piece("bashMode") : undefined;
	if (git && d.branch) {
		const name =
			d.branch === "detached"
				? git.brush.fg("warning", "⚠ detached")
				: `${icons.git ? git.brush.fg("bashMode", `${icons.git} `) : ""}${git.brush.fg("bashMode", d.branch)}`;
		const status = gitStatusText(d.status, git.brush);
		// Under a narrow width the status goes first; the bare name survives one step longer, then the block.
		segs.push(git.make(`${name}${status}`, PRI.branch, status ? { fallback: () => git.make(name, PRI.branch) } : {}));
	}
	if (!surface) return plain(segs, " ");
	return {
		segs,
		sep: (l, r) => (l.bg && r.bg ? powerline(theme, l.bg, r.bg) : " "),
		tail: (last) => (last.bg ? powerline(theme, last.bg) : ""),
	};
}

/**
 * The working tree after a branch name: ` (+8 -8·?1)`, each count in a theme colour — additions `success`, deletions
 * `error`, untracked `warning` — with the punctuation dim. Zero and unknown counts are left out; a clean tree is "".
 */
export function gitStatusText(s: GitStatus | null | undefined, brush: Brush): string {
	if (!s) return "";
	const dim = (t: string): string => brush.fg("dim", t);
	const lines = [
		s.added ? brush.fg("success", `+${s.added}`) : "",
		s.deleted ? brush.fg("error", `-${s.deleted}`) : "",
	]
		.filter(Boolean)
		.join(dim(" "));
	const untracked = s.untracked ? brush.fg("warning", `?${s.untracked}`) : "";
	if (!lines && !untracked) return "";
	return `${dim(" (")}${lines}${lines && untracked ? dim("·") : ""}${untracked}${dim(")")}`;
}

/** Tools: a single segment that folds to `N tools` and then hides. */
export function row2(t: ToolState, cfg: Config, theme: Theme, now: number): Seg[] {
	const s = toolSeg(t, cfg.tools.maxGroups, ICONS[cfg.icons], theme, now);
	return s ? [s] : [];
}

/** TPS segment: live `⠹ ▕███···▏ 47 tps` (`-- tps` before the first token), or sparkline + avg · μ · p95 with the spec's drop chain. */
export function tpsSeg(v: TpsView | null, cfg: Config, theme: Theme, spin: number): Seg | undefined {
	if (!v) return undefined;
	const unit = theme.fg("dim", "tps");
	if (v.streaming) {
		const s = theme.fg("accent", SPIN[spin % SPIN.length]!);
		// Before the first delta there is no rate yet: show `--` over an empty gauge instead of a red `0 tps`.
		const num = `${v.live === null ? theme.fg("dim", "--") : tpsNum(v.live, theme)} ${unit}`;
		return seg(`${s} ${gauge(v.live ?? 0, cfg.tps.gauge, v.peak, theme)} ${num}`, PRI.tps, {
			fallback: () => seg(`${s} ${num}`, PRI.tpsStats),
		});
	}
	if (v.avg <= 0 && v.mu <= 0) return undefined;
	const sep = theme.fg("dim", " · ");
	const stats = `${theme.fg("dim", "μ ")}${tpsNum(v.mu, theme)}${sep}${theme.fg("dim", "p95 ")}${tpsNum(v.p95, theme)}`;
	const spark = sparkline(v.spark, cfg.tps.sparkline, theme);
	// Once the 60 s window has drained there is no current speed worth quoting: sparkline + all-time stats only.
	if (v.avg <= 0) return seg(`${spark} ${stats}`, PRI.tps, { fallback: () => seg(stats, PRI.tpsStats) });
	const plainTps = `${tpsNum(v.avg, theme)} ${unit}`;
	const mid = `${plainTps}${sep}${stats}`;
	return seg(`${spark} ${mid}`, PRI.tps, {
		fallback: () => seg(mid, PRI.tpsStats, { fallback: () => seg(plainTps, PRI.tpsAvg) }),
	});
}

/** Runtime: status + elapsed, cache hit, turns, session duration, session tools, session tokens, tps. */
export function row3(
	d: { run: RunState; cacheHit: number | null; sess: SessStats | null; tps: TpsView | null },
	cfg: Config,
	theme: Theme,
	now: number,
	spin: number,
): Seg[] {
	const icons = ICONS[cfg.icons];
	const out: Seg[] = [];
	let head = icons.run ? theme.fg("accent", icons.run) : "";
	const r = d.run;
	if (r.status !== "idle") {
		const mark =
			r.status === "running"
				? theme.fg("warning", "◐")
				: r.status === "done"
					? theme.fg("success", "✓")
					: theme.fg("error", "✗");
		head += `${head ? "  " : ""}${mark} ${theme.fg("text", fmtDuration((r.status === "running" ? now : r.endMs) - r.startMs))}`;
	}
	if (head) out.push(seg(head, PRI.head, { sticky: true }));
	if (d.cacheHit !== null) {
		const pct = Math.round(d.cacheHit);
		const token: ThemeColor = pct >= cfg.cache.good ? "success" : pct >= cfg.cache.ok ? "warning" : "error";
		out.push(seg(`${theme.fg("muted", "cache ")}${safeFg(theme, token, `${pct}%`)}`, PRI.cache));
	}
	if (r.turns > 0) out.push(seg(`${theme.fg("muted", "turns ")}${theme.fg("text", String(r.turns))}`, PRI.turns));
	const s = d.sess;
	if (s?.startMs != null)
		out.push(seg(theme.fg("dim", `${icons.up ? `${icons.up} ` : ""}${fmtDuration(now - s.startMs)}`), PRI.sessAge));
	if (s && s.toolCalls > 0)
		out.push(seg(`${theme.fg("accent", icons.toolCount)} ${theme.fg("text", String(s.toolCalls))}`, PRI.sessTools));
	if (s && s.tokens > 0)
		out.push(seg(theme.fg("success", `${icons.tok ? `${icons.tok} ` : ""}${fmtTokens(s.tokens)}`), PRI.sessTokens));
	const t = tpsSeg(d.tps, cfg, theme, spin);
	if (t) out.push(t);
	return out;
}

// ── /prism overlay ───────────────────────────────────────────────────────

/** Sample speed shown per tier in the `/prism` card: the tier's lower bound (Slow uses 20 because `fmtTps(0)` would read `0.0`). */
const TIER_SAMPLES = [20, 40, 70, 150, 200, 300, 500, 800, 1000, 2000] as const;

/** Read-only info card shown through `ctx.ui.custom(…, { overlay: true })`; any key closes it. */
export class PrismCard implements Component, Focusable {
	readonly width = 46;
	focused = false;

	// Explicit fields, not parameter properties: `erasableSyntaxOnly` (and Node's type stripping) reject them.
	private readonly cfg: Config;
	private readonly theme: Theme;
	private readonly nowLine: string;
	private readonly done: () => void;

	constructor(cfg: Config, theme: Theme, nowLine: string, done: () => void) {
		this.cfg = cfg;
		this.theme = theme;
		this.nowLine = nowLine;
		this.done = done;
	}

	handleInput(_data: string): void {
		this.done();
	}

	/** Nothing is cached between renders; pi invalidates every open overlay on resize and theme change. */
	invalidate(): void {}

	render(_width: number): readonly string[] {
		const th = this.theme;
		const inner = this.width - 2;
		// Pads to the frame, or truncates with an ellipsis when a value outgrows it.
		const frame = (s: string): string => {
			const room = inner - visibleWidth(s);
			const body = room >= 0 ? s + " ".repeat(room) : truncateToWidth(s, inner, "…");
			return `${th.fg("borderMuted", "│")}${body}${th.fg("borderMuted", "│")}`;
		};
		const label = (name: string, rest: string) => frame(` ${th.fg("muted", name.padEnd(8))}${rest}`);
		const onOff = (b: boolean) => th.fg(b ? "success" : "error", b ? "on" : "off");
		const lines = [
			th.fg("borderMuted", `╭${"─".repeat(inner)}╮`),
			frame(` ${th.fg("accent", th.bold("prism"))}`),
			frame(""),
			label(
				"enabled",
				`${onOff(this.cfg.enabled)}      ${th.fg("muted", "icons")} ${this.cfg.icons} · ${this.cfg.style}`,
			),
			label(
				"context",
				`warn ${this.cfg.context.warn} · danger ${this.cfg.context.danger} · bar ${this.cfg.context.barWidth}`,
			),
			label("cache", `good ${this.cfg.cache.good} · ok ${this.cfg.cache.ok}`),
			label("tools", `maxGroups ${this.cfg.tools.maxGroups}`),
			label(
				"tps",
				`${onOff(this.cfg.tps.enabled)} · sparkline ${this.cfg.tps.sparkline} · gauge ${this.cfg.tps.gauge}`,
			),
			frame(""),
			frame(` ${th.fg("muted", "Speed tiers")}`),
		];
		for (const [i, t] of TIERS.entries()) {
			const next = TIERS[i + 1];
			const range = next ? `${t.from}–${next.from - 1}` : `≥ ${t.from}`;
			const v = TIER_SAMPLES[i]!;
			lines.push(
				frame(
					` ${paintTps("██", v, th)} ${th.fg("text", t.label.padEnd(10))}${th.fg("muted", range.padEnd(10))}${tpsNum(v, th)}`,
				),
			);
		}
		lines.push(frame(` ${th.fg("muted", "now")}     ${this.nowLine}`));
		lines.push(frame(` ${th.fg("dim", "any key to close")}`));
		lines.push(th.fg("borderMuted", `╰${"─".repeat(inner)}╯`));
		return lines;
	}
}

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

/** Names come from tool authors (MCP servers included) and model definitions: strip control and format characters (bidi overrides, zero-width) so one cannot break the single-line layout. */
export const cleanName = (name: string): string => name.replace(/\p{Cc}|\p{Cf}/gu, "");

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
