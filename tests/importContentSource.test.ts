import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type TomeConnectorPlugin from '../src/main';
import type { NoteSource } from '../src/scopeReader';

/**
 * The "Import a content source" dialog, driven the way a person drives it.
 *
 * `obsidian` has no runtime outside the app, so it is replaced by just enough of
 * `Modal`, `Setting` and `Notice` to type into a field, flip a toggle and press a
 * button. Everything between the vault and the request is the real code.
 */

type Field = { value: string; onChange: (value: string) => void };
type Toggle = { onChange: (on: boolean) => void };

/** What the open dialog shows: its text, fields, toggles and buttons. */
const shown = {
	texts: [] as string[],
	fields: new Map<string, Field>(),
	toggles: new Map<string, Toggle>(),
	buttons: new Map<string, () => void>(),
	/** Picture buttons, such as the cover picker's tiles, by their accessible name. */
	options: new Map<string, () => void>(),
};
const notices: string[] = [];
let opened: () => void = () => undefined;

vi.mock('obsidian', () => {
	const element = (): Record<string, unknown> => {
		const el: Record<string, unknown> = {
			empty: () => undefined,
			remove: () => undefined,
			addClass: () => undefined,
			setAttribute: () => undefined,
			focus: () => undefined,
			// Only a button is clickable here: a clickable div could not be reached by keyboard.
			addEventListener: () => undefined,
			createDiv: () => element(),
			createEl: (tag: string, info?: { text?: string; attr?: Record<string, string> }) => {
				if (info?.text !== undefined) shown.texts.push(info.text);
				const child = element();
				child.addEventListener = (_type: string, listener: () => void) => {
					if (tag !== 'button') return;
					if (info?.text !== undefined) shown.buttons.set(info.text, listener);
					// A picture button is named by its aria-label, as a screen reader names it.
					else if (info?.attr?.['aria-label'] !== undefined) shown.options.set(info.attr['aria-label'], listener);
				};
				return child;
			},
		};
		el.createSpan = (info?: { text?: string }) => (el.createEl as (tag: string, info?: unknown) => unknown)('span', info);
		return el;
	};

	class Modal {
		contentEl = element();
		constructor(readonly app: unknown) {}
		onOpen(): void {}
		onClose(): void {}
		open(): void {
			shown.texts = [];
			shown.fields.clear();
			shown.toggles.clear();
			shown.buttons.clear();
			shown.options.clear();
			this.onOpen();
			opened();
		}
		close(): void {
			this.onClose();
		}
	}

	class Setting {
		private name = '';
		constructor(readonly containerEl: unknown) {}
		setName(name: string): this {
			this.name = name;
			return this;
		}
		setDesc(): this {
			return this;
		}
		addDropdown(build: (menu: unknown) => void): this {
			const field: Field = { value: '', onChange: () => undefined };
			shown.fields.set(this.name, field);
			const menu = {
				addOption: () => menu,
				setValue: (value: string) => ((field.value = value), menu),
				onChange: (listener: (value: string) => void) => {
					field.onChange = (value) => ((field.value = value), listener(value));
					return menu;
				},
			};
			build(menu);
			return this;
		}
		addText(build: (text: unknown) => void): this {
			const field: Field = { value: '', onChange: () => undefined };
			// The box beside a dropdown ("Other") is its own field.
			shown.fields.set(shown.fields.has(this.name) ? `${this.name} (other)` : this.name, field);
			const text = {
				inputEl: { toggle: () => undefined },
				getValue: () => field.value,
				setPlaceholder: () => text,
				setValue: (value: string) => ((field.value = value), text),
				onChange: (listener: (value: string) => void) => {
					field.onChange = (value) => ((field.value = value), listener(value));
					return text;
				},
			};
			build(text);
			return this;
		}
		addToggle(build: (control: unknown) => void): this {
			const toggle: Toggle = { onChange: () => undefined };
			shown.toggles.set(this.name, toggle);
			const control = {
				setValue: () => control,
				onChange: (listener: (on: boolean) => void) => ((toggle.onChange = listener), control),
			};
			build(control);
			return this;
		}
	}

	class Notice {
		constructor(message: string) {
			notices.push(message);
		}
	}

	return { Modal, Setting, Notice, normalizePath: (path: string) => path };
});

