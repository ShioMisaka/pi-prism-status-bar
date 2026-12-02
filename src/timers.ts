// ── Timers ───────────────────────────────────────────────────────────────────

/** Interval functions; substitutable so tests can drive the footer's ticks deterministically. */
export interface Timers {
	setInterval(fn: () => void, ms: number): unknown;
	clearInterval(handle: unknown): void;
}

export const SYSTEM_TIMERS: Timers = {
	setInterval: (fn, ms) => {
		const handle = setInterval(fn, ms);
		handle.unref();
		return handle;
	},
	clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};
