import { TFile, getFrontMatterInfo, parseFrontMatterTags, parseYaml } from 'obsidian';
import type { App } from 'obsidian';

import { frontmatterMap, inlineTags } from './noteText';
import type { NoteSource } from './scopeReader';
import type { Note } from './recognizers/note';

/**
 * The vault as a {@link NoteSource}: the Obsidian side of the scope reader.
 *
 * Every note is read from disk (`read`, not `cachedRead`), and its frontmatter and
 * tags are parsed from that same text rather than taken from the metadata cache:
 * when an outside tool rewrites a vault in bulk, Obsidian's watcher can miss it and
 * both caches keep the old note, so an import would send stale content. Scans run
 * only when the user starts one, so the extra disk reads are worth it.
 */
export function vaultNotes(app: App): NoteSource {
	return {
		paths: () => app.vault.getMarkdownFiles().map((file) => file.path),
		tags: (note) => {
			const body = note.content.slice(getFrontMatterInfo(note.content).contentStart);
			return [...new Set([...(parseFrontMatterTags(note.frontmatter) ?? []), ...inlineTags(body)])];
		},
		read: async (path): Promise<Note> => {
			const file = app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error(`"${path}" no longer exists in the vault.`);
			const content = await app.vault.read(file);
			const info = getFrontMatterInfo(content);
			return { path, content, frontmatter: info.exists ? frontmatterMap(info.frontmatter, parseYaml) : null };
		},
	};
}
