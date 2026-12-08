import { describe, expect, it } from 'vitest';

import { scanCompendium, suggestedKey, suggestedName, uploadPackage, type ImportHttp } from '../src/contentImport';
import { isEmpty } from '../src/recognizers/compendium/package';
import { describeScope, type NoteSource } from '../src/scopeReader';
import type { SendResult } from '../src/tomeHttp';

const srdSource =
	"*Source: Player's Handbook (2024) p. 185. Available in the <span title='Systems Reference Document (5.2)'>SRD</span> and the Free Rules (2024)*";

const files: Record<string, string> = {
	'CLI/feats/alert-xphb.md': `# Alert\n${srdSource}\n\nYou gain the following benefits.\n\n**Initiative Proficiency.** You add your bonus.`,
	'CLI/races/aasimar-xphb.md': `# Aasimar\n${srdSource}\n\n- **Size**: Medium\n- **Speed**: 30 ft.\n\n## Traits\n\n### Darkvision\n\nYou see.\n\n## Description\n\nCelestial blood.`,
};
const cssClasses: Record<string, string> = {
	'CLI/feats/alert-xphb.md': 'json5e-feat',
	'CLI/races/aasimar-xphb.md': 'json5e-race',
};

function vault(): NoteSource & { reads: string[] } {
	const reads: string[] = [];
	return {
		reads,
		paths: () => Object.keys(files),
		tags: () => [],
		read: (path) => {
			reads.push(path);
			return Promise.resolve({
				path,
				content: files[path] ?? '',
				frontmatter: { cssclasses: [cssClasses[path]], tags: ['ttrpg-cli/compendium/src/5e/xphb'] },
			});
		},
	};
}

const scope = { kind: 'vault' as const };

describe('scanCompendium', () => {
	it('reports what the scope holds, counting SRD content Tome already ships as left out', async () => {
		const scan = await scanCompendium(vault(), scope);
		const report = scan.assemble({});
		expect(isEmpty(report)).toBe(true);
		expect(report.alreadyShipped).toBe(2);
	});

	it('rebuilds the report for a toggle without reading the vault again', async () => {
		const source = vault();
		const scan = await scanCompendium(source, scope);
		const withSrd = scan.assemble({ includeSrdContent: true });

		expect(withSrd.counts).toMatchObject({ feats: 1, species: 1 });
		expect(source.reads).toHaveLength(2);
	});

	it('reports read progress', async () => {
		const progress: [number, number][] = [];
		await scanCompendium(vault(), scope, (done, total) => progress.push([done, total]));
		expect(progress).toEqual([
			[1, 2],
			[2, 2],
		]);
	});
});

describe('uploadPackage', () => {
	const manifest = { key: 'my-books', name: 'My books', license: 'CC-BY-4.0' };
	const reply = (result: Partial<SendResult>): SendResult => ({
		ok: false,
		status: 0,
		id: null,
		message: null,
		retryable: false,
		...result,
	});

	async function report() {
		return (await scanCompendium(vault(), scope)).assemble({ includeSrdContent: true });
	}

	it('posts one multipart request carrying the manifest and the package under the manifest key', async () => {
		const sent: { path: string; body: string; contentType: string }[] = [];
		const http: ImportHttp = (path, body, contentType) => {
			sent.push({ path, body: new TextDecoder().decode(body), contentType });
			return Promise.resolve(reply({ ok: true, status: 200 }));
		};

		const outcome = await uploadPackage(http, manifest, await report());

		expect(outcome).toEqual({ ok: true });
		expect(sent).toHaveLength(1);
		expect(sent[0]?.contentType).toContain('multipart/form-data');
		expect(sent[0]?.body).toContain('my-books');
		expect(sent[0]?.body).toContain('Alert');
	});

	it("reports the server's own refusal", async () => {
		const http: ImportHttp = () => Promise.resolve(reply({ status: 403, message: 'Plan limit reached.' }));
		expect(await uploadPackage(http, manifest, await report())).toEqual({
			ok: false,
			message: 'Plan limit reached.',
		});
	});

	it('names the status when the server gave no explanation', async () => {
		const http: ImportHttp = () => Promise.resolve(reply({ status: 500 }));
		expect(await uploadPackage(http, manifest, await report())).toEqual({
			ok: false,
			message: 'import failed (500)',
		});
	});

	it('reports a thrown error, handing it back for logging', async () => {
		const boom = new Error('socket closed');
		const http: ImportHttp = () => Promise.reject(boom);
		expect(await uploadPackage(http, manifest, await report())).toEqual({
			ok: false,
			message: 'socket closed',
			thrown: boom,
		});
	});
});

