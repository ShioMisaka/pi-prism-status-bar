import { homedir } from "node:os";
import type { ExtensionContext, ReadonlyFooterDataProvider, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { Config } from "./config.ts";
import type { GitReader } from "./git.ts";
import { row1 } from "./rows/row1.ts";
import { row2 } from "./rows/row2.ts";
import { row3 } from "./rows/row3.ts";
import type { RunState, TpsView } from "./rows/state.ts";
import type { Tps } from "./sampler.ts";
import { closed, type Row, renderRows, type Seg } from "./segments.ts";
import type { SessStats } from "./session.ts";
import { cleanName } from "./text.ts";
import { topThinkingLevel } from "./thinking.ts";
import type { ToolState } from "./tools.ts";

// ── Footer render ────────────────────────────────────────────────────────────────

/** Everything the footer reads from its host on every render. */
export interface FooterHost {
	tui: TUI;
	theme: Theme;
	footerData: ReadonlyFooterDataProvider;
}

export interface FooterInput {
	ctx: ExtensionContext;
	host: FooterHost;
	cfg: Config;
	run: RunState;
	tools: ToolState;
	tps: Tps;
	git: GitReader;
	spin: number;
	/** 会话统计的惰性读取（入口里带缓存）；在 try 内调用，与今天一致。 */
	sess: () => SessStats | null;
}

export function tpsView(cfg: Config, tps: Tps, now: number): TpsView | null {
	if (!cfg.tps.enabled) return null;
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
}

export function footerLines(width: number, d: FooterInput, now: number): string[] {
	try {
		const cu = d.ctx.getContextUsage();
		const sessNow = d.sess();
		const top = d.ctx.thinkingLevel === undefined ? false : d.ctx.thinkingLevel === topThinkingLevel(d.ctx.model);
		const identity = row1(
			{
				model: cleanName(d.ctx.model?.name || d.ctx.model?.id || "no-model"),
				// A model without reasoning always reports `off`; the level is noise there, so it is not shown.
				thinking: d.ctx.model?.reasoning ? d.ctx.thinkingLevel : undefined,
				top,
				pct: cu?.percent ?? null,
				cwd: d.ctx.cwd,
				home: homedir(),
				branch: d.host.footerData.getGitBranch(),
				status: d.git.for(d.ctx.cwd),
			},
			d.cfg,
			d.host.theme,
		);
		// Under blocks, row 1's first cell is the model block's padding; the rows below start there too, so every icon sits in one column.
		const below = (segs: Seg[], sep: string): Row => ({ segs, sep, ...(identity.tail ? { lead: " " } : {}) });
		return renderRows(
			[
				identity,
				below(row2(d.tools, d.cfg, d.host.theme, now), " · "),
				below(
					row3(
						{ run: d.run, cacheHit: sessNow?.cacheHit ?? null, sess: sessNow, tps: tpsView(d.cfg, d.tps, now) },
						d.cfg,
						d.host.theme,
						now,
						d.spin,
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
}
