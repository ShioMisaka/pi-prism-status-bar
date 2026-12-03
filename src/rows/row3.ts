import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Config } from "../config.ts";
import { PRI, type Seg, seg } from "../segments.ts";
import type { SessStats } from "../session.ts";
import { fmtDuration, fmtTokens, ICONS } from "../text.ts";
import { safeFg } from "../theme.ts";
import { gauge, sparkline, type TpsView, tpsNum } from "../tps/index.ts";
import { type RunState, SPIN } from "./state.ts";

// ── Row 3: runtime ────────────────────────────────────────────────────────────

/** TPS segment: live `⠹ ▕███···▏ 47 tps` (`-- tps` before the first token), or sparkline + avg · μ · p95 with the spec's drop chain. */
function tpsSeg(v: TpsView | null, cfg: Config, theme: Theme, spin: number): Seg | undefined {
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
