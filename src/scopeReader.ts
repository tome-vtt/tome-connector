import { cliTags } from './recognizers/compendium/cliNote';
import type { Note } from './recognizers/note';

/**
 * Which notes a bulk run reads - a folder, one note, the whole vault, or the sync
 * tag - and the reading of them.
 *
 * The vault sync and the content-source import read a whole scope through
 * {@link readScope}; the adventure scan reads the one note a link points at through
 * the same {@link NoteSource}. Either way a note arrives as a {@link Note}. Pure and
 * `obsidian`-free: `vaultNotes.ts` adapts Obsidian's vault to a `NoteSource`, so
 * which notes a scope holds is decided (and tested) on this side of the seam.
 */

export type SyncScope =
	/** `TFolder` fits; only its path and name are read. */
	| { kind: 'folder'; folder: { path: string; name: string } }
	/** `TFile` fits; only its path and basename are read. */
	| { kind: 'note'; note: { path: string; basename: string } }
	| { kind: 'vault' }
	| { kind: 'tag'; tag: string }
	/**
	 * Every note carrying a book's source tag, wherever it sits. `tag` is the bare
	 * `compendium/src/...` form, matched under whatever tag prefix the converter used;
	 * `folder` is the book's own folder and `title` its name, both from that folder.
	 */
	| { kind: 'book'; folder: { path: string; name: string }; title: string; tag: string };

/** The vault, as the scope reader needs it. */
export interface NoteSource {
	/** Every markdown note's path. */
	paths(): string[];
	/** A read note's tags, frontmatter and inline, each with its `#`, taken from the note itself. */
	tags(note: Note): string[];
	/** Throws when there is no note at `path`. */
	read(path: string): Promise<Note>;
}

export function describeScope(scope: SyncScope): string {
	switch (scope.kind) {
		case 'folder':
			return `"${scope.folder.name}"`;
		case 'note':
			return `"${scope.note.basename}"`;
		case 'vault':
			return 'this vault';
		case 'tag':
			return scope.tag;
		case 'book':
			return `"${scope.title}"`;
	}
}

/** The paths to read: for a tag or book scope, every note, since only reading one tells its tags. */
function pathsToRead(all: string[], scope: SyncScope): string[] {
	switch (scope.kind) {
		case 'vault':
		case 'tag':
		case 'book':
			return all;
		case 'folder': {
			// `startsWith` on the folder path plus a separator, so `Maps` does not
			// also collect `Maps Archive`.
			const prefix = `${scope.folder.path}/`;
			return all.filter((path) => path === scope.folder.path || path.startsWith(prefix));
		}
		case 'note':
			return all.filter((path) => path === scope.note.path);
	}
}

/** For a tag or book scope, whether a read note's tags put it in scope; null for every other scope. */
function tagTest(notes: NoteSource, scope: SyncScope): ((note: Note) => boolean) | null {
	switch (scope.kind) {
		case 'tag': {
			const wanted = scope.tag.startsWith('#') ? scope.tag : `#${scope.tag}`;
			return (note) => notes.tags(note).includes(wanted);
		}
		case 'book':
			return (note) => cliTags(notes.tags(note).map((tag) => tag.replace(/^#/, ''))).includes(scope.tag);
		default:
			return null;
	}
}

/**
 * Every note in scope, read in order, with a count after each. A tag or book scan reads
 * each note in the vault once, keeping those it finds tagged, and counts across the vault.
 */
export async function readScope(
	notes: NoteSource,
	scope: SyncScope,
	onProgress?: (done: number, total: number) => void,
): Promise<Note[]> {
	const paths = pathsToRead(notes.paths(), scope);
	const inScope = tagTest(notes, scope);
	const read: Note[] = [];

	for (const [index, path] of paths.entries()) {
		if (inScope === null) {
			read.push(await notes.read(path));
		} else {
			// A note that cannot be read (say, gone from disk while Obsidian still lists it)
			// has no tags to match, so the scan goes on.
			const note = await notes.read(path).catch(() => null);
			if (note !== null && inScope(note)) read.push(note);
		}
		onProgress?.(index + 1, paths.length);
	}

	return read;
}

/**
 * What to say beneath the sync-tag setting, or null when the tag is usable.
 *
 * Here beside the tag rule it describes, rather than with the commands, so the
 * settings tab can import it without importing the sync along with it.
 */
export function syncTagHint(tag: string): string | null {
	return /\s/.test(tag.trim()) ? 'A tag cannot contain spaces.' : null;
}
