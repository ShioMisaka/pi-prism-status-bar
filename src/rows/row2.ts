import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Config } from "../config.ts";
import type { Seg } from "../segments.ts";
import { ICONS } from "../text.ts";
import { type ToolState, toolSeg } from "../tools.ts";

// ── Row 2 ─────────────────────────────────────────────────────────────────────

/** Tools: a single segment that folds to `N tools` and then hides. */
export function row2(t: ToolState, cfg: Config, theme: Theme, now: number): Seg[] {
	const s = toolSeg(t, cfg.tools.maxGroups, ICONS[cfg.icons], theme, now);
	return s ? [s] : [];
}
