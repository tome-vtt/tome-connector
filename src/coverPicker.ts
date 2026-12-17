import { normalizePath, setIcon } from 'obsidian';
import type { App } from 'obsidian';

import type { PlannedImage } from './adventure/adventurePlan';

/**
 * The "Cover image" row shared by the adventure review dialog and the content source
 * import dialog, and the picture tile, thumbnail and "Show more" pieces both dialogs draw lists with.
 */

/** Rows shown at once in a long list, before "Show N more". */
export const PAGE_SIZE = 50;

/** The pictures to choose among and the one chosen; {@link renderCover} changes `coverKey` in place. */
export interface CoverChoice {
	readonly images: readonly PlannedImage[];
	coverKey: string | null;
}

/**
 * A thumbnail served straight from the vault, never read into JavaScript.
 *
 * `getResourcePath` returns the `app://` URL Obsidian already serves vault
 * files to its own renderer on, so the browser does the fetching and
 * decoding and this costs no `readBinary` at all - which is what makes a
 * couple of hundred of them affordable. `loading="lazy"` then means the rows
 * below the fold are never fetched in the first place, so opening a group of
 * 240 illustrations pays for the handful actually in view.
 *
 * The alt text is empty on purpose: the label beside it (or the name of the
 * button it sits in) already names the image, and a screen reader should not
 * read the same thing twice. Returned so a caller can react to a failed load.
 */
export function renderThumbnail(app: App, parent: HTMLElement, path: string): HTMLImageElement {
	const img = parent.createEl('img', { cls: 'tome-connector-adventure-thumb' });
	img.src = app.vault.adapter.getResourcePath(normalizePath(path));
	img.loading = 'lazy';
	img.decoding = 'async';
	img.alt = '';
	return img;
}

/**
 * The "Show N more" button. `onClick` redraws `body`, removing the focused button, so it
 * returns the first newly drawn control and focus goes there rather than back to the page.
 */
export function renderShowMore(
	body: HTMLElement,
	total: number,
	shown: number,
	onClick: () => HTMLElement | undefined,
): void {
	if (total <= shown) return;
	body
		.createEl('button', { cls: 'tome-connector-show-more', text: `Show ${Math.min(PAGE_SIZE, total - shown)} more` })
		.addEventListener('click', () => onClick()?.focus());
}

/**
 * The cover row: a thumbnail and label, or "No cover" - plus a "Change..." button when there are any images to choose among.
 * Returns that button, so a pick can put focus back on it.
 */
export function renderCover(app: App, section: HTMLElement, choice: CoverChoice): HTMLButtonElement | undefined {
	section.empty();
	section.createEl('h4', { text: 'Cover image' });

	const row = section.createDiv({ cls: 'tome-connector-adventure-cover-row' });
	const cover = choice.images.find((image) => image.key === choice.coverKey);
	if (cover) {
		renderThumbnail(app, row, cover.dmPath);
		row.createSpan({ cls: 'tome-connector-adventure-label', text: cover.label });
	} else {
		row.createSpan({ cls: 'tome-connector-adventure-sub', text: 'No cover' });
	}

	// Nothing to change to - a folder with no pictures at all stays uncovered,
	// and the client shows its own book-icon placeholder for that.
	if (choice.images.length === 0) return undefined;

	const change = section.createEl('button', { text: 'Change...' });
	change.addEventListener('click', () => {
		change.remove();
		// The focused button is gone, so focus would fall back to the page.
		renderCoverOptions(app, section, choice, section.createDiv()).current.focus();
	});
	return change;
}

/**
 * Draws the picker below the row, in place of "Change...": a "No cover" tile, then one tile per image.
 * Returns the current cover's button, or "No cover"'s when the current cover's tile is not drawn,
 * and every picture's button in order.
 */
function renderCoverOptions(
	app: App,
	section: HTMLElement,
	choice: CoverChoice,
	body: HTMLElement,
	shown = PAGE_SIZE,
): { current: HTMLButtonElement; pics: HTMLButtonElement[] } {
	body.empty();
	const grid = body.createDiv({ cls: 'tome-connector-image-grid is-cover-picker' });
	const pick = (key: string | null) => {
		choice.coverKey = key;
		renderCover(app, section, choice)?.focus();
	};

	const noneTile = grid.createDiv({ cls: 'tome-connector-image-tile' });
	const none = noneTile.createEl('button', {
		cls: 'tome-connector-image-pic tome-connector-image-none',
		text: 'No cover',
		attr: { type: 'button' },
	});
	none.addEventListener('click', () => pick(null));
	// An empty name line, so the "No cover" box lines up with the pictures beside it.
	noneTile.createDiv({ cls: 'tome-connector-image-label', text: '\u00a0' });
	markCurrent(noneTile, none, choice.coverKey === null);
	let current = none;

	const pics = choice.images.slice(0, shown).map((image) => {
		const { tile, pic } = renderPictureTile(app, grid, image, `Use ${image.label} as the cover`);
		pic.addEventListener('click', () => pick(image.key));
		markCurrent(tile, pic, image.key === choice.coverKey);
		if (image.key === choice.coverKey) current = pic;
		return pic;
	});
	renderShowMore(body, choice.images.length, shown, () =>
		renderCoverOptions(app, section, choice, body, shown + PAGE_SIZE).pics[shown],
	);
	return { current, pics };
}

function markCurrent(tile: HTMLElement, pic: HTMLButtonElement, current: boolean): void {
	if (!current) return;
	tile.addClass('is-current');
	pic.setAttribute('aria-current', 'true');
}

/**
 * A picture tile: the picture as its own button, then its name. The image
 * grid adds its Map / Prop / Skip control below; the cover picker does not.
 * A file that will not load keeps the tile's box and says so in words,
 * rather than showing the browser's broken-image icon.
 */
export function renderPictureTile(
	app: App,
	grid: HTMLElement,
	image: PlannedImage,
	action: string,
): { tile: HTMLElement; pic: HTMLButtonElement } {
	const tile = grid.createDiv({ cls: 'tome-connector-image-tile' });
	const title = `${image.label}\n${image.dmPath}`;
	// The button's name hides the badge inside it from a screen reader, so the name carries it too.
	const name = `${action}${image.playerPath ? ', has a player version' : ''}`;
	const pic = tile.createEl('button', {
		cls: 'tome-connector-image-pic',
		attr: { type: 'button', 'aria-label': name, title },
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
	tile.createDiv({ cls: 'tome-connector-image-label', text: image.label, attr: { title, dir: 'auto' } });
	return { tile, pic };
}