/** The vault's pictures, and the cover read for each upload as `readImageAsDataUri` would read it. */
const pictures = new Set<string>();
const coversRead: { path: string; kind: string; downscale: boolean }[] = [];
vi.mock('../src/tomeImageEmbedding', () => ({
	readImageAsDataUri: (_app: unknown, path: string, kind: string, downscale: boolean) => {
		coversRead.push({ path, kind, downscale });
		return Promise.resolve('data:image/webp;base64,UklGRg==');
	},
}));

vi.mock('../src/tomeProgressNotice', () => ({
	TomeProgressNotice: class {
		setProgress(): void {}
		hide(): void {}
	},
}));
vi.mock('../src/tomeConnectorSettings', () => ({ getApiKey: () => '' }));

/** Each request body as text, its form parts readable by eye. */
const posted: string[] = [];
/** What Tome answers an import with. */
let answer = '{}';
vi.mock('../src/tomeApiClient', () => ({
	tomeHttp: {
		postMultipart: (_request: unknown, body: ArrayBuffer) => {
			posted.push(new TextDecoder().decode(body));
			return Promise.resolve({ ok: true, status: 201, id: null, message: null, retryable: false, text: answer });
		},
	},
}));

const srdSource =
	"*Source: Player's Handbook (2024) p. 185. Available in the <span title='Systems Reference Document (5.2)'>SRD</span> and the Free Rules (2024)*";

/** A 2014 domain filed under the 2024 Cleric, granting its first feature at level 1. */
const files: Record<string, { content: string; cssclass: string; tags: string[] }> = {
	'CLI/classes/cleric-phb-life-domain-phb.md': {
		cssclass: 'json5e-class',
		tags: ['ttrpg-cli/compendium/src/5e/phb', 'ttrpg-cli/subclass/cleric/life-domain'],
		content:
			"# Life Domain\n*Source: Player's Handbook p. 60*\n\n## Subclass Features\n\n" +
			'### Disciple of Life (Level 1)\n\nYour healing spells are more effective.\n\n' +
			'### Preserve Life (Level 2)\n\nYou channel divinity to heal.',
	},
	'CLI/feats/alert-xphb.md': {
		cssclass: 'json5e-feat',
		tags: ['ttrpg-cli/compendium/src/5e/xphb'],
		content: `# Alert\n${srdSource}\n\nYou gain the following benefits.\n\n**Initiative Proficiency.** You add your bonus.`,
	},
};

const vault: NoteSource = {
	paths: () => Object.keys(files),
	tags: (note) => (files[note.path]?.tags ?? []).map((tag) => `#${tag}`),
	read: (path) =>
		Promise.resolve({
			path,
			content: files[path]?.content ?? '',
			frontmatter: { cssclasses: [files[path]?.cssclass], tags: files[path]?.tags },
		}),
};
vi.mock('../src/vaultNotes', () => ({ vaultNotes: () => vault }));

const { runContentImport } = await import('../src/importContentSource');
const { describeReadKinds } = await import('../src/recognizers/compendium/package');

/** Enough of the app for the cover row: link resolution over {@link pictures}, and thumbnail URLs. */
const app = {
	metadataCache: {
		getFirstLinkpathDest: (link: string) => (pictures.has(link) ? { path: link } : null),
	},
	vault: { adapter: { getResourcePath: (path: string) => `app://vault/${path}` } },
};
const plugin = {
	app,
	settings: { baseUrl: 'http://tome.test', downscaleImages: true },
} as unknown as TomeConnectorPlugin;

/** Resolves when the dialog next opens, first time or reopened by a toggle. */
function nextOpen(): Promise<void> {
	return new Promise((resolve) => (opened = resolve));
}

function type(field: string, value: string): void {
	const shownField = shown.fields.get(field);
	if (!shownField) throw new Error(`No "${field}" field is shown.`);
	shownField.onChange(value);
}

function flip(name: string): void {
	const toggle = shown.toggles.get(name);
	if (!toggle) throw new Error(`No "${name}" toggle is shown.`);
	toggle.onChange(true);
}

