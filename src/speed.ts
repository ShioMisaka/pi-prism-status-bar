import type { Theme, ThemeAppearance } from "@earendil-works/pi-coding-agent";
import { type Color, foregroundAnsi, mixColors, parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { FG_END } from "./theme.ts";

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
