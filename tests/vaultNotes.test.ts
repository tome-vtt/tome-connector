import { describe, expect, it, vi } from 'vitest';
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
import { readScope } from '../src/scopeReader';
import { vaultNotes } from '../src/vaultNotes';

const path = 'compendium/feats/brewmaster.md';

/**
 * A vault an outside tool rewrote behind Obsidian's back: the file on disk says
 * the 2024 source, while Obsidian's cached copy and metadata still hold the old one.
 */
function staleVault(): App {
	const file = new (TFile as unknown as new (path: string) => TFile)(path);
	const disk =
		'---\ntags: [compendium/src/5e/wow-2024]\nsource: World of Warcraft (2024)\n---\n' +
		'# Brewmaster\n\nYou brew. #homebrew\n\n```\n#not-a-tag\n```\n';
	const cached = '---\ntags: [compendium/src/5e/wow]\nsource: World of Warcraft\n---\n# Brewmaster\n';
	const staleCache = {
		frontmatter: { tags: ['compendium/src/5e/wow'], source: 'World of Warcraft' },
		tags: [],
	};
	return {
		vault: {
			getMarkdownFiles: () => [file],
			getAbstractFileByPath: (wanted: string) => (wanted === path ? file : null),
			read: async () => disk,
			cachedRead: async () => cached,
		},
		metadataCache: { getFileCache: () => staleCache, getCache: () => staleCache },
	} as unknown as App;
}

describe('vaultNotes on a note rewritten outside Obsidian', () => {
	it('packages the content and frontmatter on disk, not the stale cached copy', async () => {
		const note = await vaultNotes(staleVault()).read(path);

		expect(note.content).toContain('You brew.');
		expect(note.frontmatter).toEqual({
			tags: ['compendium/src/5e/wow-2024'],
			source: 'World of Warcraft (2024)',
		});
	});

	it("takes the note's tags from the same disk read, frontmatter and inline, skipping code", async () => {
		const notes = vaultNotes(staleVault());
		expect(notes.tags(await notes.read(path))).toEqual(['#compendium/src/5e/wow-2024', '#homebrew']);
	});

	it('takes no inline tag from inside the frontmatter', async () => {
		const app = staleVault();
		(app.vault as unknown as { read: () => Promise<string> }).read = async () =>
			'---\ntitle: Brew #notatag\n---\n# Brewmaster\n\nYou brew. #homebrew\n';
		const notes = vaultNotes(app);

		expect(notes.tags(await notes.read(path))).toEqual(['#homebrew']);
	});

	it('reads a note with no frontmatter as null frontmatter', async () => {
		const app = staleVault();
		(app.vault as unknown as { read: () => Promise<string> }).read = async () => '# Plain\n\nNo tags here.';

		const notes = vaultNotes(app);

		const note = await notes.read(path);
		expect(note.frontmatter).toBeNull();
		expect(notes.tags(note)).toEqual([]);
	});
});

describe('vaultNotes on a note whose frontmatter is not a map', () => {
	it.each([
		['broken YAML', '---\ntitle: Foo: Bar\n---\n# Note #kept\n'],
		['a bare string', '---\njust words\n---\n# Note #kept\n'],
		['a list', '---\n- a\n- b\n---\n# Note #kept\n'],
	])('reads %s as no frontmatter, as Obsidian does, and still finds body tags', async (_, disk) => {
		const app = staleVault();
		(app.vault as unknown as { read: () => Promise<string> }).read = async () => disk;
		const notes = vaultNotes(app);

		const note = await notes.read(path);
		expect(note.frontmatter).toBeNull();
		expect(notes.tags(note)).toEqual(['#kept']);
	});
});

describe('vaultNotes on a note that cannot be read', () => {
	it('fails a read of that note, so a note in scope is never silently dropped', async () => {
		const app = staleVault();
		(app.vault as unknown as { read: () => Promise<string> }).read = () =>
			Promise.reject(new Error('ENOENT: no such file'));

		await expect(vaultNotes(app).read(path)).rejects.toThrow('ENOENT');
		await expect(vaultNotes(app).read('compendium/feats/gone.md')).rejects.toThrow('no longer exists');
	});
});

describe('a tag scan over a vault holding a note that cannot be read', () => {
	it('still returns the notes in scope', async () => {
		const make = (at: string) => new (TFile as unknown as new (path: string) => TFile)(at);
		const files = [make('compendium/feats/brewmaster.md'), make('elsewhere/gone.md')];
		const app = {
			vault: {
				getMarkdownFiles: () => files,
				getAbstractFileByPath: (wanted: string) => files.find((file) => file.path === wanted) ?? null,
				read: (file: TFile) =>
					file.path === 'elsewhere/gone.md'
						? Promise.reject(new Error('ENOENT: no such file'))
						: Promise.resolve('---\ntags: [wow]\n---\n# Brewmaster\n'),
			},
		} as unknown as App;

		const notes = await readScope(vaultNotes(app), { kind: 'tag', tag: 'wow' });

		expect(notes.map((note) => note.path)).toEqual(['compendium/feats/brewmaster.md']);
	});

	it('still returns the notes in scope when Obsidian lists a note it can no longer find by path', async () => {
		const make = (at: string) => new (TFile as unknown as new (path: string) => TFile)(at);
		const listed = [make('compendium/feats/brewmaster.md'), make('elsewhere/gone.md')];
		const app = {
			vault: {
				getMarkdownFiles: () => listed,
				// The file is gone while Obsidian still lists it: the missed-watcher case.
				getAbstractFileByPath: (wanted: string) => (wanted === 'elsewhere/gone.md' ? null : listed[0]),
				read: () => Promise.resolve('---\ntags: [wow]\n---\n# Brewmaster\n'),
			},
		} as unknown as App;

		const notes = await readScope(vaultNotes(app), { kind: 'tag', tag: 'wow' });

		expect(notes.map((note) => note.path)).toEqual(['compendium/feats/brewmaster.md']);
	});
});

describe('a tag scan of the vault', () => {
	it('reads each note from disk once', async () => {
		const make = (at: string) => new (TFile as unknown as new (path: string) => TFile)(at);
		const files = [make('compendium/feats/brewmaster.md'), make('elsewhere/plain.md')];
		const reads: string[] = [];
		const app = {
			vault: {
				getMarkdownFiles: () => files,
				getAbstractFileByPath: (wanted: string) => files.find((file) => file.path === wanted) ?? null,
				read: (file: TFile) => {
					reads.push(file.path);
					return Promise.resolve(
						file.path.startsWith('compendium') ? '---\ntags: [wow]\n---\n# Brewmaster\n' : '# Plain\n',
					);
				},
			},
		} as unknown as App;

		const notes = await readScope(vaultNotes(app), { kind: 'tag', tag: 'wow' });

		expect(notes.map((note) => note.path)).toEqual(['compendium/feats/brewmaster.md']);
		expect(reads).toEqual(['compendium/feats/brewmaster.md', 'elsewhere/plain.md']);
	});
});
