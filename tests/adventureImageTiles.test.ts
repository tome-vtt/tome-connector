import { describe, expect, it, vi } from 'vitest';

import type { App } from 'obsidian';
import type { PlannedImage } from '../src/adventure/adventurePlan';

/**
 * The adventure review dialog's picture tiles: one tile per image, each with
 * its own Map / Prop / Skip control, a greyed look when skipped, and a
 * "Picture not found" state when the vault file will not load.
 *
 * There is no DOM in these tests, so `FakeEl` stands in for the handful of
 * Obsidian element helpers the tiles use, and records listeners so a test can
 * fire the same `change` or `error` the browser would.
 */

vi.mock('obsidian', () => ({
	normalizePath: (path: string) => path,
	setIcon: (el: FakeEl, icon: string) => el.createEl('svg', { attr: { 'data-icon': icon } }),
	Modal: class {
		contentEl = new FakeEl('div');
		modalEl = new FakeEl('div');
		constructor(readonly app: unknown) {}
	},
}));
vi.mock('../src/tomeCampaigns', () => ({ renderCampaignSelector: () => undefined }));

interface ElInfo {
	cls?: string;
	text?: string;
	attr?: Record<string, string>;
}

class FakeEl {
	children: FakeEl[] = [];
	classes = new Set<string>();
	attrs: Record<string, string> = {};
	text = '';
	checked = false;
	src = '';
	loading = '';
	decoding = '';
	alt = '';
	private listeners = new Map<string, (() => void)[]>();

	constructor(readonly tag: string) {}

	createEl(tag: string, info?: ElInfo): FakeEl {
		return this.add(tag, info);
	}
	createDiv(info?: ElInfo): FakeEl {
		return this.add('div', info);
	}
	createSpan(info?: ElInfo): FakeEl {
		return this.add('span', info);
	}
	private add(tag: string, info: ElInfo = {}): FakeEl {
		const child = new FakeEl(tag);
		for (const cls of (info.cls ?? '').split(' ').filter(Boolean)) child.classes.add(cls);
		if (info.text !== undefined) child.text = info.text;
		Object.assign(child.attrs, info.attr ?? {});
		this.children.push(child);
		return child;
	}
	empty(): void {
		this.children = [];
	}
	addClass(cls: string): void {
		this.classes.add(cls);
	}
	toggleClass(cls: string, on: boolean): void {
		if (on) this.classes.add(cls);
		else this.classes.delete(cls);
	}
	hasClass(cls: string): boolean {
		return this.classes.has(cls);
	}
	addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void {
		const wrapped = options?.once
			? () => {
					this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== wrapped));
					listener();
				}
			: listener;
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), wrapped]);
	}
	fire(type: string): void {
		for (const listener of this.listeners.get(type) ?? []) listener();
	}
	/** Every descendant, depth first. */
	all(): FakeEl[] {
		return this.children.flatMap((child) => [child, ...child.all()]);
	}
	find(cls: string): FakeEl[] {
		return this.all().filter((el) => el.hasClass(cls));
	}
	allText(): string {
		return [this.text, ...this.children.map((child) => child.allText())].join(' ');
	}
}

const { renderImageTiles } = await import('../src/adventure/adventureImageTiles');
const { AdventureReviewModal } = await import('../src/adventure/adventureReviewModal');

const app = {
	vault: { adapter: { getResourcePath: (path: string) => `app://vault/${path}` } },
} as unknown as App;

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

function render(items: PlannedImage[]): FakeEl[] {
	const body = new FakeEl('div');
	renderImageTiles(app, body as unknown as HTMLElement, items);
	return body.find('tome-connector-image-tile');
}

/** The label element of `choice` inside a tile's destination control. */
function choice(tile: FakeEl, label: string): FakeEl {
	const seg = tile.find('tome-connector-image-seg')[0];
	const found = seg?.children.find((option) => option.allText().includes(label));
	if (!found) throw new Error(`no ${label} choice`);
	return found;
}

