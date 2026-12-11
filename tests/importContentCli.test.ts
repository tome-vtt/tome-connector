import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

// Obsidian ships no runtime; these stand in for its frontmatter helpers as documented.
vi.mock('obsidian', () => {
	class TFile {
		constructor(public path: string) {}
	}
	const getFrontMatterInfo = (content: string) => {
		const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
		return match
			? { exists: true, frontmatter: match[1], contentStart: match[0].length }
			: { exists: false, frontmatter: '', contentStart: 0 };
	};
	const parseFrontMatterTags = (frontmatter: Record<string, unknown> | null) => {
		const tags = frontmatter?.tags;
		if (tags == null) return null;
		return (Array.isArray(tags) ? tags : (tags as string).split(/[,\s]+/)).map((tag) => `#${String(tag)}`);
	};
	return { TFile, getFrontMatterInfo, parseFrontMatterTags, parseYaml: parse };
});

import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { diskNotes } from '../cli/diskNotes';
import { importFolder } from '../cli/importContentSource';
import { scanCompendium, suggestedKey, suggestedName, uploadPackage } from '../src/contentImport';
import type { TomeRequest, TomeResponse } from '../src/tomeHttp';
import { vaultNotes } from '../src/vaultNotes';

const KEY = 'secret-key-4f9a';
const BOOK = 'books/world-of-warcraft';

/**
 * A converted book: its reading notes in its own folder, its feat in the shared compendium
 * folder, both carrying the book's source tag. An unrelated note sits beside them.
 */
const files: Record<string, string> = {
	[`${BOOK}/chapter-1.md`]:
		'---\ntags: [ttrpg-cli/compendium/src/5e/wow]\n---\n# Chapter 1\n\nThe brewmasters of the north. #lore\n',
	// Its tag as a plain string rather than a list, which Obsidian reads all the same.
	'compendium/feats/brewmaster-wow.md':
		'---\ncssclasses: [json5e-feat]\ntags: ttrpg-cli/compendium/src/5e/wow\n---\n' +
		'# Brewmaster\n*Source: World of Warcraft p. 12*\n\nYou gain the following benefits.\n\n' +
		'**Brew.** You brew a drink.\n',
	'compendium/feats/alert-other.md':
		'---\ncssclasses: [json5e-feat]\ntags: [ttrpg-cli/compendium/src/5e/other]\n---\n' +
		'# Alert\n*Source: Other Book p. 1*\n\nYou gain the following benefits.\n\n**Alert.** You are alert.\n',
};

let root: string;
let vault: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'import-cli-'));
	vault = join(root, 'vault');
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(vault, path)), { recursive: true });
		writeFileSync(join(vault, path), content);
	}
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Records each request and answers with `response`. */
function recording(response: TomeResponse = { status: 200, text: '{"id":"cs-1","coverRefusal":null}' }) {
	const requests: TomeRequest[] = [];
	return {
		requests,
		transport: (request: TomeRequest) => {
			requests.push(request);
			return Promise.resolve(response);
		},
	};
}

async function run(argv: string[], env: Record<string, string | undefined>, transport = recording().transport) {
	const lines: string[] = [];
	const code = await importFolder(argv, env, transport, (line) => lines.push(line));
	return { code, output: lines.join('\n') };
}

/** The request's form fields, with the package file as its text, in order. */
async function fields(body: string | ArrayBuffer | undefined, contentType: string | undefined) {
	const form = await new Response(body, { headers: { 'Content-Type': contentType ?? '' } }).formData();
	return Promise.all(
		[...form.entries()].map(async ([name, value]) => [name, typeof value === 'string' ? value : await value.text()]),
	);
}

/** The same notes as an Obsidian vault, for `vaultNotes`. */
function obsidianApp(): App {
	const tfiles = Object.keys(files).map((path) => new (TFile as unknown as new (path: string) => TFile)(path));
	return {
		vault: {
			getMarkdownFiles: () => tfiles,
			getAbstractFileByPath: (wanted: string) => tfiles.find((file) => file.path === wanted) ?? null,
			read: (file: TFile) => Promise.resolve(files[file.path] ?? ''),
		},
	} as unknown as App;
}