/**
 * A vault converted from two books: each book's reading notes in a folder of its
 * own, every book's feats in one shared folder.
 */
function twoBookVault(prefix: string): NoteSource & { reads: string[] } {
	const notes: Record<string, { cssclass: string; source: string; content: string }> = {
		'compendium/books/players-handbook-2024/01-introduction.md': {
			cssclass: 'json5e-note',
			source: 'xphb',
			content: '# Introduction\n\nWelcome.',
		},
		'compendium/books/players-handbook-2024/02-feats.md': {
			cssclass: 'json5e-note',
			source: 'xphb',
			content: '# Feats\n\nFeats are special.',
		},
		'compendium/books/world-of-warcraft/01-azeroth.md': {
			cssclass: 'json5e-note',
			source: 'wow',
			content: '# Azeroth\n\nA world.',
		},
		'compendium/feats/alert-xphb.md': {
			cssclass: 'json5e-feat',
			source: 'xphb',
			content: `# Alert\n${srdSource}\n\nYou gain the following benefits.\n\n**Initiative Proficiency.** You add your bonus.`,
		},
		'compendium/feats/musician-xphb.md': {
			cssclass: 'json5e-feat',
			source: 'xphb',
			content: "# Musician\n*Source: Player's Handbook (2024) p. 202*\n\nYou gain the following benefits.\n\n**Encouraging Song.** You play.",
		},
		'compendium/feats/brewmaster-wow.md': {
			cssclass: 'json5e-feat',
			source: 'wow',
			content: '# Brewmaster\n*Source: World of Warcraft p. 10*\n\nYou gain the following benefits.\n\n**Brew.** You brew.',
		},
	};
	const tagsOf = (path: string): string[] => [`${prefix}compendium/src/5e/${notes[path]?.source ?? ''}`];
	const reads: string[] = [];
	return {
		reads,
		paths: () => Object.keys(notes),
		tags: (note) => tagsOf(note.path).map((tag) => `#${tag}`),
		read: (path) => {
			reads.push(path);
			return Promise.resolve({
				path,
				content: notes[path]?.content ?? '',
				frontmatter: { cssclasses: [notes[path]?.cssclass], tags: tagsOf(path) },
			});
		},
	};
}

const bookFolder = (name: string) => ({
	kind: 'folder' as const,
	folder: { path: `compendium/books/${name}`, name },
});

describe.each(['ttrpg-cli/', '', '5e/'])('scanCompendium on a book folder (tag prefix "%s")', (prefix) => {
	it("imports the book's entries from every folder, and no other book's", async () => {
		const scan = await scanCompendium(twoBookVault(prefix), bookFolder('players-handbook-2024'));
		const report = scan.assemble({ includeSrdContent: true });

		expect(report.counts).toMatchObject({ feats: 2 });
		expect(report.package.feats?.map((feat) => feat.name).sort()).toEqual(['Alert', 'Musician']);
	});

	it('names the book as the scope, with the key and name defaulting to it', async () => {
		const scan = await scanCompendium(twoBookVault(prefix), bookFolder('players-handbook-2024'));

		expect(describeScope(scan.scope)).toBe('"Players Handbook 2024"');
		expect(suggestedKey(scan.scope)).toBe('players-handbook-2024');
		expect(suggestedName(scan.scope)).toBe('Players Handbook 2024');
	});

	it('reads each note in the vault at most once', async () => {
		const source = twoBookVault(prefix);
		await scanCompendium(source, bookFolder('players-handbook-2024'));

		expect([...source.reads].sort()).toEqual(source.paths().sort());
	});

	it('reports progress through the folder, then across the vault for the book', async () => {
		const progress: [number, number][] = [];
		await scanCompendium(twoBookVault(prefix), bookFolder('players-handbook-2024'), (done, total) =>
			progress.push([done, total]),
		);

		expect(progress).toEqual([
			[1, 2],
			[2, 2],
			[1, 6],
			[2, 6],
			[3, 6],
			[4, 6],
			[5, 6],
			[6, 6],
		]);
	});
});