describe('Import a content source', () => {
	let run: Promise<void> = Promise.resolve();

	beforeEach(() => {
		notices.length = 0;
		posted.length = 0;
		coversRead.length = 0;
		answer = '{}';
	});

	// One import at a time: a test that fails with the dialog open must still close it.
	afterEach(async () => {
		// The empty dialog offers Close instead.
		(shown.buttons.get('Cancel') ?? shown.buttons.get('Close'))?.();
		await run;
	});

	it.each(['Move early subclass features to level 3', 'Include SRD content'])(
		'keeps the typed fields when "%s" is ticked',
		async (toggle) => {
			const firstOpen = nextOpen();
			run = runContentImport(plugin, { kind: 'vault' });
			await firstOpen;

			type('Key', 'my-books');
			type('Name', 'My books');
			type('Licence', 'own-work');
			type('Attribution', 'Me');
			type('Version', '2.0.0');
			type('Publisher', 'Myself');

			const reopened = nextOpen();
			flip(toggle);
			await reopened;

			expect(shown.fields.get('Key')?.value).toBe('my-books');
			expect(shown.fields.get('Name')?.value).toBe('My books');
			expect(shown.fields.get('Licence')?.value).toBe('own-work');
			expect(shown.fields.get('Attribution')?.value).toBe('Me');
			expect(shown.fields.get('Version')?.value).toBe('2.0.0');
			expect(shown.fields.get('Publisher')?.value).toBe('Myself');

			shown.buttons.get('Import')?.();
			await run;

			expect(notices.join('\n')).not.toContain('Say what licence');
			expect(posted).toHaveLength(1);
			expect(posted[0]).toMatch(/name="license"\r\n\r\nown-work\r\n/);
			expect(posted[0]).toMatch(/name="key"\r\n\r\nmy-books\r\n/);
		},
	);

	it('offers the common licences and takes anything else under Other', async () => {
		const open = nextOpen();
		run = runContentImport(plugin, { kind: 'vault' });
		await open;

		// Book content arrives blank, and stays blank until the person picks one.
		expect(shown.fields.get('Licence')?.value).toBe('');
		shown.buttons.get('Import')?.();
		expect(notices.join('\n')).toContain('Say what licence');
		expect(posted).toHaveLength(0);

		type('Licence', 'other');
		type('Licence (other)', 'MyLicence-2');
		shown.buttons.get('Import')?.();
		await run;

		expect(posted[0]).toMatch(/name="license"\r\n\r\nMyLicence-2\r\n/);
	});

	it('shows a notice when the import fails unexpectedly', async () => {
		vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error('"CLI/gone.md" no longer exists in the vault.'));

		run = runContentImport(plugin, { kind: 'vault' });
		await run;

		expect(notices).toEqual(['Tome connector: "CLI/gone.md" no longer exists in the vault.']);
		expect(posted).toHaveLength(0);
	});

	it('names every kind the reader takes in the nothing-found text', () => {
		expect(describeReadKinds()).toBe('species, backgrounds, feats, spells, subclasses and equipment');
	});

	it('sends creatures to the folder menu entry that exists', async () => {
		files['CLI/bestiary/goblin.md'] = { cssclass: 'json5e-monster', tags: [], content: '# Goblin' };
		try {
			const open = nextOpen();
			run = runContentImport(plugin, { kind: 'vault' });
			await open;

			expect(shown.texts.join('\n')).toContain('"Import Library items to Tome"');
		} finally {
			delete files['CLI/bestiary/goblin.md'];
		}
	});

	/** A vault converted with no `tagPrefix`: the subclass tag arrives as `subclass/...`. */
	it('offers a subclass whose tags carry no ttrpg-cli/ prefix', async () => {
		const subclass = files['CLI/classes/cleric-phb-life-domain-phb.md']!;
		const prefixed = subclass.tags;
		subclass.tags = ['compendium/src/5e/phb', 'subclass/cleric/life-domain'];
		try {
			const open = nextOpen();
			run = runContentImport(plugin, { kind: 'folder', folder: { path: 'CLI/classes', name: 'classes' } });
			await open;

			expect(shown.texts.join('\n')).not.toContain('No compendium content');
			expect(shown.texts.join('\n')).toContain('1 subclass');
		} finally {
			subclass.tags = prefixed;
		}
	});

	/** A book's reading notes in its own folder; its entries in the shared ones. */
	it("defaults the key and name to the book when importing a book's folder", async () => {
		files['compendium/books/players-handbook-2024/intro.md'] = {
			cssclass: 'json5e-note',
			tags: ['ttrpg-cli/compendium/src/5e/xphb'],
			content: '# Introduction\n\nWelcome.',
		};
		files['CLI/feats/musician-xphb.md'] = {
			cssclass: 'json5e-feat',
			tags: ['ttrpg-cli/compendium/src/5e/xphb'],
			content: "# Musician\n*Source: Player's Handbook (2024) p. 202*\n\nYou gain the following benefits.\n\n**Encouraging Song.** You play.",
		};
		try {
			const open = nextOpen();
			run = runContentImport(plugin, {
				kind: 'folder',
				folder: { path: 'compendium/books/players-handbook-2024', name: 'players-handbook-2024' },
			});
			await open;

			expect(shown.texts.join('\n')).toContain('Found 1 feat in "Players Handbook 2024".');
			expect(shown.fields.get('Key')?.value).toBe('players-handbook-2024');
			expect(shown.fields.get('Name')?.value).toBe('Players Handbook 2024');
		} finally {
			delete files['compendium/books/players-handbook-2024/intro.md'];
			delete files['CLI/feats/musician-xphb.md'];
		}
	});

	it('names the book when its folder has no importable entries', async () => {
		files['compendium/books/dungeon-masters-guide-2024/intro.md'] = {
			cssclass: 'json5e-note',
			tags: ['compendium/src/5e/xdmg'],
			content: '# Introduction\n\nWelcome.',
		};
		try {
			const open = nextOpen();
			run = runContentImport(plugin, {
				kind: 'folder',
				folder: { path: 'compendium/books/dungeon-masters-guide-2024', name: 'dungeon-masters-guide-2024' },
			});
			await open;

			expect(shown.texts).toContain('No compendium content in "Dungeon Masters Guide 2024".');
		} finally {
			delete files['compendium/books/dungeon-masters-guide-2024/intro.md'];
		}
	});

	it('names the one book in full in the licence notice', async () => {
		const open = nextOpen();
		run = runContentImport(plugin, { kind: 'vault' });
		await open;

		expect(shown.texts.join('\n')).toContain("book content rather than SRD (Player's Handbook).");
	});

	it('shortens the licence notice for many books', async () => {
		const books = ['A', 'B', 'C', 'D', 'E', 'F'];
		for (const book of books) {
			files[`CLI/feats/${book}.md`] = {
				cssclass: 'json5e-feat',
				tags: [],
				content: `# Feat ${book}\n*Source: Book ${book} p. 1*\n\nA benefit.`,
			};
		}
		try {
			const open = nextOpen();
			run = runContentImport(plugin, { kind: 'vault' });
			await open;

			expect(shown.texts.join('\n')).toContain(
				"book content rather than SRD (Player's Handbook; Book A; Book B and 4 more).",
			);
		} finally {
			for (const book of books) delete files[`CLI/feats/${book}.md`];
		}
	});

	it('updates the counts and notices when a toggle changes them', async () => {
		const firstOpen = nextOpen();
		run = runContentImport(plugin, { kind: 'vault' });
		await firstOpen;

		expect(shown.texts.join('\n')).toContain('will not be offered');
		expect(shown.texts.join('\n')).toContain('1 more are SRD content');

		let reopened = nextOpen();
		flip('Move early subclass features to level 3');
		await reopened;
		expect(shown.texts.join('\n')).toContain('will be moved to level 3');

		reopened = nextOpen();
		flip('Include SRD content');
		await reopened;
		expect(shown.texts.join('\n')).toContain('1 feat');
		expect(shown.texts.join('\n')).not.toContain('more are SRD content');
	});
});

