import {
	assemblePackage,
	packageKeyFrom,
	type AssembleOptions,
	type PackageReport,
} from './recognizers/compendium/package';
import { buildImportRequest, type ImportManifest } from './recognizers/compendium/importRequest';
import { cliNoteType, cliTags } from './recognizers/compendium/cliNote';
import { titleCase } from './recognizers/labelledMarkdown';
import type { Note } from './recognizers/note';
import { readScope, type NoteSource, type SyncScope } from './scopeReader';
import { TOME_ROUTES } from './routes';
import type { SendResult } from './tomeHttp';
import { describeError } from './shared';
import { findImages, looksLikeMap } from './adventure/adventureImages';
import { stem } from './adventure/adventurePaths';
import type { ImageDestination, PlannedImage } from './adventure/adventurePlan';

/**
 * The work of importing a compendium as a content source, without Obsidian: scan the
 * scope, then upload the package. `importContentSource.ts` is the dialog around it -
 * it asks, shows progress and reports - and the tests drive this over an in-memory
 * {@link NoteSource} and a fake {@link ImportHttp}.
 */

/** Posts a multipart body to a Tome path; the plugin binds the base URL and key. `text` is the answer's body. */
export type ImportHttp = (
	path: string,
	body: ArrayBuffer,
	contentType: string,
) => Promise<SendResult & { text?: string }>;

/** A sensible package key from the scope, so the field is rarely edited. */
export function suggestedKey(scope: SyncScope): string {
	return packageKeyFrom(
		scope.kind === 'folder' || scope.kind === 'book' ? scope.folder.name : scope.kind === 'tag' ? scope.tag : '',
	);
}

/** The package name the dialog starts with. */
export function suggestedName(scope: SyncScope): string {
	if (scope.kind === 'book') return scope.title;
	return scope.kind === 'folder' ? scope.folder.name : 'My compendium';
}

/**
 * The book a folder holds, or null when it is not a book folder.
 *
 * A book folder holds the book's reading notes, none of them a compendium entry,
 * all tagged with one `compendium/src/...` source (a folder listing may sit beside them). Its entries sit in the shared
 * folders, so importing it means importing that source tag from the whole vault.
 */
function bookOf(folder: { path: string; name: string }, notes: Note[]): SyncScope | null {
	const sources = new Set<string>();
	for (const note of notes) {
		const type = cliNoteType(note.frontmatter);
		if (type === 'index') continue;
		if (type !== null) return null;
		const tags = cliTags(note.frontmatter?.['tags']).filter((tag) => tag.startsWith('compendium/src/'));
		if (tags.length === 0) return null;
		for (const tag of tags) sources.add(tag);
	}
	const [tag] = sources;
	if (sources.size !== 1 || tag === undefined) return null;

	// `players-handbook-2024` -> `Players Handbook 2024`: the converter names the folder after the book.
	return { kind: 'book', folder, title: titleCase(folder.name), tag };
}

export interface CompendiumScan {
	/** What was read: the scope asked for, or the book a book folder stands for. */
	scope: SyncScope;
	/**
	 * The package report under these options, from the notes already read. Parsing is
	 * fast; re-reading a 2,974-note vault to answer a checkbox is not.
	 */
	assemble(options: AssembleOptions): PackageReport;
	/** The pictures a book folder's notes embed, to choose its cover from; empty for any other scope. */
	images: PlannedImage[];
}

/** The vault path an embed in the note at `fromPath` points to, or null when there is no such file. */
export type LinkResolver = (link: string, fromPath: string) => string | null;

/**
 * Each picture the notes embed, once, in the order they first appear. Shaped as the adventure
 * import's images so its cover pick and cover row serve a book unchanged.
 */
function embeddedImages(notes: Note[], resolve: LinkResolver): PlannedImage[] {
	const images = new Map<string, PlannedImage>();
	for (const note of notes) {
		for (const mention of findImages(note.content)) {
			const path = resolve(mention.path, note.path);
			if (path === null || images.has(path)) continue;
			const suggested: ImageDestination = { to: looksLikeMap(mention.altText, path) ? 'Map' : 'Prop' };
			const label = mention.altText || stem(path);
			images.set(path, { key: path, label, dmPath: path, playerPath: null, suggested, chosen: suggested, resolvedId: null });
		}
	}
	return [...images.values()];
}

/** Reads the scope's notes once. `resolveLink` finds the files the book's pictures embed. */
export async function scanCompendium(
	source: NoteSource,
	scope: SyncScope,
	onProgress?: (done: number, total: number) => void,
	resolveLink: LinkResolver = () => null,
): Promise<CompendiumScan> {
	let notes: Note[] = await readScope(source, scope, onProgress);
	const book = scope.kind === 'folder' ? bookOf(scope.folder, notes) : null;
	let images: PlannedImage[] = [];
	if (book !== null) {
		images = embeddedImages(notes, resolveLink);
		scope = book;
		// The book's own folder is already read: hand those notes back rather than reading them again.
		const known = new Map(notes.map((note) => [note.path, note]));
		const withFolderRead: NoteSource = { ...source, read: async (path) => known.get(path) ?? source.read(path) };
		notes = await readScope(withFolderRead, book, onProgress);
	}
	const key = suggestedKey(scope);
	return { scope, images, assemble: (options) => assemblePackage(notes, key, options) };
}

/**
 * The result of an upload; `thrown` is the original error, for the caller to log. `coverWarning`
 * is Tome's reason for refusing the cover of a package it imported all the same.
 */
export type UploadOutcome =
	| { ok: true; coverWarning?: string }
	| { ok: false; message: string; thrown?: unknown };

/** The `coverWarning` in Tome's answer to an import, when it gave one. */
function coverWarningIn(text: string | undefined): string | undefined {
	try {
		const warning: unknown = (JSON.parse(text ?? '') as { coverWarning?: unknown } | null)?.coverWarning;
		return typeof warning === 'string' && warning.trim() !== '' ? warning : undefined;
	} catch {
		return undefined;
	}
}

/** Posts the package as one multipart request and says how it went. */
export async function uploadPackage(
	http: ImportHttp,
	manifest: ImportManifest,
	report: PackageReport,
	/** The chosen cover as a `data:` URI, or null for none. */
	cover: string | null = null,
): Promise<UploadOutcome> {
	try {
		// The document key is the manifest's key: the person may have renamed it in
		// the form, and the two disagreeing would file the package under one name and
		// describe it under another.
		const body = await buildImportRequest(manifest, { ...report.package, documentKey: manifest.key }, cover);
		const result = await http(TOME_ROUTES.importContentSource, body.body, body.contentType);
		if (result.ok) {
			const coverWarning = coverWarningIn(result.text);
			return coverWarning === undefined ? { ok: true } : { ok: true, coverWarning };
		}

		// The server explains itself - a plan ceiling, third-party content switched
		// off, a licence it would not take - and those are things the person can act on.
		return { ok: false, message: result.message ?? `import failed (${result.status})` };
	} catch (error) {
		return { ok: false, message: describeError(error), thrown: error };
	}
}
