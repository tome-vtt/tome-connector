import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from 'obsidian';
import type { PlannedImage } from '../src/adventure/adventurePlan';
import { FakeEl, FakeKeymap, fakeFocus } from './fixtures/fakeDom';

/**
 * The large view of one picture in the adventure review dialog: opened from
 * a tile's picture, stepped through the group, and closed back onto the grid.
 * Driven through the dialog itself, with Obsidian's keymap reduced to its
 * scope stack (`FakeKeymap`), so a key press goes where Obsidian would send it.
 */

vi.mock('obsidian', async () => (await import('./fixtures/fakeDom')).fakeObsidian);
vi.mock('../src/tomeCampaigns', () => ({ renderCampaignSelector: () => undefined }));

const { AdventureReviewModal } = await import('../src/adventure/adventureReviewModal');

vi.stubGlobal('activeDocument', {
	get activeElement() {
		return fakeFocus.active;
	},
});

function image(label: string, to: PlannedImage['chosen']['to'], playerPath: string | null = null): PlannedImage {
	return {
		key: label,
		label,
		dmPath: `Adventure/maps/${label}.webp`,
		playerPath,
		suggested: { to },
		chosen: { to },
		resolvedId: null,
	};
}

let keymap: FakeKeymap;
let onDone: ReturnType<typeof vi.fn<(campaignId: string | null) => void>>;

beforeEach(() => {
	keymap = new FakeKeymap();
	onDone = vi.fn<(campaignId: string | null) => void>();
	fakeFocus.active = null;
});

/** Opens the dialog on one group of `items`, all suggested as maps. */
function openDialog(items: PlannedImage[]) {
	const app = {
		keymap,
		vault: { adapter: { getResourcePath: (path: string) => `app://vault/${path}` } },
	} as unknown as App;
	const plan = { folder: 'Adventure', title: 'The Hollow King', summary: null, chapters: [], entities: [], images: items, coverKey: null };
	const modal = new AdventureReviewModal(app, plan, { campaigns: [], campaignId: 'c1' }, onDone);
	modal.open();
	const modalEl = modal.modalEl as unknown as FakeEl;
	const contentEl = modal.contentEl as unknown as FakeEl;
	return {
		modal,
		modalEl,
		contentEl,
		pics: () => contentEl.find('tome-connector-image-pic'),
		tiles: () => contentEl.find('tome-connector-image-tile'),
		viewer: () => modalEl.find('tome-connector-image-viewer')[0],
	};
}

function part(viewer: FakeEl, cls: string): FakeEl {
	const found = viewer.find(cls)[0];
	if (!found) throw new Error(`no ${cls}`);
	return found;
}

function button(viewer: FakeEl, name: string): FakeEl {
	const found = viewer.all().find((el) => el.tag === 'button' && el.attrs['aria-label'] === name);
	if (!found) throw new Error(`no ${name} button`);
	return found;
}

function seg(viewer: FakeEl, label: string): FakeEl {
	const option = part(viewer, 'tome-connector-image-seg').children.find((el) => el.allText().includes(label));
	const radio = option?.children.find((el) => el.tag === 'input');
	if (!radio) throw new Error(`no ${label} choice`);
	return radio;
}

const crypt = () => image('Crypt', 'Map', 'Adventure/maps/Crypt (player).webp');

