import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The large picture view at phone width (560px or narrower). A phone has no
 * arrow keys, so Previous and Next are the only way to step through a group:
 * they must stay visible, placed below the picture (Bart's choice for TC-S88-T1,
 * a recorded departure from the approved demo, which hid them).
 */

const STAGE_BUTTON = '.tome-connector-image-viewer-stage button.tome-connector-icon-btn';
const FRAME = '.tome-connector-image-viewer-frame';

/** The rules inside `styles.css`'s `@media (max-width: 560px)` block, as selector → declarations. */
function phoneRules(): { selectors: string[]; body: string }[] {
	const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
	const start = css.indexOf('@media (max-width: 560px)');
	expect(start).toBeGreaterThan(-1);
	let depth = 0;
	let end = css.indexOf('{', start);
	for (let i = end; i < css.length; i++) {
		if (css[i] === '{') depth++;
		if (css[i] === '}' && --depth === 0) {
			end = i;
			break;
		}
	}
	const inner = css.slice(css.indexOf('{', start) + 1, end);
	return [...inner.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
		selectors: m[1]!.split(',').map((s) => s.trim()),
		body: m[2]!,
	}));
}

function declarationsFor(selector: string): string {
	return phoneRules()
		.filter((rule) => rule.selectors.includes(selector))
		.map((rule) => rule.body)
		.join(';');
}

describe('large picture view at phone width', () => {
	it('keeps the Previous and Next buttons visible', () => {
		expect(declarationsFor(STAGE_BUTTON)).not.toMatch(/display\s*:\s*none/);
	});

	it('places the Previous and Next buttons on a row below the picture', () => {
		expect(declarationsFor(FRAME)).toMatch(/grid-row\s*:\s*1\b/);
		expect(declarationsFor(FRAME)).toMatch(/grid-column\s*:\s*1\s*\/\s*-1\b/);
		expect(declarationsFor(STAGE_BUTTON)).toMatch(/grid-row\s*:\s*2\b/);
	});

	it('gives the buttons a touch target at least 44px high', () => {
		const height = /(?:^|;)\s*height\s*:\s*(\d+)px/.exec(declarationsFor(STAGE_BUTTON));
		expect(Number(height?.[1] ?? 0)).toBeGreaterThanOrEqual(44);
	});
});
