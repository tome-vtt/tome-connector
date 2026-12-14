import { normalizePath } from 'obsidian';
import type { App } from 'obsidian';

import type { PlannedImage } from './adventure/adventurePlan';

/**
 * The "Cover image" row shared by the adventure review dialog and the content source
 * import dialog, and the thumbnail and "Show more" pieces both dialogs draw lists with.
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

export function renderShowMore(body: HTMLElement, total: number, shown: number, onClick: () => void): void {
	if (total <= shown) return;
	body
		.createEl('button', { cls: 'tome-connector-show-more', text: `Show ${Math.min(PAGE_SIZE, total - shown)} more` })
		.addEventListener('click', onClick);
}

/** The cover row: a thumbnail and label, or "No cover" - plus a "Change..." button when there are any images to choose among. */
export function renderCover(app: App, section: HTMLElement, choice: CoverChoice): void {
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
	if (choice.images.length === 0) return;

	const change = section.createEl('button', { text: 'Change...' });
	change.addEventListener('click', () => renderCoverPicker(app, section, choice));
}

/** Adds every image below the row, one click each, beside "No cover". */
function renderCoverPicker(app: App, section: HTMLElement, choice: CoverChoice): void {
	const picker = section.createDiv({ cls: 'tome-connector-adventure-cover-picker' });

	const none = picker.createEl('button', { text: 'No cover' });
	none.addEventListener('click', () => {
		choice.coverKey = null;
		renderCover(app, section, choice);
	});

	renderCoverOptions(app, section, choice, picker.createDiv());
}

function renderCoverOptions(
	app: App,
	section: HTMLElement,
	choice: CoverChoice,
	body: HTMLElement,
	shown = PAGE_SIZE,
): void {
	body.empty();
	for (const image of choice.images.slice(0, shown)) {
		// A button, not a div, so the keyboard reaches it and Enter or Space picks it.
		const option = body.createEl('button', { cls: 'tome-connector-adventure-cover-option' });
		renderThumbnail(app, option, image.dmPath);
		option.createSpan({ text: image.label });
		option.addEventListener('click', () => {
			choice.coverKey = image.key;
			renderCover(app, section, choice);
		});
	}
	renderShowMore(body, choice.images.length, shown, () =>
		renderCoverOptions(app, section, choice, body, shown + PAGE_SIZE),
	);
}
