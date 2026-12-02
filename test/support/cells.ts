import assert from "node:assert/strict";
import { ARROW } from "./theme.ts";

/** One rendered cell with the SGR colours in force on it (`null` = the terminal's own). */
export interface Cell {
	ch: string;
	fg: string | null;
	bg: string | null;
}

/** Splits a styled line into cells, the way a terminal lays them out. */
export function cellsOf(line: string): Cell[] {
	const out: Cell[] = [];
	let fg: string | null = null;
	let bg: string | null = null;
	const re = /\x1b\[([0-9;]*)m/g;
	let last = 0;
	const flush = (text: string): void => {
		for (const ch of text) out.push({ ch, fg, bg });
	};
	for (let m = re.exec(line); m; m = re.exec(line)) {
		flush(line.slice(last, m.index));
		last = re.lastIndex;
		const p = m[1] === "" ? [0] : m[1].split(";").map(Number);
		for (let i = 0; i < p.length; i++) {
			const k = p[i]!;
			if (k === 0) {
				fg = null;
				bg = null;
			} else if (k === 39) fg = null;
			else if (k === 49) bg = null;
			else if (k === 38 || k === 48) {
				const key = p[i + 1] === 5 ? `5;${p[i + 2]}` : `2;${p[i + 2]};${p[i + 3]};${p[i + 4]}`;
				i += p[i + 1] === 5 ? 2 : 4;
				if (k === 38) fg = key;
				else bg = key;
			}
		}
	}
	flush(line.slice(last));
	return out;
}

/** A block row must be solid: every cell before the closing separator sits on a background. Returns the cells. */
export function coveredCells(line: string, note: string): Cell[] {
	const cells = cellsOf(line);
	const cap = cells.at(-1)!;
	assert.equal(cap.ch, ARROW, `${note}: the row closes with a separator`);
	assert.equal(cap.bg, null, `${note}: the closing separator returns to the terminal`);
	assert.ok(
		cells.slice(0, -1).every((c) => c.bg !== null),
		`${note}: every cell — text, icon, padding, separator — carries a background`,
	);
	return cells;
}

/** Splits the cells of a block row into its blocks; each must be one flat colour. */
export function blocksOf(cells: readonly Cell[]): { text: string; bg: string }[] {
	const out: { text: string; bg: string }[] = [];
	let cur: Cell[] = [];
	for (const c of cells) {
		if (c.ch !== ARROW) {
			cur.push(c);
			continue;
		}
		if (cur.length) {
			const text = cur.map((x) => x.ch).join("");
			assert.ok(
				cur.every((x) => x.bg === cur[0]!.bg),
				`the block "${text}" is one flat colour`,
			);
			out.push({ text, bg: cur[0]!.bg! });
		}
		cur = [];
	}
	return out;
}