describe('the large picture view', () => {
	it('opens over the dialog on the clicked picture, without changing its destination', () => {
		const items = [crypt(), image('Barracks', 'Map'), image('Sewers', 'Map')];
		const { pics, viewer, contentEl, modalEl } = openDialog(items);
		expect(viewer()).toBeUndefined();

		pics()[1]!.fire('click');

		const view = viewer()!;
		expect(view.parent).toBe(modalEl);
		expect(view.attrs['aria-label']).toBe('Enlarged picture');
		expect(part(view, 'tome-connector-image-viewer-name').text).toBe('Barracks');
		expect(part(view, 'tome-connector-image-viewer-name').attrs.dir).toBe('auto');
		expect(part(view, 'tome-connector-image-viewer-file').text).toBe('Adventure/maps/Barracks.webp');
		expect(part(view, 'tome-connector-image-viewer-count').text).toBe('2 of 3');
		const img = part(view, 'tome-connector-image-viewer-frame').children.find((el) => el.tag === 'img')!;
		expect(img.src).toBe('app://vault/Adventure/maps/Barracks.webp');
		expect(img.alt).toBe('Barracks');
		expect(seg(view, 'Map').checked).toBe(true);
		expect(part(view, 'tome-connector-image-viewer-hint').allText()).toContain('Esc');
		expect(items.map((item) => item.chosen.to)).toEqual(['Map', 'Map', 'Map']);
		// The grid stays where it is, scroll and all, but out of Tab's reach.
		expect(contentEl.inert).toBe(true);
		expect(pics()).toHaveLength(3);
		expect(fakeFocus.active).toBe(button(view, 'Back to all pictures'));
	});

	it('names the player version beside the filename when the picture has one', () => {
		const { pics, viewer } = openDialog([crypt()]);
		pics()[0]!.fire('click');
		expect(part(viewer()!, 'tome-connector-image-viewer-file').text).toBe(
			'Adventure/maps/Crypt.webp · has a player version',
		);
	});

	it('steps with previous and next, disabling each at its end of the group, and announces each picture', () => {
		// One group (all suggested as maps), each already set to something different.
		const items = [crypt(), image('Barracks', 'Map'), image('Sewers', 'Map')];
		items[1]!.chosen = { to: 'Prop' };
		items[2]!.chosen = { to: 'skip' };
		const { pics, viewer } = openDialog(items);
		pics()[0]!.fire('click');
		const view = viewer()!;
		const prev = button(view, 'Previous picture');
		const next = button(view, 'Next picture');
		const live = view.all().find((el) => el.attrs['aria-live'] === 'polite')!;
		expect(prev.disabled).toBe(true);
		expect(next.disabled).toBe(false);

		next.fire('click');
		expect(part(view, 'tome-connector-image-viewer-count').text).toBe('2 of 3');
		expect(live.text).toBe('Barracks, 2 of 3, Prop');
		expect(seg(view, 'Prop').checked).toBe(true);

		next.fire('click');
		expect(live.text).toBe('Sewers, 3 of 3, Skip');
		expect(next.disabled).toBe(true);
		expect(prev.disabled).toBe(false);
		next.fire('click');
		expect(part(view, 'tome-connector-image-viewer-count').text).toBe('3 of 3');

		prev.fire('click');
		expect(part(view, 'tome-connector-image-viewer-name').text).toBe('Barracks');
	});

	it('steps with the arrow keys, taking them from the radio buttons, and stops at the ends', () => {
		const { pics, viewer } = openDialog([crypt(), image('Barracks', 'Map')]);
		pics()[0]!.fire('click');
		const count = () => part(viewer()!, 'tome-connector-image-viewer-count').text;

		expect(keymap.press('ArrowRight')).toEqual({ handled: true, prevented: true });
		expect(count()).toBe('2 of 2');
		keymap.press('ArrowRight');
		expect(count()).toBe('2 of 2');
		// A held arrow keeps stepping, one picture per repeat.
		expect(keymap.press('ArrowLeft', { repeat: true })).toEqual({ handled: true, prevented: true });
		expect(count()).toBe('1 of 2');
	});

	it("moves focus to the close button when the focused step button reaches the group's end", () => {
		const { pics, viewer } = openDialog([crypt(), image('Barracks', 'Map')]);
		pics()[0]!.fire('click');
		const next = button(viewer()!, 'Next picture');
		next.focus();
		next.fire('click');
		expect(fakeFocus.active).toBe(button(viewer()!, 'Back to all pictures'));
	});

	it("moves focus to the close button when the focused Previous button reaches the group's start", () => {
		const { pics, viewer } = openDialog([crypt(), image('Barracks', 'Map')]);
		pics()[1]!.fire('click');
		const prev = button(viewer()!, 'Previous picture');
		prev.focus();
		prev.fire('click');
		expect(fakeFocus.active).toBe(button(viewer()!, 'Back to all pictures'));
	});

	it('disables both Previous and Next on a group of one picture', () => {
		const { pics, viewer } = openDialog([crypt()]);
		pics()[0]!.fire('click');
		expect(button(viewer()!, 'Previous picture').disabled).toBe(true);
		expect(button(viewer()!, 'Next picture').disabled).toBe(true);
	});

	it("keeps Tab off the dialog's own close button hidden under it, and gives it back on close", () => {
		const { modal, modalEl, pics, viewer } = openDialog([crypt(), image('Barracks', 'Map')]);
		const dialogClose = modalEl.find('modal-close-button')[0]!;
		pics()[0]!.fire('click');
		expect(dialogClose.inert).toBe(true);
		expect(viewer()!.inert).toBe(false);

		keymap.press('Escape');
		expect(dialogClose.inert).toBe(false);

		pics()[0]!.fire('click');
		modal.close();
		expect(dialogClose.inert).toBe(false);
	});

	it('leaves a part of the dialog that was already inert still inert when it closes', () => {
		const { modalEl, pics } = openDialog([crypt()]);
		const dialogClose = modalEl.find('modal-close-button')[0]!;
		dialogClose.inert = true;
		pics()[0]!.fire('click');
		keymap.press('Escape');
		expect(dialogClose.inert).toBe(true);
	});

	it("sets the shown picture's destination from its Map / Prop / Skip control and the M, P and S keys", () => {
		const items = [crypt(), image('Barracks', 'Map')];
		const { pics, viewer } = openDialog(items);
		pics()[1]!.fire('click');
		const view = viewer()!;
		const live = view.all().find((el) => el.attrs['aria-live'] === 'polite')!;

		seg(view, 'Prop').fire('change');
		expect(items[1]!.chosen).toEqual({ to: 'Prop' });

		expect(keymap.press('s')).toEqual({ handled: true, prevented: true });
		expect(items[1]!.chosen).toEqual({ to: 'skip' });
		expect(seg(view, 'Skip').checked).toBe(true);
		expect(live.text).toBe('Barracks, 2 of 2, Skip');
		keymap.press('M', { shiftKey: true });
		expect(items[1]!.chosen).toEqual({ to: 'Map' });
		keymap.press('S');
		expect(items[1]!.chosen).toEqual({ to: 'skip' });
		keymap.press('m');
		expect(items[1]!.chosen).toEqual({ to: 'Map' });
		keymap.press('p');
		expect(items[1]!.chosen).toEqual({ to: 'Prop' });
		expect(items[0]!.chosen).toEqual({ to: 'Map' });
	});

	it('keeps focus on the destination control when a key changes it', () => {
		const { pics, viewer } = openDialog([crypt()]);
		pics()[0]!.fire('click');
		seg(viewer()!, 'Map').focus();
		keymap.press('s');
		expect(fakeFocus.active).toBe(seg(viewer()!, 'Skip'));
	});

	it('ignores a held M, P or S, and lets Ctrl, Alt and Cmd shortcuts pass through', () => {
		const items = [crypt()];
		const { pics } = openDialog(items);
		pics()[0]!.fire('click');

		keymap.press('s', { repeat: true });
		expect(items[0]!.chosen).toEqual({ to: 'Map' });
		for (const held of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
			expect(keymap.press('s', held).handled).toBe(false);
		}
		expect(items[0]!.chosen).toEqual({ to: 'Map' });
	});

	it('closes on Escape without closing the dialog, redrawing the grid and focusing the last picture shown', () => {
		const items = [crypt(), image('Barracks', 'Map'), image('Sewers', 'Map')];
		const { modal, pics, tiles, viewer, contentEl } = openDialog(items);
		pics()[0]!.fire('click');
		keymap.press('ArrowRight');
		keymap.press('s');

		expect(keymap.press('Escape')).toEqual({ handled: true, prevented: true });

		expect(viewer()).toBeUndefined();
		expect(onDone).not.toHaveBeenCalled();
		expect(keymap.stack).toEqual([modal.scope]);
		expect(contentEl.inert).toBe(false);
		expect(tiles()[1]!.hasClass('is-skipped')).toBe(true);
		expect(fakeFocus.active).toBe(pics()[1]);
		// The next Escape is the dialog's own again.
		keymap.press('Escape');
		expect(onDone).toHaveBeenCalledWith(null);
	});

	it('closes from its close button the same way', () => {
		const items = [crypt(), image('Barracks', 'Map')];
		const { modal, pics, viewer, contentEl } = openDialog(items);
		pics()[1]!.fire('click');
		button(viewer()!, 'Back to all pictures').fire('click');

		expect(viewer()).toBeUndefined();
		expect(keymap.stack).toEqual([modal.scope]);
		expect(contentEl.inert).toBe(false);
		expect(fakeFocus.active).toBe(pics()[1]);
	});

	it('leaves no keyboard listener behind when the whole dialog closes with the view open', () => {
		const items = [crypt(), image('Barracks', 'Map')];
		const { modal, pics } = openDialog(items);
		pics()[0]!.fire('click');

		modal.close();

		expect(keymap.stack).toEqual([]);
		expect(keymap.press('ArrowRight').handled).toBe(false);
		expect(onDone).toHaveBeenCalledWith(null);
	});

	it('says "Picture not found" with the filename when the picture fails to load, and clears it on the next', () => {
		const { pics, viewer } = openDialog([image('Lost handout', 'Map'), image('Barracks', 'Map')]);
		pics()[0]!.fire('click');
		const frame = part(viewer()!, 'tome-connector-image-viewer-frame');
		const img = frame.children.find((el) => el.tag === 'img')!;

		img.fire('error');
		expect(frame.hasClass('is-broken')).toBe(true);
		expect(part(frame, 'tome-connector-image-broken').text).toBe('Picture not found: Adventure/maps/Lost handout.webp');

		keymap.press('ArrowRight');
		img.fire('load');
		expect(frame.hasClass('is-broken')).toBe(false);
		expect(frame.find('tome-connector-image-broken')).toHaveLength(0);
	});

	it('keeps the tiles "Show N more" already drew when it closes', () => {
		const items = Array.from({ length: 120 }, (_, i) => image(`Room ${i + 1}`, 'Map'));
		const { contentEl, pics } = openDialog(items);
		contentEl.all().find((el) => el.text === 'Show 50 more')!.fire('click');
		expect(pics()).toHaveLength(100);

		pics()[0]!.fire('click');
		keymap.press('Escape');

		expect(pics()).toHaveLength(100);
		expect(fakeFocus.active).toBe(pics()[0]);
	});

	it('steps past the tiles drawn so far, and draws enough on close to focus the last picture shown', () => {
		const items = Array.from({ length: 60 }, (_, i) => image(`Room ${i + 1}`, 'Map'));
		const { pics, viewer } = openDialog(items);
		expect(pics()).toHaveLength(50);
		pics()[49]!.fire('click');
		keymap.press('ArrowRight');
		expect(part(viewer()!, 'tome-connector-image-viewer-count').text).toBe('51 of 60');

		keymap.press('Escape');

		expect(pics()).toHaveLength(60);
		expect(fakeFocus.active).toBe(pics()[50]);
	});
});
