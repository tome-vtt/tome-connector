import { setIcon } from 'obsidian';
import type { App } from 'obsidian';

import { PAGE_SIZE, renderShowMore, renderThumbnail } from '../coverPicker';
import type { ImageDestination, PlannedImage } from './adventurePlan';

/**
 * An expanded image group in the adventure review dialog, drawn as a grid of
 * picture tiles rather than one picture per line: sorting pictures is a "look
 * and decide" task, and a big group fits about 20 to a screen this way instead
 * of five.
 */

export const IMAGE_OPTIONS: { value: ImageDestination['to']; label: string }[] = [
	{ value: 'Map', label: 'Map' },
	{ value: 'Prop', label: 'Prop' },
	{ value: 'skip', label: 'Skip' },
];

/** Unique per call, so two tiles' radio inputs never group with each other. */
let segCounter = 0;

/** Draws `items` as tiles into `body`, 50 at a time with "Show N more" below. */
export function renderImageTiles(app: App, body: HTMLElement, items: PlannedImage[], shown = PAGE_SIZE): void {
	body.empty();
	const grid = body.createDiv({ cls: 'tome-connector-image-grid' });
	for (const image of items.slice(0, shown)) {
		const tile = grid.createDiv({ cls: 'tome-connector-image-tile' });
		tile.toggleClass('is-skipped', image.chosen.to === 'skip');
		// Clicking the picture does nothing yet: the enlarged view is the strand's next ticket.
		renderPicture(app, tile, image);
		tile.createDiv({ cls: 'tome-connector-image-label', text: image.label, attr: { title: image.label, dir: 'auto' } });
		renderDestination(tile, image, () => tile.toggleClass('is-skipped', image.chosen.to === 'skip'));
	}
	renderShowMore(body, items.length, shown, () => renderImageTiles(app, body, items, shown + PAGE_SIZE));
}

/**
 * The picture as its own button, so it can enlarge without ever changing the
 * destination. A file that will not load keeps the tile's box and says so in
 * words, rather than showing the browser's broken-image icon.
 */
function renderPicture(app: App, tile: HTMLElement, image: PlannedImage): void {
	const pic = tile.createEl('button', {
		cls: 'tome-connector-image-pic',
		attr: { type: 'button', 'aria-label': `Enlarge ${image.label}`, title: `${image.label}\n${image.dmPath}` },
	});
	const img = renderThumbnail(app, pic, image.dmPath);
	img.addEventListener(
		'error',
		() => {
			pic.addClass('is-broken');
			pic.createSpan({ cls: 'tome-connector-image-broken', text: 'Picture not found' });
		},
		{ once: true },
	);
	if (image.playerPath) {
		setIcon(pic.createSpan({ cls: 'tome-connector-image-badge', attr: { title: 'Has a player version' } }), 'users');
	}
}

/** One joined Map / Prop / Skip control, small enough to sit under a tile. */
function renderDestination(parent: HTMLElement, image: PlannedImage, onChange: () => void): void {
	const seg = parent.createDiv({
		cls: 'tome-connector-image-seg',
		attr: { role: 'radiogroup', 'aria-label': `Send ${image.label} as` },
	});
	const name = `tome-image-seg-${segCounter++}`;
	const options: HTMLElement[] = [];
	for (const option of IMAGE_OPTIONS) {
		const label = seg.createEl('label');
		options.push(label);
		const input = label.createEl('input', { attr: { type: 'radio', name } });
		input.checked = option.value === image.chosen.to;
		label.toggleClass('is-checked', input.checked);
		// Checking a radio fires no event on the one it unchecks, so the whole group is redrawn here.
		input.addEventListener('change', () => {
			for (const other of options) other.toggleClass('is-checked', other === label);
			image.chosen = { to: option.value };
			onChange();
		});
		label.createSpan({ text: option.label });
	}
}
