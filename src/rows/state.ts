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
