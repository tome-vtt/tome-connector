import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { parse } from 'yaml';

import { frontmatterMap, inlineTags } from '../src/noteText';
import type { Note } from '../src/recognizers/note';
import type { NoteSource } from '../src/scopeReader';

/** A note's frontmatter block and the body after it, as Obsidian's `getFrontMatterInfo` splits them. */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * A folder on disk as a {@link NoteSource}: what `vaultNotes.ts` gives the plugin, without Obsidian.
 * Paths are relative to `vault` with `/` separators, as Obsidian writes them, and dot folders
 * (`.obsidian`, `.git`) are left out, as Obsidian leaves them out of its markdown files.
 */
export function diskNotes(vault: string): NoteSource {
	return {
		paths: () =>
			readdirSync(vault, { recursive: true, encoding: 'utf8' })
				.map((path) => path.split(sep).join('/'))
				.filter((path) => path.endsWith('.md') && !path.split('/').some((part) => part.startsWith('.')))
				.sort(),
		tags: (note) => {
			const body = note.content.replace(FRONTMATTER, '');
			return [...new Set([...frontmatterTags(note.frontmatter), ...inlineTags(body)])];
		},
		read: async (path): Promise<Note> => {
			const content = await readFile(join(vault, path), 'utf8');
			const yaml = FRONTMATTER.exec(content)?.[1];
			return { path, content, frontmatter: yaml === undefined ? null : frontmatterMap(yaml, parse) };
		},
	};
}

/** The frontmatter's `tags` (or `tag`), a list or a comma- or space-separated string, each with its `#`, as Obsidian's `parseFrontMatterTags` reads them. */
function frontmatterTags(frontmatter: Record<string, unknown> | null): string[] {
	const raw = frontmatter?.['tags'] ?? frontmatter?.['tag'];
	const list: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\s]+/) : [];
	return list
		.filter((tag): tag is string => typeof tag === 'string' && tag !== '')
		.map((tag) => (tag.startsWith('#') ? tag : `#${tag}`));
}
