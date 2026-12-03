// ── TPS sampler ──────────────────────────────────────────────────────────────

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

export function tokEst(chars: number): number {
	return Math.ceil(chars / 4);
}

export interface TpsStats {
	avg: number;
	mu: number;
	p95: number;
}

/**
 * Measures generation speed per assistant message, from the first delta (TTFT excluded).
 * `win` feeds the 60s rolling average, `all` the session mean and p95, `spark` the sparkline.
 */
export class Tps {
	readonly win: { v: number; t: number }[] = [];
	readonly all: number[] = [];
	readonly spark: number[] = [];
	peak = 0;
	streaming = false;
	private firstMs = 0;
	private chars = 0;
	/** Samples ever recorded. `all` stops growing at `allLen`, so its length cannot date the p95 cache. */
	private recorded = 0;
	private sorted: number[] = [];
	private sortedAt = -1;

	// Explicit fields, not parameter properties: `erasableSyntaxOnly` (and Node's type stripping) reject them.
	readonly sparkLen: number;
	readonly winLen: number;
	readonly allLen: number;

	constructor(sparkLen: number, winLen = 60, allLen = 500) {
		this.sparkLen = sparkLen;
		this.winLen = winLen;
		this.allLen = allLen;
	}

	reset(): void {
		this.win.length = 0;
		this.all.length = 0;
		this.spark.length = 0;
		this.peak = 0;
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

	/**
	 * A fresh sampler for `sparkLen` — history empty — that keeps measuring the message now streaming, so a
	 * settings reload mid-message loses neither the live gauge nor the sample.
	 */
	restart(sparkLen: number): Tps {
		const next = new Tps(sparkLen, this.winLen, this.allLen);
		next.streaming = this.streaming;
		next.firstMs = this.firstMs;
		next.chars = this.chars;
		return next;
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
		this.win.push({ v, t: now });
		if (this.win.length > this.winLen) this.win.shift();
		this.all.push(v);
		if (this.all.length > this.allLen) this.all.shift();
		this.spark.push(v);
		if (this.spark.length > this.sparkLen) this.spark.shift();
		if (v > this.peak) this.peak = v;
		this.recorded++;
		return v;
	}

	/** `avg` over the 60 s window, `mu` and `p95` (nearest-rank) over all samples; zeros when empty. */
	stats(now: number): TpsStats {
		let sum = 0;
		let n = 0;
		for (const s of this.win) {
			if (s.t >= now - 60_000) {
				sum += s.v;
				n++;
			}
		}
		// The footer renders every frame; the order statistics only change when a sample is recorded.
		if (this.sortedAt !== this.recorded) {
			this.sorted = [...this.all].sort((a, b) => a - b);
			this.sortedAt = this.recorded;
		}
		const mu = this.sorted.length === 0 ? 0 : this.sorted.reduce((a, b) => a + b, 0) / this.sorted.length;
		const p95 = this.sorted.length === 0 ? 0 : this.sorted[Math.ceil(this.sorted.length * 0.95) - 1]!;
		return { avg: n === 0 ? 0 : sum / n, mu, p95 };
	}
}
