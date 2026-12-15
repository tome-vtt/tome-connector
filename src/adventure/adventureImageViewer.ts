import { normalizePath, Scope, setIcon } from 'obsidian';
import type { App, Modal, Modifier } from 'obsidian';

import { renderChoices } from './adventureChoices';
import { IMAGE_OPTIONS } from './adventureImageTiles';
import type { ImageDestination, PlannedImage } from './adventurePlan';

/**
 * The large view of one picture in the adventure review dialog, for telling a
 * battle map from scene art when a tile is too small to say.
 *
 * It sits over the dialog's content rather than opening a second dialog, so
 * the grid underneath keeps its scroll position. While it is open the rest of
 * the dialog, its own close button included, is `inert` (Tab never wanders
 * behind it), and its keys live in a keymap scope pushed above the dialog's
 * own: Escape closes the view, not the dialog, and
 * any key it does not take falls through to the dialog as before.
 */

/** The dialog the view opens inside. */
export type ViewerHost = Pick<Modal, 'app' | 'modalEl' | 'contentEl' | 'scope'>;

const NBSP = String.fromCharCode(0xa0);

const KEY_CHOICES: Record<string, ImageDestination['to']> = { m: 'Map', p: 'Prop', s: 'skip' };

/**
 * Opens the view on `items[start]`. Closing it from inside (Escape or the
 * close button) calls `onClose` with the index of the last picture shown; the
 * returned function closes it without that, for when the dialog itself closes.
 */
export function openImageViewer(
	host: ViewerHost,
	items: PlannedImage[],
	start: number,
	onClose: (last: number) => void,
): () => void {
	let index = start;
	const parts = renderViewer(host.modalEl);
	const scope = new Scope(host.scope);
	// The dialog's own close button sits in modalEl beside the content, hidden under the view too.
	const behind = (Array.from(host.modalEl.children) as HTMLElement[]).filter(
		(el) => el !== parts.viewer && !el.inert,
	);
	for (const el of behind) el.inert = true;
	host.app.keymap.pushScope(scope);

	const dispose = (): void => {
		host.app.keymap.popScope(scope);
		parts.viewer.remove();
		for (const el of behind) el.inert = false;
	};
	const done = (): void => {
		dispose();
		onClose(index);
	};
	const show = (): void => showPicture(host.app, parts, items, index, setChosen);
	const step = (by: number): void => {
		if (index + by < 0 || index + by >= items.length) return;
		index += by;
		show();
	};
	const setChosen = (to: ImageDestination['to']): void => {
		items[index]!.chosen = { to };
		show();
	};

	parts.close.addEventListener('click', done);
	parts.prev.addEventListener('click', () => step(-1));
	parts.next.addEventListener('click', () => step(1));
	parts.img.addEventListener('error', () => showBroken(parts, items[index]!.dmPath));
	parts.img.addEventListener('load', () => showBroken(parts, null));
	registerKeys(scope, { done, step, setChosen });

	show();
	parts.close.focus();
	return dispose;
}

interface ViewerKeys {
	done: () => void;
	step: (by: number) => void;
	setChosen: (to: ImageDestination['to']) => void;
}

/**
 * Registered with no modifiers (or only Shift, for the letters), so a Ctrl,
 * Alt or Cmd shortcut matches none of these and falls through. Returning false
 * stops the key's default, so an arrow steps pictures even with focus on a
 * radio button that would otherwise move its own choice.
 */
function registerKeys(scope: Scope, keys: ViewerKeys): void {
	const moves: [string, () => void][] = [
		['Escape', keys.done],
		['ArrowLeft', () => keys.step(-1)],
		['ArrowRight', () => keys.step(1)],
	];
	for (const [key, run] of moves) {
		scope.register([], key, () => {
			run();
			return false;
		});
	}
	for (const [key, to] of Object.entries(KEY_CHOICES)) {
		// Both cases with and without Shift: Caps Lock or Shift still means the same letter.
		for (const variant of [key, key.toUpperCase()]) {
			for (const modifiers of [[], ['Shift']] as Modifier[][]) {
				scope.register(modifiers, variant, (evt) => {
					// A held key repeats; setting the same destination over and over only spams the announcement.
					if (!evt.repeat) keys.setChosen(to);
					return false;
				});
			}
		}
	}
}

interface ViewerParts {
	viewer: HTMLElement;
	name: HTMLElement;
	file: HTMLElement;
	count: HTMLElement;
	close: HTMLButtonElement;
	prev: HTMLButtonElement;
	next: HTMLButtonElement;
	frame: HTMLElement;
	img: HTMLImageElement;
	live: HTMLElement;
	choices: HTMLElement;
	/** The "Picture not found" words, while the shown picture will not load. */
	broken: HTMLElement | null;
}

