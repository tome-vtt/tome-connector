import { setIcon } from 'obsidian';
import type { App } from 'obsidian';

import { PAGE_SIZE, renderShowMore, renderThumbnail } from '../coverPicker';
import { renderChoices, type SelectOption } from './adventureChoices';
import type { ImageDestination, PlannedImage } from './adventurePlan';

/**
 * An expanded image group in the adventure review dialog, drawn as a grid of
 * picture tiles rather than one picture per line: sorting pictures is a "look
 * and decide" task, and a big group fits about 20 to a screen this way instead
 * of five.
 */

export const IMAGE_OPTIONS: SelectOption<ImageDestination['to']>[] = [
	{ value: 'Map', label: 'Map' },
	{ value: 'Prop', label: 'Prop' },
	{ value: 'skip', label: 'Skip' },
];

/** Draws `items` as tiles into `body`, 50 at a time with "Show N more" below. */
export function renderImageTiles(app: App, body: HTMLElement, items: PlannedImage[], shown = PAGE_SIZE): void {
	body.empty();
	const grid = body.createDiv({ cls: 'tome-connector-image-grid' });
	for (const image of items.slice(0, shown)) {
		const tile = grid.createDiv({ cls: 'tome-connector-image-tile' });
		tile.toggleClass('is-skipped', image.chosen.to === 'skip');
		// Clicking the picture does nothing yet: the enlarged view is the strand's next ticket.
		renderPicture(app, tile, image);
		tile.createDiv({
			cls: 'tome-connector-image-label',
			text: image.label,
			attr: { title: `${image.label}\n${image.dmPath}`, dir: 'auto' },
		});
		// One joined control rather than three loose pills, so it fits under a tile.
		const look = { group: 'tome-connector-image-seg', option: '', label: `Send ${image.label} as` };
		renderChoices(tile, IMAGE_OPTIONS, image.chosen.to, (to) => {
			image.chosen = { to };
			tile.toggleClass('is-skipped', to === 'skip');
		}, look);
	}
	renderShowMore(body, items.length, shown, () => renderImageTiles(app, body, items, shown + PAGE_SIZE));
}

/**
 * The picture as its own button, so it can enlarge without ever changing the
 * destination. A file that will not load keeps the tile's box and says so in
 * words, rather than showing the browser's broken-image icon.
 */
function renderPicture(app: App, tile: HTMLElement, image: PlannedImage): void {
	// The button's name hides the badge inside it from a screen reader, so the name carries it too.
	const name = `Enlarge ${image.label}${image.playerPath ? ', has a player version' : ''}`;
	const pic = tile.createEl('button', {
		cls: 'tome-connector-image-pic',
		attr: { type: 'button', 'aria-label': name, title: `${image.label}\n${image.dmPath}` },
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
