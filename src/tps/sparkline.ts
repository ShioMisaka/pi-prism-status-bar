import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { paintTps } from "./tiers.ts";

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