/** What the Obsidian dialog sends for the book folder, its defaults kept and the licence chosen. */
async function obsidianRequest() {
	const scan = await scanCompendium(vaultNotes(obsidianApp()), {
		kind: 'folder',
		folder: { path: BOOK, name: 'world-of-warcraft' },
	});
	const report = scan.assemble({});
	const manifest = {
		key: suggestedKey(scan.scope),
		name: suggestedName(scan.scope),
		version: '1.0.0',
		publisher: '',
		license: 'personal-use',
		attribution: report.suggested.attribution ?? '',
		url: '',
	};
	let sent: [ArrayBuffer, string] | null = null;
	await uploadPackage(
		(_, body, contentType) => {
			sent = [body, contentType];
			return Promise.resolve({ ok: true, status: 200, id: null, message: null, retryable: false });
		},
		manifest,
		report,
	);
	if (sent === null) throw new Error('nothing was sent');
	return fields(...(sent as [ArrayBuffer, string]));
}

describe('importFolder', () => {
	it('sends a book folder as the Obsidian path does, and says what it found and what Tome answered', async () => {
		const tome = recording();
		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
			tome.transport,
		);

		expect(code).toBe(0);
		expect(tome.requests).toHaveLength(1);
		const [request] = tome.requests;
		expect(request?.url).toBe('https://tome.test/api/ContentSources/import');
		expect(request?.headers['X-Api-Key']).toBe(KEY);
		expect(await fields(request?.body, request?.contentType)).toEqual(await obsidianRequest());
		expect(output).toContain('1 feat');
		expect(output).toContain('{"id":"cs-1","coverRefusal":null}');
		expect(output).not.toContain(KEY);
	});

	it('saves the request it sent to a file', async () => {
		const tome = recording();
		const saved = join(root, 'sent.multipart');

		const { code } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use', '--save', saved],
			{ TOME_API_KEY: KEY },
			tome.transport,
		);

		expect(code).toBe(0);
		expect(new Uint8Array(readFileSync(saved))).toEqual(new Uint8Array(tome.requests[0]?.body as ArrayBuffer));
	});

	it('refuses without an API key, sending nothing', async () => {
		const tome = recording();
		const { code, output } = await run([join(vault, BOOK), 'https://tome.test/', '--vault', vault], {}, tome.transport);

		expect(code).not.toBe(0);
		expect(output).toContain('TOME_API_KEY');
		expect(tome.requests).toHaveLength(0);
	});

	// fetch's refusal of a header value it cannot send describes the value, so such a key would reach the output.
	it.each(['abc\ndef', 'abc\u0000def', 'abc\u007fdef', 'abcĀdef'])('refuses a key holding %j, which no request header can carry, without echoing it', async (key) => {
		const tome = recording();
		const { code, output } = await run([join(vault, BOOK), 'https://tome.test/', '--vault', vault], { TOME_API_KEY: key }, tome.transport);

		expect(code).toBe(2);
		expect(output).toContain('TOME_API_KEY');
		expect(output).not.toContain('abc');
		expect(tome.requests).toHaveLength(0);
	});

	it('refuses a folder that does not exist', async () => {
		const { code, output } = await run([join(vault, 'books/missing'), 'https://tome.test/'], { TOME_API_KEY: KEY });

		expect(code).not.toBe(0);
		expect(output).toContain('There is no folder at');
		expect(output).not.toContain(KEY);
	});

	it('refuses a folder outside the vault it is given', async () => {
		const elsewhere = join(root, 'elsewhere');
		mkdirSync(elsewhere);

		const { code, output } = await run([elsewhere, 'https://tome.test/', '--vault', vault], { TOME_API_KEY: KEY });

		expect(code).not.toBe(0);
		expect(output).toContain('is not a folder inside');
	});

	it('leaves out notes in dot folders, as Obsidian does', async () => {
		mkdirSync(join(vault, '.trash'));
		writeFileSync(join(vault, '.trash/brewmaster-old.md'), files['compendium/feats/brewmaster-wow.md'] ?? '');

		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
		);

		expect(code).toBe(0);
		expect(output).toContain('Found 1 feat');
	});

	it('says Tome was never reached, with the cause, when the request fails', async () => {
		const unreachable = () =>
			Promise.reject(
				Object.assign(new TypeError('fetch failed'), { cause: new Error('self-signed certificate in certificate chain') }),
			);

		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
			unreachable,
		);

		expect(code).not.toBe(0);
		expect(output).toContain('Import failed before Tome answered: fetch failed: self-signed certificate in certificate chain');
		expect(output).not.toContain('refused');
	});

	it('finds a book entry tagged through tag: when it has no tags:', async () => {
		writeFileSync(
			join(vault, 'compendium/feats/tinker-wow.md'),
			'---\ncssclasses: [json5e-feat]\ntag: ttrpg-cli/compendium/src/5e/wow\n---\n' +
				'# Tinker\n*Source: World of Warcraft p. 13*\n\nYou gain the following benefits.\n\n**Tinker.** You tinker.\n',
		);

		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
		);

		expect(code).toBe(0);
		expect(output).toContain('Found 2 feats');
	});

	it('refuses a third positional argument with the usage, sending nothing', async () => {
		const tome = recording();
		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', 'extra', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
			tome.transport,
		);

		expect(code).toBe(2);
		expect(output).toContain('Usage');
		expect(tome.requests).toHaveLength(0);
	});

	it('refuses when the folder and server are not both given', async () => {
		const { code, output } = await run([join(vault, BOOK)], { TOME_API_KEY: KEY });

		expect(code).not.toBe(0);
		expect(output).toContain('Usage');
	});

	it('reports a refused upload and exits non-zero, without the key', async () => {
		const tome = recording({ status: 402, text: '{"detail":"You have reached the content source limit for your plan."}' });

		const { code, output } = await run(
			[join(vault, BOOK), 'https://tome.test/', '--vault', vault, '--license', 'personal-use'],
			{ TOME_API_KEY: KEY },
			tome.transport,
		);

		expect(code).not.toBe(0);
		expect(output).toContain('Tome refused the import: You have reached the content source limit for your plan.');
		expect(output).not.toContain(KEY);
	});

	it('stops before sending book content when no licence is given', async () => {
		const tome = recording();
		const { code, output } = await run([join(vault, BOOK), 'https://tome.test/', '--vault', vault], { TOME_API_KEY: KEY }, tome.transport);

		expect(code).not.toBe(0);
		expect(output).toContain('licence');
		expect(tome.requests).toHaveLength(0);
	});

	it('exits non-zero when the folder holds nothing to import', async () => {
		const empty = join(vault, 'notes');
		mkdirSync(empty);
		writeFileSync(join(empty, 'shopping.md'), '# Shopping\n\nBread.\n');
		const tome = recording();

		const { code, output } = await run([empty, 'https://tome.test/', '--license', 'own-work'], { TOME_API_KEY: KEY }, tome.transport);

		expect(code).not.toBe(0);
		expect(output).toContain('No compendium content');
		expect(tome.requests).toHaveLength(0);
	});
});

describe('diskNotes', () => {
	it('reads a frontmatter tag written with its # as that tag, not with a second #', async () => {
		writeFileSync(join(vault, 'hashed.md'), "---\ntags: ['#ttrpg-cli/compendium/src/5e/wow', lore]\n---\n# Hashed\n");
		const notes = diskNotes(vault);

		expect(notes.tags(await notes.read('hashed.md'))).toEqual(['#ttrpg-cli/compendium/src/5e/wow', '#lore']);
	});

	it('reads tags: over tag:, and leaves out the empty pieces of a tag string', async () => {
		writeFileSync(join(vault, 'both.md'), "---\ntags: 'lore, wow,'\ntag: other\n---\n# Both\n");
		const notes = diskNotes(vault);

		expect(notes.tags(await notes.read('both.md'))).toEqual(['#lore', '#wow']);
	});
});