function iconButton(parent: HTMLElement, label: string, icon: string, title = label): HTMLButtonElement {
	const button = parent.createEl('button', {
		cls: 'clickable-icon tome-connector-icon-btn',
		attr: { type: 'button', 'aria-label': label, title },
	});
	setIcon(button, icon);
	return button;
}

function renderViewer(modalEl: HTMLElement): ViewerParts {
	const viewer = modalEl.createDiv({
		cls: 'tome-connector-image-viewer',
		attr: { role: 'group', 'aria-label': 'Enlarged picture' },
	});
	const head = viewer.createDiv({ cls: 'tome-connector-image-viewer-head' });
	const title = head.createDiv({ cls: 'tome-connector-image-viewer-title' });
	const name = title.createDiv({ cls: 'tome-connector-image-viewer-name', attr: { dir: 'auto' } });
	const file = title.createDiv({ cls: 'tome-connector-adventure-sub tome-connector-image-viewer-file' });
	const count = head.createSpan({ cls: 'tome-connector-image-viewer-count' });
	const close = iconButton(head, 'Back to all pictures', 'x', 'Back (Esc)');

	const stage = viewer.createDiv({ cls: 'tome-connector-image-viewer-stage' });
	const prev = iconButton(stage, 'Previous picture', 'chevron-left');
	const frame = stage.createDiv({ cls: 'tome-connector-image-viewer-frame' });
	const img = frame.createEl('img');
	const next = iconButton(stage, 'Next picture', 'chevron-right');
	// Tells a screen reader which picture stepping landed on.
	const live = viewer.createDiv({ cls: 'tome-connector-visually-hidden', attr: { 'aria-live': 'polite' } });

	const foot = viewer.createDiv({ cls: 'tome-connector-image-viewer-foot' });
	const choices = foot.createDiv();
	renderHint(foot.createSpan({ cls: 'tome-connector-image-viewer-hint' }));
	return { viewer, name, file, count, close, prev, next, frame, img, live, choices, broken: null };
}

function renderHint(hint: HTMLElement): void {
	const groups: [string[], string][] = [
		[['←', '→'], 'step'],
		[['M', 'P', 'S'], 'set'],
		[['Esc'], 'back'],
	];
	groups.forEach(([keys, does], group) => {
		keys.forEach((key, i) => {
			if (i > 0) hint.createSpan({ text: ' ' });
			hint.createEl('kbd', { text: key });
		});
		// A non-breaking space widens the gap between groups, as the demo spaces them.
		hint.createSpan({ text: group < groups.length - 1 ? ` ${does}${NBSP} ` : ` ${does}` });
	});
}

function showPicture(
	app: App,
	parts: ViewerParts,
	items: PlannedImage[],
	index: number,
	onChoose: (to: ImageDestination['to']) => void,
): void {
	const image = items[index]!;
	const position = `${index + 1} of ${items.length}`;
	const destination = IMAGE_OPTIONS.find((option) => option.value === image.chosen.to)?.label ?? '';
	const focused = activeDocument.activeElement;
	const choiceHadFocus = parts.choices.contains(focused);

	parts.name.setText(image.label);
	parts.file.setText(image.dmPath + (image.playerPath ? ' · has a player version' : ''));
	parts.count.setText(position);
	parts.live.setText(`${image.label}, ${position}, ${destination}`);
	parts.img.src = app.vault.adapter.getResourcePath(normalizePath(image.dmPath));
	parts.img.alt = image.label;
	parts.prev.disabled = index === 0;
	parts.next.disabled = index === items.length - 1;

	parts.choices.empty();
	const look = { group: 'tome-connector-image-seg', option: '', label: `Send ${image.label} as` };
	const radios = renderChoices(parts.choices, IMAGE_OPTIONS, image.chosen.to, onChoose, look);

	// Redrawing the control, or disabling the button in use, would otherwise drop focus out of the view.
	if (choiceHadFocus) {
		radios.find((radio) => radio.checked)?.focus();
	} else if ((focused === parts.prev && parts.prev.disabled) || (focused === parts.next && parts.next.disabled)) {
		parts.close.focus();
	}
}

/** Swaps the browser's broken-image icon for words naming the file, or clears them when `dmPath` is null. */
function showBroken(parts: ViewerParts, dmPath: string | null): void {
	parts.frame.toggleClass('is-broken', dmPath !== null);
	parts.broken?.remove();
	parts.broken =
		dmPath === null
			? null
			: parts.frame.createSpan({ cls: 'tome-connector-image-broken', text: `Picture not found: ${dmPath}` });
}