describe('scanCompendium on a book folder with a folder listing', () => {
	it('reads the folder as the book, whatever tags its listing carries', async () => {
		const source = twoBookVault('ttrpg-cli/');
		const listing = 'compendium/books/players-handbook-2024/index.md';
		const withListing: NoteSource = {
			...source,
			paths: () => [...source.paths(), listing],
			read: (path) =>
				path === listing
					? Promise.resolve({ path, content: '# Index', frontmatter: { cssclasses: ['json5e-index'] } })
					: source.read(path),
		};
		const scan = await scanCompendium(withListing, bookFolder('players-handbook-2024'));

		expect(describeScope(scan.scope)).toBe('"Players Handbook 2024"');
	});
});

describe('scanCompendium on an ordinary folder', () => {
	it('keeps a folder of compendium entries as the scope', async () => {
		const scope = { kind: 'folder' as const, folder: { path: 'compendium/feats', name: 'feats' } };
		const scan = await scanCompendium(twoBookVault('ttrpg-cli/'), scope);

		expect(scan.scope).toBe(scope);
		expect(scan.assemble({ includeSrdContent: true }).counts).toMatchObject({ feats: 3 });
	});

	it("keeps a folder of one book's entries as the scope", async () => {
		const scope = { kind: 'folder' as const, folder: { path: 'compendium/feats', name: 'feats' } };
		const source = twoBookVault('ttrpg-cli/');
		const oneBook: NoteSource = { ...source, paths: () => source.paths().filter((path) => !path.endsWith('-wow.md')) };
		const scan = await scanCompendium(oneBook, scope);

		expect(scan.scope).toBe(scope);
	});

	it('keeps a folder of reading notes from two books as the scope', async () => {
		const scope = { kind: 'folder' as const, folder: { path: 'compendium/books', name: 'books' } };
		const scan = await scanCompendium(twoBookVault('ttrpg-cli/'), scope);

		expect(scan.scope).toBe(scope);
		expect(describeScope(scan.scope)).toBe('"books"');
	});

	it('keeps a folder where one reading note carries no book tag as the scope', async () => {
		const scope = bookFolder('players-handbook-2024');
		const source = twoBookVault('ttrpg-cli/');
		const untagged: NoteSource = {
			...source,
			read: async (path) =>
				path.endsWith('02-feats.md')
					? { ...(await source.read(path)), frontmatter: { cssclasses: ['json5e-note'] } }
					: source.read(path),
		};
		const scan = await scanCompendium(untagged, scope);

		expect(scan.scope).toBe(scope);
	});
});

