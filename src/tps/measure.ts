// ── TPS sampler ──────────────────────────────────────────────────────────────

/** Everything a display needs from the sampler for one render. */
export interface TpsView {
	/** A message is streaming (spinner shown; `--` until the first delta arrives). */
	streaming: boolean;
	live: number | null;
	spark: readonly number[];
	mu: number;
	p95: number;
}

export function tokEst(chars: number): number {
	return Math.ceil(chars / 4);
}

export interface TpsStats {
	mu: number;
	p95: number;
}

/**
 * Measures generation speed per assistant message, from the first delta (TTFT excluded).
 * `all` feeds the session mean and p95, `spark` the sparkline.
 */
export class Tps {
	readonly all: number[] = [];
	readonly spark: number[] = [];
	streaming = false;
	private firstMs = 0;
	private chars = 0;
	/** Samples ever recorded. `all` stops growing at `allLen`, so its length cannot date the p95 cache. */
	private recorded = 0;
	private sorted: number[] = [];
	private sortedAt = -1;

	// Explicit fields, not parameter properties: `erasableSyntaxOnly` (and Node's type stripping) reject them.
	readonly historyLen: number;
	readonly allLen: number;

	constructor(historyLen = 24, allLen = 500) {
		this.historyLen = historyLen;
		this.allLen = allLen;
	}

	reset(): void {
		this.all.length = 0;
		this.spark.length = 0;
		this.streaming = false;
		this.firstMs = 0;
		this.chars = 0;
		this.recorded = 0;
		this.sorted = [];
		this.sortedAt = -1;
	}

	start(): void {
		this.streaming = true;
		this.firstMs = 0;
		this.chars = 0;
	}

	/** Streaming stopped without a completed message (Esc / error): nothing is recorded for it. */
	abort(): void {
		this.streaming = false;
	}

	delta(chars: number, now: number): void {
		if (!this.streaming) return;
		if (this.firstMs === 0) this.firstMs = now;
		this.chars += chars;
	}

	/** Current speed while streaming; `null` until the first delta plus 300ms, or when not streaming. */
	live(now: number): number | null {
		if (!this.streaming || this.firstMs === 0 || now - this.firstMs < 300) return null;
		return tokEst(this.chars) / ((now - this.firstMs) / 1000);
	}

	/** Records one sample and returns it; `undefined` when nothing is streaming (so a repeated or post-abort `end()` never double-records) or the message is not measurable. */
	end(output: number | undefined, now: number): number | undefined {
		if (!this.streaming) return undefined;
		this.streaming = false;
		if (this.firstMs === 0) return undefined;
		const tokens = output !== undefined && output > 0 ? output : tokEst(this.chars);
		const elapsed = (now - this.firstMs) / 1000;
		if (elapsed < 0.1 || tokens === 0) return undefined;
		const v = tokens / elapsed;
		this.all.push(v);
		if (this.all.length > this.allLen) this.all.shift();
		this.spark.push(v);
		if (this.spark.length > this.historyLen) this.spark.shift();
		this.recorded++;
		return v;
	}

	/** Everything a display needs for one render: the live rate while streaming, the history, the session statistics. */
	view(now: number): TpsView {
		const s = this.stats();
		return { streaming: this.streaming, live: this.live(now), spark: this.spark, mu: s.mu, p95: s.p95 };
	}

	/** `mu` and `p95` (nearest-rank) over all samples; zeros when empty. */
	stats(): TpsStats {
		// The footer renders every frame; the order statistics only change when a sample is recorded.
		if (this.sortedAt !== this.recorded) {
			this.sorted = [...this.all].sort((a, b) => a - b);
			this.sortedAt = this.recorded;
		}
		const mu = this.sorted.length === 0 ? 0 : this.sorted.reduce((a, b) => a + b, 0) / this.sorted.length;
		const p95 = this.sorted.length === 0 ? 0 : this.sorted[Math.ceil(this.sorted.length * 0.95) - 1]!;
		return { mu, p95 };
	}
}
