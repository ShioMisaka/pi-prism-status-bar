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
const usageTotal = (u: UsageLike | undefined): number =>
	u ? finite(u.input) + finite(u.output) + finite(u.cacheRead) + finite(u.cacheWrite) : 0;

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