function radio(option: FakeEl): FakeEl {
	const input = option.children.find((child) => child.tag === 'input');
	if (!input) throw new Error('no radio');
	return input;
}

describe('adventure review picture tiles', () => {
	it('draws one tile per picture inside a grid, each with its name, picture and Map / Prop / Skip control', () => {
		const body = new FakeEl('div');
		renderImageTiles(app, body as unknown as HTMLElement, [image('Crypt', 'Map'), image('Lantern', 'Prop')]);

		expect(body.find('tome-connector-image-grid')).toHaveLength(1);
		const tiles = body.find('tome-connector-image-tile');
		expect(tiles).toHaveLength(2);

		const [crypt] = tiles;
		const label = crypt!.find('tome-connector-image-label')[0]!;
		expect(label.text).toBe('Crypt');
		expect(label.attrs.dir).toBe('auto');
		expect(label.attrs.title).toBe('Crypt\nAdventure/maps/Crypt.webp');
		const pic = crypt!.find('tome-connector-image-pic')[0]!;
		expect(pic.tag).toBe('button');
		expect(pic.attrs.type).toBe('button');
		expect(pic.attrs['aria-label']).toBe('Enlarge Crypt');
		expect(pic.attrs.title).toBe('Crypt\nAdventure/maps/Crypt.webp');
		const img = pic.children.find((child) => child.tag === 'img')!;
		expect(img.src).toBe('app://vault/Adventure/maps/Crypt.webp');
		expect(img.loading).toBe('lazy');

		const seg = crypt!.find('tome-connector-image-seg')[0]!;
		expect(seg.attrs.role).toBe('radiogroup');
		expect(seg.attrs['aria-label']).toBe('Send Crypt as');
		expect(seg.children.map((option) => option.allText().trim())).toEqual(['Map', 'Prop', 'Skip']);
		expect(radio(choice(crypt!, 'Map')).checked).toBe(true);
		expect(choice(crypt!, 'Map').hasClass('is-checked')).toBe(true);
	});

	it('changes only that picture when a tile is set to Prop, and moves the checked look', () => {
		const items = [image('Crypt', 'Map'), image('Barracks', 'Map')];
		const [crypt, barracks] = render(items);

		const prop = choice(crypt!, 'Prop');
		radio(prop).fire('change');

		expect(items[0]!.chosen).toEqual({ to: 'Prop' });
		expect(items[1]!.chosen).toEqual({ to: 'Map' });
		expect(prop.hasClass('is-checked')).toBe(true);
		expect(choice(crypt!, 'Map').hasClass('is-checked')).toBe(false);
		expect(choice(barracks!, 'Map').hasClass('is-checked')).toBe(true);
	});

	it('greys a tile set to Skip, and ungreys it when set back', () => {
		const items = [image('Crypt', 'Map')];
		const [crypt] = render(items);
		expect(crypt!.hasClass('is-skipped')).toBe(false);

		radio(choice(crypt!, 'Skip')).fire('change');
		expect(items[0]!.chosen).toEqual({ to: 'skip' });
		expect(crypt!.hasClass('is-skipped')).toBe(true);

		radio(choice(crypt!, 'Map')).fire('change');
		expect(crypt!.hasClass('is-skipped')).toBe(false);
	});

	it('draws a picture already set to Skip greyed', () => {
		const [border] = render([image('Page border', 'skip')]);
		expect(border!.hasClass('is-skipped')).toBe(true);
	});

	it('says "Picture not found" when the picture fails to load, keeping its name and control', () => {
		const items = [image('Lost handout', 'Prop')];
		const [tile] = render(items);
		const pic = tile!.find('tome-connector-image-pic')[0]!;
		const img = pic.children.find((child) => child.tag === 'img')!;
		expect(tile!.allText()).not.toContain('Picture not found');

		img.fire('error');

		expect(pic.hasClass('is-broken')).toBe(true);
		expect(pic.find('tome-connector-image-broken')[0]?.text).toBe('Picture not found');
		expect(tile!.find('tome-connector-image-label')[0]?.text).toBe('Lost handout');
		radio(choice(tile!, 'Skip')).fire('change');
		expect(items[0]!.chosen).toEqual({ to: 'skip' });
	});

	it('marks a picture that has a player version, and only that one', () => {
		const [withPlayer, without] = render([
			image('Crypt', 'Map', 'Adventure/maps/Crypt (player).webp'),
			image('Barracks', 'Map'),
		]);
		const badge = withPlayer!.find('tome-connector-image-badge')[0];
		expect(badge?.attrs.title).toBe('Has a player version');
		expect(without!.find('tome-connector-image-badge')).toHaveLength(0);
		// The button's own name hides the badge from a screen reader, so the name says it instead.
		expect(withPlayer!.find('tome-connector-image-pic')[0]?.attrs['aria-label']).toBe(
			'Enlarge Crypt, has a player version',
		);
		expect(without!.find('tome-connector-image-pic')[0]?.attrs['aria-label']).toBe('Enlarge Barracks');
	});

	it("gives each tile's control its own radio group, so choosing on one tile never unchecks another", () => {
		const [crypt, barracks] = render([image('Crypt', 'Map'), image('Barracks', 'Map')]);
		const nameOf = (tile: FakeEl) => radio(choice(tile, 'Map')).attrs.name;
		expect(nameOf(crypt!)).toBeTruthy();
		expect(nameOf(crypt!)).not.toBe(nameOf(barracks!));
		expect(radio(choice(crypt!, 'Skip')).attrs.name).toBe(nameOf(crypt!));
	});

	it('says "Picture not found" once, however many times loading fails', () => {
		const [tile] = render([image('Lost handout', 'Prop')]);
		const pic = tile!.find('tome-connector-image-pic')[0]!;
		const img = pic.children.find((child) => child.tag === 'img')!;
		img.fire('error');
		img.fire('error');
		expect(pic.find('tome-connector-image-broken')).toHaveLength(1);
	});

	it("sets every picture in a group from the group header's set-all pill, and redraws the tiles", () => {
		const items = [image('Crypt', 'Map'), image('Barracks', 'Map')];
		const plan = { folder: 'Adventure', title: 'The Hollow King', summary: null, chapters: [], entities: [], images: items, coverKey: null };
		const campaign = { campaigns: [], campaignId: 'c1' };
		const modal = new AdventureReviewModal(app, plan, campaign, () => undefined);
		modal.onOpen();

		const content = modal.contentEl as unknown as FakeEl;
		const group = content.find('tome-connector-adventure-group')[0]!;
		const setAllSkip = group
			.find('tome-connector-adventure-group-actions')[0]!
			.find('tome-connector-adventure-choice')
			.find((pill) => pill.allText().includes('Skip'))!;
		radio(setAllSkip).fire('change');

		expect(items.map((item) => item.chosen.to)).toEqual(['skip', 'skip']);
		const tiles = group.find('tome-connector-image-tile');
		expect(tiles).toHaveLength(2);
		for (const tile of tiles) {
			expect(tile.hasClass('is-skipped')).toBe(true);
			expect(choice(tile, 'Skip').hasClass('is-checked')).toBe(true);
		}
	});

	it('shows 50 tiles at a time, and the next 50 on "Show N more"', () => {
		const items = Array.from({ length: 120 }, (_, i) => image(`Room ${i + 1}`, 'Map'));
		const body = new FakeEl('div');
		renderImageTiles(app, body as unknown as HTMLElement, items);
		expect(body.find('tome-connector-image-tile')).toHaveLength(50);

		const more = body.all().find((el) => el.text === 'Show 50 more')!;
		more.fire('click');
		expect(body.find('tome-connector-image-tile')).toHaveLength(100);
		expect(body.all().some((el) => el.text === 'Show 20 more')).toBe(true);
	});
});