describe("scanCompendium collects a book's pictures for its cover", () => {
	/** The Player's Handbook folder, its notes embedding pictures as the converter writes them. */
	function illustratedBook(): NoteSource {
		const source = twoBookVault('ttrpg-cli/');
		const embeds: Record<string, string> = {
			'compendium/books/players-handbook-2024/01-introduction.md':
				'![Adventurers at dawn](compendium/books/players-handbook-2024/img/dawn.webp)\n\n![[cover.webp#center]]',
			'compendium/books/players-handbook-2024/02-feats.md':
				'![A map of the realm](compendium/books/players-handbook-2024/img/realm-map.webp)\n\n' +
				'![Adventurers at dawn](compendium/books/players-handbook-2024/img/dawn.webp)\n\n![Lost](img/missing.webp)',
		};
		return {
			...source,
			read: async (path) => {
				const note = await source.read(path);
				return { ...note, content: `${note.content}\n\n${embeds[path] ?? ''}` };
			},
		};
	}
	const vaultFiles = new Set([
		'compendium/books/players-handbook-2024/img/dawn.webp',
		'compendium/books/players-handbook-2024/img/realm-map.webp',
		'compendium/books/players-handbook-2024/img/cover.webp',
	]);
	/** Obsidian's link resolution, enough of it: a full path, or a bare filename anywhere. */
	const resolve = (link: string): string | null =>
		vaultFiles.has(link) ? link : ([...vaultFiles].find((path) => path.endsWith(`/${link}`)) ?? null);

	it('lists each picture the book folder embeds once, at its vault path', async () => {
		const scan = await scanCompendium(illustratedBook(), bookFolder('players-handbook-2024'), undefined, resolve);

		expect(scan.images.map((image) => [image.dmPath, image.label, image.suggested.to])).toEqual([
			['compendium/books/players-handbook-2024/img/dawn.webp', 'Adventurers at dawn', 'Prop'],
			['compendium/books/players-handbook-2024/img/cover.webp', 'cover', 'Prop'],
			['compendium/books/players-handbook-2024/img/realm-map.webp', 'A map of the realm', 'Map'],
		]);
	});

	it('passes each embed with the note it sits in, so a bare filename resolves as Obsidian would', async () => {
		const asked: [string, string][] = [];
		await scanCompendium(illustratedBook(), bookFolder('players-handbook-2024'), undefined, (link, from) => {
			asked.push([link, from]);
			return null;
		});

		expect(asked).toContainEqual(['cover.webp', 'compendium/books/players-handbook-2024/01-introduction.md']);
	});

	it('lists no pictures for a folder that is not a book', async () => {
		const scope = { kind: 'folder' as const, folder: { path: 'compendium/books', name: 'books' } };
		const scan = await scanCompendium(illustratedBook(), scope, undefined, resolve);

		expect(scan.images).toEqual([]);
	});
});

describe('uploadPackage with a cover', () => {
	const manifest = { key: 'my-books', name: 'My books', license: 'CC-BY-4.0' };
	const png = 'data:image/png;base64,iVBORw0KGgo=';
	const ok = (text: string) => ({ ok: true, status: 201, id: null, message: null, retryable: false, text });

	async function report() {
		return (await scanCompendium(vault(), scope)).assemble({ includeSrdContent: true });
	}

	it('sends the cover beside the package', async () => {
		const sent: string[] = [];
		const http: ImportHttp = (_path, body) => {
			sent.push(new TextDecoder().decode(body));
			return Promise.resolve(ok('{"id":"1"}'));
		};

		expect(await uploadPackage(http, manifest, await report(), png)).toEqual({ ok: true });
		expect(sent[0]).toContain('name="cover"; filename="cover.png"');
	});

	it('still succeeds, carrying the refusal, when Tome refuses the cover', async () => {
		const http: ImportHttp = () =>
			Promise.resolve(
				ok('{"id":"1","coverRefusal":{"message":"The cover was not saved: it is not a picture.","code":"cover"}}'),
			);

		expect(await uploadPackage(http, manifest, await report(), png)).toEqual({
			ok: true,
			coverRefusal: 'The cover was not saved: it is not a picture.',
		});
	});

	it.each([
		['a stored cover', '{"id":"1","coverRefusal":null}'],
		['a refusal with no message', '{"id":"1","coverRefusal":{"code":"cover"}}'],
		['a refusal whose message is not text', '{"id":"1","coverRefusal":{"message":7}}'],
	])('carries no refusal for %s', async (_name, answer) => {
		const http: ImportHttp = () => Promise.resolve(ok(answer));

		expect(await uploadPackage(http, manifest, await report(), png)).toEqual({ ok: true });
	});
});
