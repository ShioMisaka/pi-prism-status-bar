// ── Row state ─────────────────────────────────────────────────────────────────

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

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