describe("A book's cover", () => {
	let run: Promise<void> = Promise.resolve();
	const book = 'compendium/books/players-handbook-2024';
	const bookScope = { kind: 'folder' as const, folder: { path: book, name: 'players-handbook-2024' } };

	beforeEach(() => {
		notices.length = 0;
		posted.length = 0;
		coversRead.length = 0;
		answer = '{}';
		// Scene art first in the book, a map, and the converter's cover file last: the filename wins.
		for (const path of [`${book}/img/dawn.webp`, `${book}/img/realm-map.webp`, `${book}/img/cover.webp`]) {
			pictures.add(path);
		}
		files[`${book}/intro.md`] = {
			cssclass: 'json5e-note',
			tags: ['ttrpg-cli/compendium/src/5e/xphb'],
			content:
				`# Introduction\n\n![Adventurers at dawn](${book}/img/dawn.webp)\n\n` +
				`![The realm map](${book}/img/realm-map.webp)\n\n![Front cover](${book}/img/cover.webp)`,
		};
		// Book content Tome does not already provide, so the dialog has something to import.
		files['CLI/feats/musician-xphb.md'] = {
			cssclass: 'json5e-feat',
			tags: ['ttrpg-cli/compendium/src/5e/xphb'],
			content: "# Musician\n*Source: Player's Handbook (2024) p. 202*\n\nYou gain the following benefits.\n\n**Encouraging Song.** You play.",
		};
	});

	afterEach(async () => {
		(shown.buttons.get('Cancel') ?? shown.buttons.get('Close'))?.();
		await run;
		pictures.clear();
		delete files[`${book}/intro.md`];
		delete files['CLI/feats/musician-xphb.md'];
	});

	async function openImport(scope: Parameters<typeof runContentImport>[1]): Promise<void> {
		const open = nextOpen();
		run = runContentImport(plugin, scope);
		await open;
	}

	async function importIt(): Promise<void> {
		type('Licence', 'own-work');
		shown.buttons.get('Import')?.();
		await run;
	}

	it('opens on the cover-named picture, and sends it downscaled as cover art', async () => {
		await openImport(bookScope);

		expect(shown.texts).toContain('Cover image');
		expect(shown.texts).toContain('Front cover');
		expect(shown.texts).not.toContain('No cover');
		expect(shown.buttons.has('Change...')).toBe(true);

		await importIt();

		expect(coversRead).toEqual([{ path: `${book}/img/cover.webp`, kind: 'cover', downscale: true }]);
		expect(posted[0]).toContain('name="cover"; filename="cover.webp"');
	});

	it('sends the cover at full size when downscaling is switched off', async () => {
		const settings = plugin.settings as { downscaleImages: boolean };
		settings.downscaleImages = false;
		try {
			await openImport(bookScope);
			await importIt();
		} finally {
			settings.downscaleImages = true;
		}

		expect(coversRead).toEqual([{ path: `${book}/img/cover.webp`, kind: 'cover', downscale: false }]);
	});

	it('sends no cover once "No cover" is chosen', async () => {
		await openImport(bookScope);

		shown.buttons.get('Change...')?.();
		shown.buttons.get('No cover')?.();
		// The row as redrawn after the click.
		expect(shown.texts.slice(shown.texts.lastIndexOf('Cover image'))).toEqual(['Cover image', 'No cover', 'Change...']);

		await importIt();

		expect(coversRead).toEqual([]);
		expect(posted).toHaveLength(1);
		expect(posted[0]).not.toContain('name="cover"');
	});

	it('sends the picture chosen under "Change..." instead of the default', async () => {
		await openImport(bookScope);

		shown.buttons.get('Change...')?.();
		shown.options.get('Use Adventurers at dawn as the cover')?.();
		expect(shown.texts.slice(shown.texts.lastIndexOf('Cover image'))).toEqual([
			'Cover image',
			'Adventurers at dawn',
			'Change...',
		]);

		await importIt();

		expect(coversRead).toEqual([{ path: `${book}/img/dawn.webp`, kind: 'cover', downscale: true }]);
	});

	it('keeps the chosen cover when a toggle reopens the dialog', async () => {
		await openImport(bookScope);
		shown.buttons.get('Change...')?.();
		shown.buttons.get('No cover')?.();

		const reopened = nextOpen();
		flip('Include SRD content');
		await reopened;

		expect(shown.texts).toContain('No cover');
		expect(shown.texts).not.toContain('Front cover');
	});

	it.each([
		['a folder', { kind: 'folder' as const, folder: { path: 'CLI/feats', name: 'feats' } }],
		['a tag', { kind: 'tag' as const, tag: 'ttrpg-cli/compendium/src/5e/xphb' }],
	])('shows "No cover" and sends none for %s with no pictures', async (_name, scope) => {
		await openImport(scope);

		expect(shown.texts).toContain('No cover');
		expect(shown.buttons.has('Change...')).toBe(false);

		await importIt();

		expect(posted).toHaveLength(1);
		expect(posted[0]).not.toContain('name="cover"');
	});

	it('still reports the import, with the warning, when Tome refuses the cover', async () => {
		answer = '{"id":"1","coverRefusal":{"message":"The cover was not saved: it is not a picture."}}';
		await openImport(bookScope);

		await importIt();

		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain('Tome connector: imported');
		expect(notices[0]).toContain('The cover was not saved: it is not a picture.');
	});

	it('reports the import with no warning when Tome stored the cover', async () => {
		answer = '{"id":"1","coverRefusal":null}';
		await openImport(bookScope);

		await importIt();

		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatch(/^Tome connector: imported .*Switch it on for a campaign in Tome to use it\.$/);
	});
});
