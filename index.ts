import type { ExtensionAPI, ExtensionContext, ReadonlyFooterDataProvider, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import { foregroundAnsi, mixColors, parseColor, truncateToWidth, visibleWidth, type Color } from "@earendil-works/pi-tui";
import { basename } from "node:path";
import { homedir } from "node:os";

// pi-prism-status-bar — three-row status bar with a ten-tier tps meter for the pi coding agent.
// Pure functions are exported for `node --test`; the default export wires them into pi.

export const PRISM_VERSION = "0.1.0";

// ── Config ────────────────────────────────────────────────────────────────────

export interface Config {
	enabled: boolean;
	icons: "nerd" | "ascii";
	context: { warn: number; danger: number; barWidth: number };
	cache: { good: number; ok: number };
	tools: { maxGroups: number };
	tps: { enabled: boolean; sparkline: number; gauge: number };
}

export const DEFAULTS: Config = {
	enabled: true,
	icons: "nerd",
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
	if (raw !== undefined) warnings.push(`piPrism.${path}: expected an integer ${lo}–${hi}, got ${show(raw)}; using ${def}`);
	return def;
}

function bool(raw: unknown, path: string, def: boolean, warnings: Warnings): boolean {
	if (typeof raw === "boolean") return raw;
	if (raw !== undefined) warnings.push(`${path}: expected a boolean, got ${show(raw)}; using ${def}`);
	return def;
}

/** Validates the `piPrism` settings namespace. Unknown keys are ignored; invalid values fall back to defaults with a warning. */
export function loadConfig(raw: unknown): { cfg: Config; warnings: Warnings } {
	const warnings: Warnings = [];
	const r = obj(raw, "piPrism", warnings);
	const context = obj(r.context, "piPrism.context", warnings);
	const cache = obj(r.cache, "piPrism.cache", warnings);
	const tools = obj(r.tools, "piPrism.tools", warnings);
	const tps = obj(r.tps, "piPrism.tps", warnings);
	let icons: Config["icons"] = DEFAULTS.icons;
	if (r.icons === "nerd" || r.icons === "ascii") icons = r.icons;
	else if (r.icons !== undefined) warnings.push(`piPrism.icons: expected "nerd" or "ascii", got ${show(r.icons)}; using "nerd"`);
	return {
		cfg: {
			enabled: bool(r.enabled, "piPrism.enabled", DEFAULTS.enabled, warnings),
			icons,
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

export type Icons = Record<"model" | "ctx" | "dir" | "tools" | "run" | "up" | "toolCount" | "tok", string>;

/** Nerd Font glyphs (private-use area) and their plain-ASCII stand-ins. Empty string = no icon. */
export const ICONS: Record<"nerd" | "ascii", Icons> = {
	nerd: { model: "\uF221", ctx: "󰆼", dir: "󰉋", tools: "󱁤", run: "󰐰", up: "󰥔", toolCount: "󱁤", tok: "󰊄" },
	ascii: { model: "", ctx: "ctx", dir: "", tools: "", run: "", up: "up", toolCount: "tools", tok: "tok" },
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

/** A `frac`-filled bar of `width` cells. */
export function bar(frac: number, width: number, icons: "nerd" | "ascii"): string {
	const [on, off] = BAR_CHARS[icons];
	const filled = Math.round(Math.max(0, Math.min(1, frac)) * width);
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

// ── Segment model ────────────────────────────────────────────────────────────

/** One visible element of a row. `fallback` yields a shorter form; `sticky` is never dropped. */
export interface Seg {
	text: string;
	w: number;
	pri: number;
	sticky?: boolean;
	fallback?: () => Seg | undefined;
}

export function seg(text: string, pri: number, opts: Omit<Seg, "text" | "w" | "pri"> = {}): Seg {
	return { text, w: visibleWidth(text), pri, ...opts };
}

/**
 * Joins segments with `sep`, dropping or shortening the lowest-priority non-sticky segment until the
 * line fits `width`. Ties drop the rightmost. Only sticky segments left → truncate.
 */
export function fit(segs: readonly Seg[], width: number, sep: string): string {
	const sepW = visibleWidth(sep);
	const total = (list: Seg[]) => (list.length === 0 ? 0 : list.reduce((a, s) => a + s.w, 0) + sepW * (list.length - 1));
	const list = [...segs];
	for (let guard = 0; guard < 64 && list.length > 0 && total(list) > width; guard++) {
		let idx = -1;
		for (let i = 0; i < list.length; i++) {
			const s = list[i]!;
			if (s.sticky) continue;
			if (idx < 0 || s.pri <= list[idx]!.pri) idx = i;
		}
		if (idx < 0) break;
		const next = list[idx]!.fallback?.();
		if (next) list[idx] = next;
		else list.splice(idx, 1);
	}
	const line = list.map((s) => s.text).join(sep);
	return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

/** Separators for rows 1–3. */
export const ROW_SEPS: readonly string[] = [" ", " · ", " · "];

/** Fits each row and drops empty lines. */
export function renderRows(rows: readonly (readonly Seg[])[], width: number, seps: readonly string[] = ROW_SEPS): string[] {
	const out: string[] = [];
	for (let i = 0; i < rows.length; i++) {
		const line = fit(rows[i]!, width, seps[i]!);
		if (line) out.push(line);
	}
	return out;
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

const ULTRA_STOPS: Record<"dark" | "light", readonly [string, string, string]> = {
	dark: ["#60a5fa", "#a78bfa", "#c084fc"],
	light: ["#3156cb", "#6746d2", "#9139bf"],
};

const RESET = "\x1b[0m";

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

const stopsCache = new Map<Theme["appearance"], Color[]>();
function ultraStops(appearance: Theme["appearance"]): Color[] {
	let stops = stopsCache.get(appearance);
	if (!stops) {
		stops = ULTRA_STOPS[appearance].map((h) => parseColor(h));
		stopsCache.set(appearance, stops);
	}
	return stops;
}

/** Per-character three-stop gradient in OKLCH (truecolor only; callers fall back to `tierAnsi` otherwise). */
export function gradient(text: string, appearance: Theme["appearance"]): string {
	const [a, b, c] = ultraStops(appearance);
	const chars = [...text];
	const n = chars.length;
	if (n === 0) return "";
	if (n === 1) return `${foregroundAnsi(b, "truecolor")}${text}${RESET}`;
	let out = "";
	for (let i = 0; i < n; i++) {
		const t = i / (n - 1);
		const color = t < 0.5 ? mixColors(a, b, t * 2, "oklch") : mixColors(b, c, (t - 0.5) * 2, "oklch");
		out += `${foregroundAnsi(color, "truecolor")}${chars[i]}`;
	}
	return out + RESET;
}

/** Colors `text` by speed: flat tier color, or the ultra gradient when the terminal is truecolor. Empty text → empty string. */
export function paintTps(text: string, tps: number, theme: Theme): string {
	if (text === "") return "";
	const tier = tierOf(tps);
	if (tier.id === "ultra" && theme.getColorMode() === "truecolor") return gradient(text, theme.appearance);
	return `${tierAnsi(tier, theme)}${text}${RESET}`;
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
		const mu = this.all.length === 0 ? 0 : this.all.reduce((a, b) => a + b, 0) / this.all.length;
		let p95 = 0;
		if (this.all.length > 0) {
			const sorted = [...this.all].sort((a, b) => a - b);
			p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
		}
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

/** `󱁤  ✓ bash ×2 · ◐ read 3s` as one segment; fallback `󱁤 N`; `undefined` when nothing ran. */
export function toolSeg(t: ToolState, maxGroups: number, icons: Icons, theme: Theme, now: number): Seg | undefined {
	const groups: { text: string; n: number }[] = [];
	let total = 0;
	for (const g of t.done.values()) {
		const mark = theme.fg(g.failed ? "error" : "success", g.failed ? "✗" : "✓");
		groups.push({ text: `${mark} ${theme.fg("text", g.name)}${theme.fg("dim", ` ×${g.n}`)}`, n: g.n });
		total += g.n;
	}
	for (const r of t.running.values()) {
		groups.push({ text: `${theme.fg("warning", "◐")} ${theme.fg("text", r.name)} ${theme.fg("dim", fmtDuration(now - r.startMs))}`, n: 1 });
		total++;
	}
	if (groups.length === 0) return undefined;
	const parts = groups.slice(0, maxGroups).map((g) => g.text);
	const folded = groups.slice(maxGroups).reduce((a, g) => a + g.n, 0);
	if (folded > 0) parts.push(theme.fg("dim", `+${folded}`));
	const head = icons.tools ? `${theme.fg("muted", icons.tools)}  ` : "";
	const plain = plainCount(icons.toolCount, total, theme);
	return seg(`${head}${parts.join(theme.fg("dim", " · "))}`, 100, { fallback: () => seg(plain, 50) });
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
const usageTotal = (u: UsageLike | undefined): number => (u ? finite(u.input) + finite(u.output) + finite(u.cacheRead) + finite(u.cacheWrite) : 0);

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

/** `󰆼 █░░░░░░░░░ 13.8%` → `󰆼 ██░░░ 14%` → `󰆼 14%`; icon, bar and percent share the threshold color (dim when unknown). */
function ctxSeg(pct: number | null, cfg: Config, theme: Theme): Seg {
	const icon = ICONS[cfg.icons].ctx;
	if (pct === null) return seg(`${icon ? `${safeFg(theme, "dim", icon)} ` : ""}${theme.fg("dim", `${"─".repeat(cfg.context.barWidth)} ?`)}`, 90);
	const token: ThemeColor = pct >= cfg.context.danger ? "error" : pct >= cfg.context.warn ? "warning" : "accent";
	const prefix = icon ? `${safeFg(theme, token, icon)} ` : "";
	const min = seg(`${prefix}${safeFg(theme, token, `${Math.round(pct)}%`)}`, 30);
	const mid = seg(`${prefix}${safeFg(theme, token, bar(pct / 100, 5, cfg.icons))} ${safeFg(theme, token, `${Math.round(pct)}%`)}`, 50, { fallback: () => min });
	return seg(`${prefix}${safeFg(theme, token, bar(pct / 100, cfg.context.barWidth, cfg.icons))} ${safeFg(theme, token, `${pct.toFixed(1)}%`)}`, 90, { fallback: () => mid });
}

/** Identity: model (+thinking level), context bar, directory, git branch. */
export function row1(
	d: { model: string; thinking: ReturnType<ExtensionAPI["getThinkingLevel"]> | undefined; pct: number | null; cwd: string; home: string; branch: string | null },
	cfg: Config,
	theme: Theme,
): Seg[] {
	const icons = ICONS[cfg.icons];
	const out: Seg[] = [];
	const level = d.thinking ? theme.getThinkingBorderColor(d.thinking)(`(${d.thinking})`) : "";
	const modelIcon = icons.model ? `${theme.fg("muted", icons.model)} ` : "";
	out.push(seg(`${modelIcon}${theme.bold(theme.fg("text", d.model))}${level}`, 100, { sticky: true }));
	out.push(ctxSeg(d.pct, cfg, theme));
	const name = d.cwd === d.home ? "~" : basename(d.cwd);
	out.push(seg(icons.dir ? `${safeFg(theme, "mdLink", icons.dir)} ${safeFg(theme, "mdLink", name)}` : safeFg(theme, "mdLink", name), 70));
	if (d.branch) {
		const detached = d.branch === "detached";
		out.push(seg(` ${safeFg(theme, detached ? "warning" : "bashMode", detached ? "⚠ detached" : d.branch)}`, 60));
	}
	return out;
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
		return seg(`${s} ${gauge(v.live ?? 0, cfg.tps.gauge, v.peak, theme)} ${num}`, 46, { fallback: () => seg(`${s} ${num}`, 54) });
	}
	if (v.avg <= 0 && v.mu <= 0) return undefined;
	const sep = theme.fg("dim", " · ");
	const stats = `${theme.fg("dim", "μ ")}${tpsNum(v.mu, theme)}${sep}${theme.fg("dim", "p95 ")}${tpsNum(v.p95, theme)}`;
	const spark = sparkline(v.spark, cfg.tps.sparkline, theme);
	// Once the 60 s window has drained there is no current speed worth quoting: sparkline + all-time stats only.
	if (v.avg <= 0) return seg(`${spark} ${stats}`, 46, { fallback: () => seg(stats, 54) });
	const plainTps = `${tpsNum(v.avg, theme)} ${unit}`;
	const mid = `${plainTps}${sep}${stats}`;
	return seg(`${spark} ${mid}`, 46, { fallback: () => seg(mid, 54, { fallback: () => seg(plainTps, 90) }) });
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
		const mark = r.status === "running" ? theme.fg("warning", "◐") : r.status === "done" ? theme.fg("success", "✓") : theme.fg("error", "✗");
		head += `${head ? "  " : ""}${mark} ${theme.fg("text", fmtDuration((r.status === "running" ? now : r.endMs) - r.startMs))}`;
	}
	if (head) out.push(seg(head, 100, { sticky: true }));
	if (d.cacheHit !== null) {
		const pct = Math.round(d.cacheHit);
		const token: ThemeColor = pct >= cfg.cache.good ? "success" : pct >= cfg.cache.ok ? "warning" : "error";
		out.push(seg(`${theme.fg("muted", "cache ")}${safeFg(theme, token, `${pct}%`)}`, 50));
	}
	if (r.turns > 0) out.push(seg(`${theme.fg("muted", "turns ")}${theme.fg("text", String(r.turns))}`, 40));
	const s = d.sess;
	if (s?.startMs != null) out.push(seg(theme.fg("dim", `${icons.up ? `${icons.up} ` : ""}${fmtDuration(now - s.startMs)}`), 30));
	if (s && s.toolCalls > 0) out.push(seg(`${theme.fg("accent", icons.toolCount)} ${theme.fg("text", String(s.toolCalls))}`, 20));
	if (s && s.tokens > 0) out.push(seg(theme.fg("success", `${icons.tok ? `${icons.tok} ` : ""}${fmtTokens(s.tokens)}`), 10));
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
		const frame = (s: string) => `${th.fg("borderMuted", "│")}${s}${" ".repeat(Math.max(0, inner - visibleWidth(s)))}${th.fg("borderMuted", "│")}`;
		const label = (name: string, rest: string) => frame(` ${th.fg("muted", name.padEnd(8))}${rest}`);
		const onOff = (b: boolean) => th.fg(b ? "success" : "error", b ? "on" : "off");
		const lines = [
			th.fg("borderMuted", `╭${"─".repeat(inner)}╮`),
			frame(` ${th.fg("accent", th.bold("prism"))}`),
			frame(""),
			label("enabled", `${onOff(this.cfg.enabled)}      ${th.fg("muted", "icons")} ${this.cfg.icons}`),
			label("context", `warn ${this.cfg.context.warn} · danger ${this.cfg.context.danger} · bar ${this.cfg.context.barWidth}`),
			label("cache", `good ${this.cfg.cache.good} · ok ${this.cfg.cache.ok}`),
			label("tools", `maxGroups ${this.cfg.tools.maxGroups}`),
			label("tps", `${onOff(this.cfg.tps.enabled)} · sparkline ${this.cfg.tps.sparkline} · gauge ${this.cfg.tps.gauge}`),
			frame(""),
			frame(` ${th.fg("muted", "Speed tiers")}`),
		];
		for (const [i, t] of TIERS.entries()) {
			const next = TIERS[i + 1];
			const range = next ? `${t.from}–${next.from - 1}` : `≥ ${t.from}`;
			const v = TIER_SAMPLES[i]!;
			lines.push(frame(` ${paintTps("██", v, th)} ${th.fg("text", t.label.padEnd(10))}${th.fg("muted", range.padEnd(10))}${tpsNum(v, th)}`));
		}
		lines.push(frame(` ${th.fg("muted", "now")}     ${this.nowLine}`));
		lines.push(frame(` ${th.fg("dim", "Esc to close")}`));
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

/** Tool names come from tool authors (MCP servers included); strip control characters so one cannot break the single-line layout. */
const cleanName = (name: string): string => name.replace(/\p{Cc}/gu, "");

/** Settings warnings are merged into one notification; long lists are summarized so the toast stays readable. */
function notifyWarnings(c: ExtensionContext, warnings: readonly string[]): void {
	if (warnings.length === 0) return;
	const shown = warnings.slice(0, 3).join(" · ");
	c.ui.notify(`piPrism: ${shown}${warnings.length > 3 ? ` · (+${warnings.length - 3} more)` : ""}`, "warning");
}

export default function prism(pi: ExtensionAPI): void {
	let cfg: Config = DEFAULTS;
	const run = newRun();
	const tools = newToolState();
	let tps = new Tps(DEFAULTS.tps.sparkline);
	let sess: { key: string; stats: SessStats } | undefined;
	let host: FooterHost | undefined;
	let ctx: ExtensionContext | undefined;
	let slow: ReturnType<typeof setInterval> | undefined;
	let fast: ReturnType<typeof setInterval> | undefined;
	let spin = 0;

	const repaint = (): void => host?.tui.requestRender();
	const stopSlow = (): void => { if (slow) clearInterval(slow); slow = undefined; };
	const stopFast = (): void => { if (fast) clearInterval(fast); fast = undefined; };
	const stopAll = (): void => { stopSlow(); stopFast(); };
	const startSlow = (): void => {
		stopSlow();
		if (!host) return;
		slow = setInterval(repaint, 1000);
		slow.unref();
	};
	const startFast = (): void => {
		if (fast || !host) return;
		fast = setInterval(() => {
			spin++;
			repaint();
		}, 200);
		fast.unref();
	};

	// `getEntries()` allocates a copy on every call, so the stats are cached per (session, leaf); every append moves the leaf.
	const sessionStatsCached = (): SessStats | null => {
		if (!ctx) return null;
		const m = ctx.sessionManager;
		const key = `${m.getSessionId()}:${m.getLeafId()}`;
		if (!sess || sess.key !== key) sess = { key, stats: sessionStats(m.getEntries(), m.getHeader()?.timestamp, Date.now()) };
		return sess.stats;
	};

	const tpsView = (): TpsView | null => {
		if (!cfg.tps.enabled) return null;
		const now = Date.now();
		const s = tps.stats(now);
		return { streaming: tps.streaming, live: tps.live(now), spark: tps.spark, avg: s.avg, mu: s.mu, p95: s.p95, peak: tps.peak };
	};

	const lines = (width: number): string[] => {
		if (!ctx || !host) return [];
		const cu = ctx.getContextUsage();
		const now = Date.now();
		const sessNow = sessionStatsCached();
		return renderRows(
			[
				row1(
					{
						model: ctx.model?.name || ctx.model?.id || "no-model",
						thinking: ctx.thinkingLevel,
						pct: cu?.percent ?? null,
						cwd: ctx.cwd,
						home: homedir(),
						branch: host.footerData.getGitBranch(),
					},
					cfg,
					host.theme,
				),
				row2(tools, cfg, host.theme, now),
				row3({ run, cacheHit: sessNow?.cacheHit ?? null, sess: sessNow, tps: tpsView() }, cfg, host.theme, now, spin),
			],
			width,
		);
	};

	// The `theme` argument is pi's live Proxy (always the current theme); caches elsewhere key on appearance/color mode, never on identity.
	const factory = (tui: TUI, theme: Theme, footerData: ReadonlyFooterDataProvider) => {
		host = { tui, theme, footerData };
		return {
			render: (width: number) => lines(width),
			invalidate() {},
			dispose() {
				stopAll();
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
		run.status = last?.role === "assistant" && last.stopReason === "aborted" ? "cancelled" : last?.role === "assistant" && last.stopReason === "error" ? "failed" : "done";
		tps.abort();
		stopAll();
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
		if (e.type === "text_delta" || e.type === "thinking_delta" || e.type === "toolcall_delta") tps.delta(e.delta.length, Date.now());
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
			const nowLine = s.mu > 0 ? `avg ${fmtTps(s.avg)} · μ ${fmtTps(s.mu)} · p95 ${fmtTps(s.p95)}` : "no samples yet";
			await c.ui.custom<void>((_tui, theme, _keys, done) => new PrismCard(cfg, theme, nowLine, () => done()), { overlay: true });
		},
	});
}
