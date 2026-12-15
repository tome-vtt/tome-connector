import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from 'obsidian';
import type { PlannedImage } from '../src/adventure/adventurePlan';
import { FakeEl, fakeFocus } from './fixtures/fakeDom';

/**
 * The "Cover image" row both import dialogs share. After "Change..." it shows
 * the same picture tiles as the adventure review grid, minus the Map / Prop /
 * Skip control: a "No cover" tile first, then one tile per picture, the
 * current cover marked, 50 at a time with "Show N more".
 */

vi.mock('obsidian', async () => (await import('./fixtures/fakeDom')).fakeObsidian);

const { renderCover, PAGE_SIZE } = await import('../src/coverPicker');

const app = {
	vault: { adapter: { getResourcePath: (path: string) => `app://vault/${path}` } },
} as unknown as App;

function image(label: string, playerPath: string | null = null): PlannedImage {
	return {
		key: label,
		label,
		dmPath: `Adventure/art/${label}.webp`,
		playerPath,
		suggested: { to: 'Prop' },
		chosen: { to: 'Prop' },
		resolvedId: null,
	};
}

function button(section: FakeEl, text: string): FakeEl {
	const found = section.all().find((el) => el.tag === 'button' && el.text === text);
	if (!found) throw new Error(`no ${text} button`);
	return found;
}

/** Draws the cover row for `images` with `coverKey` chosen, then opens the picker. */
function openPicker(images: PlannedImage[], coverKey: string | null) {
	const section = new FakeEl('div');
	const choice = { images, coverKey };
	renderCover(app, section as unknown as HTMLElement, choice);
	button(section, 'Change...').fire('click');
	return { section, choice };
}

