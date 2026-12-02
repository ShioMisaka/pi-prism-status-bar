import type { Seg } from "../../src/segments.ts";
import { newToolState, type ToolState } from "../../src/tools.ts";
import { plain } from "./theme.ts";

export function toolFixture(): ToolState {
	const t = newToolState();
	const add = (name: string, failed: boolean, n = 1) => {
		const key = `${failed ? "✗" : "✓"}${name}`;
		for (let i = 0; i < n; i++) {
			const g = t.done.get(key);
			if (g) g.n++;
			else t.done.set(key, { name, failed, n: 1 });
		}
	};
	add("bash", false, 2);
	add("web-search-prime_web_search_prime", false, 1);
	add("bash", true, 1);
	return t;
}
export const plainSeg: (s: Seg | undefined) => string = (s) => plain(s?.text ?? "");
