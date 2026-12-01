// pi-prism-status-bar — three-row status bar with a ten-tier tps meter for the pi coding agent.
// Pure functions are exported for `node --test`; the default export wires them into pi.

export const PRISM_VERSION = "0.1.0";

// ── Config ────────────────────────────────────────────────────────────────────

export interface Config {
	enabled: boolean;
	icons: "nerd" | "ascii";
	context: { warn: number; danger: number; barWidth: number };
	cache: { good: number; ok: number };
	tools: { maxGroups: number };
	tps: { enabled: boolean; sparkline: number; gauge: number };
}

export const DEFAULTS: Config = {
	enabled: true,
	icons: "nerd",
	context: { warn: 50, danger: 80, barWidth: 10 },
	cache: { good: 80, ok: 50 },
	tools: { maxGroups: 4 },
	tps: { enabled: true, sparkline: 12, gauge: 11 },
};

const RANGES = {
	"context.warn": [0, 100],
	"context.danger": [0, 100],
	"context.barWidth": [3, 20],
	"cache.good": [0, 100],
	"cache.ok": [0, 100],
	"tools.maxGroups": [1, 10],
	"tps.sparkline": [4, 24],
	"tps.gauge": [5, 20],
} satisfies Record<string, readonly [number, number]>;

/** The eight numeric setting paths; a typo at a `num()` call site is a compile error. */
type NumPath = keyof typeof RANGES;

type Warnings = string[];

/** `JSON.stringify` for warning messages, capped so a pathological value cannot flood the notify line. */
function show(v: unknown): string {
	const s = String(JSON.stringify(v));
	return s.length > 40 ? `${s.slice(0, 39)}…` : s;
}

function obj(raw: unknown, path: string, warnings: Warnings): Record<string, unknown> {
	if (raw === undefined) return {};
	if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	warnings.push(`${path}: expected an object, got ${show(raw)}; ignored`);
	return {};
}

function num(raw: unknown, path: NumPath, def: number, warnings: Warnings): number {
	const [lo, hi] = RANGES[path];
	if (typeof raw === "number" && Number.isInteger(raw) && raw >= lo && raw <= hi) return raw;
	if (raw !== undefined) warnings.push(`piPrism.${path}: expected an integer ${lo}–${hi}, got ${show(raw)}; using ${def}`);
	return def;
}

function bool(raw: unknown, path: string, def: boolean, warnings: Warnings): boolean {
	if (typeof raw === "boolean") return raw;
	if (raw !== undefined) warnings.push(`${path}: expected a boolean, got ${show(raw)}; using ${def}`);
	return def;
}

/** Validates the `piPrism` settings namespace. Unknown keys are ignored; invalid values fall back to defaults with a warning. */
export function loadConfig(raw: unknown): { cfg: Config; warnings: Warnings } {
	const warnings: Warnings = [];
	const r = obj(raw, "piPrism", warnings);
	const context = obj(r.context, "piPrism.context", warnings);
	const cache = obj(r.cache, "piPrism.cache", warnings);
	const tools = obj(r.tools, "piPrism.tools", warnings);
	const tps = obj(r.tps, "piPrism.tps", warnings);
	let icons: Config["icons"] = DEFAULTS.icons;
	if (r.icons === "nerd" || r.icons === "ascii") icons = r.icons;
	else if (r.icons !== undefined) warnings.push(`piPrism.icons: expected "nerd" or "ascii", got ${show(r.icons)}; using "nerd"`);
	return {
		cfg: {
			enabled: bool(r.enabled, "piPrism.enabled", DEFAULTS.enabled, warnings),
			icons,
			context: {
				warn: num(context.warn, "context.warn", DEFAULTS.context.warn, warnings),
				danger: num(context.danger, "context.danger", DEFAULTS.context.danger, warnings),
				barWidth: num(context.barWidth, "context.barWidth", DEFAULTS.context.barWidth, warnings),
			},
			cache: {
				good: num(cache.good, "cache.good", DEFAULTS.cache.good, warnings),
				ok: num(cache.ok, "cache.ok", DEFAULTS.cache.ok, warnings),
			},
			tools: { maxGroups: num(tools.maxGroups, "tools.maxGroups", DEFAULTS.tools.maxGroups, warnings) },
			tps: {
				enabled: bool(tps.enabled, "piPrism.tps.enabled", DEFAULTS.tps.enabled, warnings),
				sparkline: num(tps.sparkline, "tps.sparkline", DEFAULTS.tps.sparkline, warnings),
				gauge: num(tps.gauge, "tps.gauge", DEFAULTS.tps.gauge, warnings),
			},
		},
		warnings,
	};
}