describe('cover picker', () => {
	beforeEach(() => {
		fakeFocus.active = null;
	});

	it('shows a "No cover" tile first, then one picture tile per image with its name, in one grid', () => {
		const { section } = openPicker([image('Crypt'), image('Lantern', 'Adventure/art/Lantern-player.webp')], 'Crypt');

		const grids = section.find('tome-connector-image-grid');
		expect(grids).toHaveLength(1);
		expect(grids[0]!.hasClass('is-cover-picker')).toBe(true);
		const tiles = grids[0]!.find('tome-connector-image-tile');
		expect(tiles).toHaveLength(3);

		const none = tiles[0]!.find('tome-connector-image-pic')[0]!;
		expect(none.tag).toBe('button');
		expect(none.attrs.type).toBe('button');
		expect(none.hasClass('tome-connector-image-none')).toBe(true);
		expect(none.text).toBe('No cover');

		const crypt = tiles[1]!;
		expect(crypt.find('tome-connector-image-label')[0]!.text).toBe('Crypt');
		const pic = crypt.find('tome-connector-image-pic')[0]!;
		expect(pic.tag).toBe('button');
		expect(pic.attrs['aria-label']).toBe('Use Crypt as the cover');
		expect(pic.children.find((child) => child.tag === 'img')!.src).toBe('app://vault/Adventure/art/Crypt.webp');

		const lantern = tiles[2]!.find('tome-connector-image-pic')[0]!;
		expect(lantern.attrs['aria-label']).toBe('Use Lantern as the cover, has a player version');
		expect(lantern.find('tome-connector-image-badge')).toHaveLength(1);

		// No destination control: a cover tile only picks.
		expect(section.find('tome-connector-image-seg')).toHaveLength(0);
		// The old tiles and their scroll box are gone.
		expect(section.find('tome-connector-adventure-cover-picker')).toHaveLength(0);
		expect(section.find('tome-connector-adventure-cover-option')).toHaveLength(0);
	});

	it('replaces the Change... button with the picker, so it opens only once', () => {
		const { section } = openPicker([image('Crypt')], null);

		expect(section.all().some((el) => el.tag === 'button' && el.text === 'Change...')).toBe(false);
		expect(section.find('tome-connector-image-grid')).toHaveLength(1);
	});

	it('marks the current cover, and only it', () => {
		const { section } = openPicker([image('Crypt'), image('Lantern')], 'Lantern');

		const tiles = section.find('tome-connector-image-tile');
		expect(tiles.map((tile) => tile.hasClass('is-current'))).toEqual([false, false, true]);
		expect(tiles[2]!.find('tome-connector-image-pic')[0]!.attrs['aria-current']).toBe('true');
		expect(tiles[1]!.find('tome-connector-image-pic')[0]!.attrs['aria-current']).toBeUndefined();
	});

	it('marks the "No cover" tile when there is no cover', () => {
		const { section } = openPicker([image('Crypt')], null);

		const tiles = section.find('tome-connector-image-tile');
		expect(tiles.map((tile) => tile.hasClass('is-current'))).toEqual([true, false]);
	});

	it('sets the cover from a picture tile and closes the picker', () => {
		const { section, choice } = openPicker([image('Crypt'), image('Lantern')], 'Crypt');

		section.find('tome-connector-image-tile')[2]!.find('tome-connector-image-pic')[0]!.fire('click');

		expect(choice.coverKey).toBe('Lantern');
		expect(section.find('tome-connector-image-grid')).toHaveLength(0);
		const row = section.find('tome-connector-adventure-cover-row')[0]!;
		expect(row.allText()).toContain('Lantern');
		expect(button(section, 'Change...')).toBeDefined();
	});

	it('clears the cover from the "No cover" tile and closes the picker', () => {
		const { section, choice } = openPicker([image('Crypt')], 'Crypt');

		button(section, 'No cover').fire('click');

		expect(choice.coverKey).toBeNull();
		expect(section.find('tome-connector-image-grid')).toHaveLength(0);
		expect(section.find('tome-connector-adventure-cover-row')[0]!.allText()).toContain('No cover');
	});

	it("moves focus to the current cover's tile when the picker opens", () => {
		const { section } = openPicker([image('Crypt'), image('Lantern')], 'Crypt');

		expect(fakeFocus.active).toBe(section.find('tome-connector-image-tile')[1]!.find('tome-connector-image-pic')[0]);
	});

	it('moves focus to the "No cover" tile when the picker opens with no cover', () => {
		const { section } = openPicker([image('Crypt')], null);

		expect(fakeFocus.active).toBe(button(section, 'No cover'));
	});

	it('moves focus to the redrawn Change... button after picking a picture', () => {
		const { section } = openPicker([image('Crypt'), image('Lantern')], 'Crypt');

		section.find('tome-connector-image-tile')[2]!.find('tome-connector-image-pic')[0]!.fire('click');

		expect(fakeFocus.active).toBe(button(section, 'Change...'));
	});

	it('moves focus to the redrawn Change... button after picking "No cover"', () => {
		const { section } = openPicker([image('Crypt')], 'Crypt');

		button(section, 'No cover').fire('click');

		expect(fakeFocus.active).toBe(button(section, 'Change...'));
	});

	it('says "Picture not found" on a picture that will not load', () => {
		const { section } = openPicker([image('Crypt')], null);

		const pic = section.find('tome-connector-image-tile')[1]!.find('tome-connector-image-pic')[0]!;
		pic.children.find((child) => child.tag === 'img')!.fire('error');

		expect(pic.hasClass('is-broken')).toBe(true);
		expect(pic.find('tome-connector-image-broken')[0]!.text).toBe('Picture not found');
	});

	it('puts focus on the first newly drawn tile after "Show N more"', () => {
		const images = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => image(`Art ${i}`));
		const { section } = openPicker(images, null);

		button(section, 'Show 3 more').fire('click');

		expect(fakeFocus.active?.attrs['aria-label']).toBe(`Use Art ${PAGE_SIZE} as the cover`);
		expect(fakeFocus.active?.isIn(section)).toBe(true);
	});

	it('shows 50 pictures, then the rest after "Show N more", keeping one grid', () => {
		const images = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => image(`Art ${i}`));
		const { section } = openPicker(images, null);

		expect(section.find('tome-connector-image-tile')).toHaveLength(PAGE_SIZE + 1);
		button(section, 'Show 3 more').fire('click');

		expect(section.find('tome-connector-image-grid')).toHaveLength(1);
		expect(section.find('tome-connector-image-tile')).toHaveLength(PAGE_SIZE + 4);
		expect(section.find('tome-connector-show-more')).toHaveLength(0);
	});

	it('shows "No cover" and no Change... button when there are no pictures', () => {
		const section = new FakeEl('div');
		renderCover(app, section as unknown as HTMLElement, { images: [], coverKey: null });

		expect(section.allText()).toContain('No cover');
		expect(section.all().some((el) => el.tag === 'button')).toBe(false);
	});
});
