import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Config, TpsStatsSetting } from "../config.ts";
import { type Join, PRI, type Seg, seg } from "../segments.ts";
import type { SessStats } from "../session.ts";
import { fmtDuration, fmtTokens, ICONS } from "../text.ts";
import { safeFg } from "../theme.ts";
import { type TpsMeterOptions, type TpsMeterRender, type TpsStatKey, type TpsView, tpsMeter } from "../tps/index.ts";
import type { RunState } from "./state.ts";

// ── Row 3: runtime ────────────────────────────────────────────────────────────

/** The meter's stat list per `piPrism.tps.stats` setting. */
const STATS: Record<TpsStatsSetting, readonly TpsStatKey[]> = {
	both: ["mu", "p95"],
	mu: ["mu"],
	p95: ["p95"],
	none: [],
};

/** Between row 3's segments: ` · `, except a single space before a block — its cap is the separator. */
export const row3Sep: Join = (_l, r) => (r.bg ? " " : " · ");

/** The tps meter as one Seg with the spec's fallback chain: full → compact (no stats) → minimal (head + rate), each level carrying the block's bg. */
function tpsSeg(v: TpsView | null, cfg: Config, theme: Theme, spin: number): Seg | undefined {
	if (!v) return undefined;
	const base: TpsMeterOptions = {
		bars: cfg.tps.sparkline,
		stats: STATS[cfg.tps.stats],
		head: true,
		block: cfg.style === "blocks" && cfg.icons !== "ascii",
		numWidth: 3,
	};
	const min = tpsMeter(v, { ...base, bars: 0, stats: [] }, theme, spin);
	if (!min) return undefined;
	const toSeg = (m: TpsMeterRender, pri: number, fallback?: () => Seg): Seg =>
		seg(m.text, pri, { ...(m.bg ? { bg: m.bg } : {}), ...(fallback ? { fallback } : {}) });
	const minSeg = toSeg(min, PRI.tpsMin);
	const compSeg = toSeg(tpsMeter(v, { ...base, stats: [] }, theme, spin)!, PRI.tpsCompact, () => minSeg);
	return toSeg(tpsMeter(v, base, theme, spin)!, PRI.tps, () => compSeg);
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
