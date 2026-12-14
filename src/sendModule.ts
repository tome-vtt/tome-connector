/**
 * The send module: a recognised sendable and a destination go in, and the route,
 * the headers and the body are decided here, once, for every caller.
 *
 * It never imports `obsidian`. What it needs from outside sits behind
 * {@link SendPorts}, with two adapters: the vault, Fantasy Statblocks and
 * `requestUrl` in the plugin (`obsidianSendPorts.ts`), and
 * plain objects in the tests (`tests/fixtures/inMemorySendPorts.ts`) - which is
 * what lets the server-contract test pin the body the plugin really sends.
 *
 * Every kind a block button, the bulk sync or the image menu sends goes through
 * {@link sendToTome}; a player character through {@link sendCharacterToTome}, whose
 * destination decides its route and campaign.
 */

import { requestFor, type CharacterDestination } from './characterDestination';
import { resolveCreatureData, type StatblockBestiaryApi } from './fantasyStatblocksBestiary';
import { equipmentItemBody, magicItemBody, spellBody } from './libraryItemBody';
import { PLAYER_CHARACTER_PROPERTIES, playerCharacterBody, type PlayerCharacterBody } from './playerCharacterBody';
import { unwrapWikilink, type MapReference } from './recognizers/map';
import { noteName } from './recognizers/note';
import { BLOCK_KINDS } from './blockKinds';
import { extractFencedBlocks, type FencedBlock } from './recognizers/markdownBlocks';
import { creatureLabel, type Sendable, type SendableKind, type SendableParse } from './recognizers/noteScan';
import { mapToNpcPayload, type NpcPayload } from './recognizers/statblockCreature';
import { TOME_ROUTES, type TomeRoute } from './routes';
import { embedImages, type TomeImageKind } from './tomeImageDownscale';
import type { SendResult, TomeTarget } from './tomeHttp';
import { existingTomeId, writeTomeIdIntoNote, type TomeBlockKind } from './tomeIdWriteBack';
import { stripMarkdown } from './tomeMarkdownSanitizer';
import { parsePcSheet } from './tomePcSheetParser';
import { describeError } from './shared';

export interface SendPorts {
	/**
	 * The image `reference` names, as a `data:` URI. `reference` is a vault path or
	 * a wikilink target, resolved the way Obsidian resolves links from the note at
	 * `sourcePath`. Throws when there is no such file.
	 */
	readImage(reference: string, sourcePath: string, kind: TomeImageKind): Promise<string>;
	/** The Fantasy Statblocks bestiary, or null when the plugin is not installed. */
	bestiary(): StatblockBestiaryApi | null;
	/** One JSON POST through the Tome HTTP module. */
	postJson(target: TomeTarget, payload: string): Promise<SendResult>;
	/** Sets one frontmatter property on the note at `path`, leaving the rest alone. */
	setFrontmatter(path: string, key: string, value: string): Promise<void>;
	/** The note's parsed frontmatter and its whole text; a cached read, as the text is only parsed. */
	readNote(path: string): Promise<{ frontmatter: Record<string, unknown>; content: string }>;
	/** Rewrites the note at `path` in one atomic edit of its current text. */
	editNote(path: string, edit: (content: string) => string): Promise<void>;
}

/** Who a send is from and where it goes; the module adds the route. */
export type Destination = Omit<TomeTarget, 'path'>;

/**
 * What the module sends: a scanned sendable, a `prop` block, or a bare image file
 * sent as a map or a prop. `path` is the note the thing is in - what an image link
 * resolves from - and for a bare image it is the image itself, titled `title` when
 * given (an adventure's caption) and after its file name otherwise.
 */
export type ModuleSendable =
	| (SendableParse & { path: string })
	// Not in `SendableParse`: the scan never finds a prop, only its block button sends one.
	| { kind: 'prop'; path: string; block: Record<string, unknown> }
	| { kind: 'image'; path: string; to: 'map' | 'prop'; title?: string };

/**
 * Which route each kind posts to; pinned by `tests/sendModule.test.ts`, and read by the
 * server-contract test so a new rules-bearing kind cannot go unpinned there.
 */
export const KIND_ROUTES: Record<SendableKind | 'prop', TomeRoute> = {
	creature: TOME_ROUTES.addNonPlayerCharacter,
	encounter: TOME_ROUTES.addEncounter,
	map: TOME_ROUTES.addMap,
	prop: TOME_ROUTES.addProp,
	magicItem: TOME_ROUTES.addMagicItem,
	equipmentItem: TOME_ROUTES.addEquipmentItem,
	spell: TOME_ROUTES.addSpell,
};

/**
 * Sends one sendable and reports what the server said.
 *
 * **Throwing means it never became a request** - a monster reference with no
 * bestiary, an image that is not in the vault. `runBulkSend` counts that as
 * unresolvable rather than retrying it; a refusal from the server comes back as
 * a result instead.
 *
 * **An image that cannot be read throws, for every kind.** Nothing is sent: not
 * the thing without its picture, and never the local path in its place. A map
 * without its image is not a map, and one rule is easier to trust than a list of
 * exceptions - a library item used to go without its art instead.
 */
export async function sendToTome(
	ports: SendPorts,
	sendable: ModuleSendable,
	destination: Destination,
): Promise<SendResult> {
	const kind = sendable.kind === 'image' ? sendable.to : sendable.kind;
	const body = await bodyFor(ports, sendable);
	return ports.postJson({ ...destination, path: KIND_ROUTES[kind] }, JSON.stringify(body));
}

/** What the result Notice calls the thing sent: the name Tome will show it under. */
export function sendableName(sendable: ModuleSendable): string {
	switch (sendable.kind) {
		case 'image':
			return imageTitle(sendable);
		case 'creature':
			return creatureLabel(sendable.block, noteName(sendable.path));
		case 'encounter':
			return sendable.encounter.name;
		case 'map':
			return sendable.map.title;
		case 'prop':
			return String(sendable.block.title);
		case 'magicItem':
		case 'equipmentItem':
			return sendable.item.name;
		case 'spell':
			return sendable.spell.name;
	}
}

/**
 * The file name is the only thing on a bare image that reads like a title. Kept
 * as written (Obsidian's `basename`), not title-cased the way a map block's is.
 */
function imageTitle(sendable: { path: string; title?: string }): string {
	const { path } = sendable;
	return sendable.title ?? (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');
}

async function bodyFor(ports: SendPorts, sendable: ModuleSendable): Promise<unknown> {
	const { path } = sendable;
	if (sendable.kind === 'image') {
		const kind = sendable.to === 'map' ? 'map' : 'token';
		return { title: imageTitle(sendable), image: await readImage(ports, path, path, kind) };
	}

	switch (sendable.kind) {
		case 'creature':
			return creatureBody(ports, sendable.block, path);
		case 'encounter':
			return sendable.encounter;
		case 'map':
			return mapBody(ports, sendable.map, path);
		case 'prop':
			return propBody(ports, sendable.block, path);
		case 'magicItem':
			return magicItemBody(sendable.item, await itemImage(ports, sendable.item, path));
		case 'equipmentItem':
			return equipmentItemBody(sendable.item, await itemImage(ports, sendable.item, path));
		case 'spell':
			return spellBody(sendable.spell, await itemImage(ports, sendable.spell, path));
	}
}

/**
 * Reads one named image through the port, and says which when it cannot. A
 * creature or prop, whose images the `embedImages` walk finds, throws that walk's
 * error instead - the same outcome: nothing sent.
 */
async function readImage(
	ports: SendPorts,
	reference: string,
	sourcePath: string,
	kind: TomeImageKind,
): Promise<string> {
	try {
		return await ports.readImage(reference, sourcePath, kind);
	} catch {
		throw new Error(`The image ${reference} could not be read. Nothing was sent to Tome.`);
	}
}

/** Swaps every image reference in a parsed block for its bytes, resolved from the note. */
function embedFrom(ports: SendPorts, value: unknown, sourcePath: string): Promise<unknown> {
	return embedImages(value, 'token', (reference, kind) => ports.readImage(reference, sourcePath, kind));
}

/**
 * Resolve against the bestiary, flatten the markdown links the CLI embeds in
 * every value, then swap image references for bytes. The image's link target is
 * taken out before the flattening, which would otherwise keep a wikilink's alias.
 */
async function creatureBody(
	ports: SendPorts,
	source: Record<string, unknown>,
	sourcePath: string,
): Promise<NpcPayload> {
	const resolved = resolveCreatureData(source, ports.bestiary());
	if ('image' in resolved) resolved.image = unwrapWikilink(resolved.image) ?? resolved.image;
	const withImages = await embedFrom(ports, stripMarkdown(resolved), sourcePath);
	return mapToNpcPayload(withImages as Record<string, unknown>);
}

/**
 * Only the image, a title and an id Tome issued. Everything else in a map block is
 * the map plugin's own display configuration - zoom bounds, layers, markers - which
 * `mapReferenceFrom` already left behind and Tome neither models nor should be storing.
 */
async function mapBody(
	ports: SendPorts,
	reference: MapReference,
	sourcePath: string,
): Promise<Record<string, string>> {
	const body: Record<string, string> = {
		title: reference.title,
		image: await readImage(ports, reference.image, sourcePath, 'map'),
	};
	if (reference.id !== undefined) body.id = reference.id;
	return body;
}

/** The whole block, its markdown flattened, its image read, and only an id Tome issued. */
function propBody(ports: SendPorts, source: Record<string, unknown>, sourcePath: string): Promise<unknown> {
	const payload: Record<string, unknown> = { ...source };
	delete payload.id;
	delete payload.tome_id;
	const id = existingTomeId(source);
	if (id !== undefined) payload.id = id;
	if ('image' in payload) payload.image = unwrapWikilink(payload.image) ?? payload.image;
	return embedFrom(ports, stripMarkdown(payload), sourcePath);
}

/** A library item's art as bytes, or undefined when it has none. Its local path is never sent. */
async function itemImage(
	ports: SendPorts,
	{ imagePath }: { imagePath: string | null },
	sourcePath: string,
): Promise<string | undefined> {
	return imagePath ? readImage(ports, imagePath, sourcePath, 'token') : undefined;
}

/** Where a code block sits in its note: the 0-based lines of its two fences. */
export interface BlockLines {
	lineStart: number;
	lineEnd: number;
}

/** The block a send came from, so its id can be written back into it. */
export interface SourceBlock {
	kind: TomeBlockKind;
	/** Called after the send returns, with the note's text then, so an edit made during the send cannot shift the id; null when the block is gone. */
	lines(content: string): BlockLines | null;
}

/** The failure every id write-back reports: the thing is in Tome by now, so say so, or a retry looks like the fix. */
async function writeIdBack(path: string, write: () => Promise<void>): Promise<void> {
	try {
		await write();
	} catch (error) {
		const reason = describeError(error);
		throw new Error(`Sent to Tome, but its id could not be written to ${path}: ${reason}`);
	}
}

/**
 * Sends one block from a code-block button and, on success, writes Tome's id into the
 * block so a re-send updates rather than duplicates. Only the id line changes
 * ({@link writeTomeIdIntoNote}). Throws when the send landed but the id could not be written.
 */
export async function sendBlockToTome(
	ports: SendPorts,
	sendable: ModuleSendable,
	destination: Destination,
	block: SourceBlock,
): Promise<SendResult> {
	const result = await sendToTome(ports, sendable, destination);
	if (!result.ok || result.id === null) return result;
	const { id } = result;
	await writeIdBack(sendable.path, () =>
		ports.editNote(sendable.path, (content) => {
			const lines = block.lines(content);
			return lines ? writeTomeIdIntoNote(content, lines.lineStart, lines.lineEnd, block.kind, id) : content;
		}),
	);
	return result;
}

/**
 * Sends one sendable a note scan found - the note menu's send and every folder, tag or vault
 * sync - and, on success, writes Tome's id back as a block button does, so a re-send of the
 * note, renamed or not, updates its row rather than adding a second. A fence gets it in the
 * block ({@link sendBlockToTome}); a frontmatter creature as `tome_id`. A library item's body
 * carries no id, so it gets none. Throws when the send landed but the id could not be written.
 */
export async function sendScannedToTome(
	ports: SendPorts,
	sendable: Sendable,
	destination: Destination,
): Promise<SendResult> {
	const { fence, path } = sendable;
	const kind = BLOCK_KINDS.find((row) => row.language === fence?.language)?.writeBack;
	if (fence && kind) {
		return sendBlockToTome(ports, sendable, destination, { kind, lines: (content) => fenceLines(content, fence) });
	}
	const result = await sendToTome(ports, sendable, destination);
	if (sendable.kind !== 'creature' || !result.ok || result.id === null) return result;
	await writeIdBack(path, () => ports.setFrontmatter(path, 'tome_id', result.id as string));
	return result;
}

/**
 * Where the scanned fence sits in the note's text now: the first fence in its language whose
 * text is unchanged, or null when it was edited or removed since the scan. A write-back
 * changes only its own block, so the next block of the same note is still found. A fence
 * nobody closed is null too: there is no closing line to write the id before.
 */
function fenceLines(content: string, scanned: Pick<FencedBlock, 'language' | 'source'>): BlockLines | null {
	const fence = extractFencedBlocks(content).find(
		(candidate) => candidate.language === scanned.language && candidate.source === scanned.source,
	);
	return fence && fence.endLine !== null ? { lineStart: fence.startLine, lineEnd: fence.endLine } : null;
}

/**
 * Sends a player character to a campaign or to the account's My Characters shelf, and on
 * success records the id under the property the destination names - `requestFor` decides the
 * route, whether the request carries a campaign, and that property.
 *
 * Its own entry point rather than a {@link ModuleSendable} kind because the destination is
 * the character's, not the caller's: the vault must go without the campaign header.
 * Throws, like {@link sendToTome}, when the note's image cannot be read.
 */
export async function sendCharacterToTome(
	ports: SendPorts,
	path: string,
	sender: Omit<Destination, 'campaignId'>,
	destination: CharacterDestination,
): Promise<SendResult> {
	const request = requestFor(destination);
	const note = { path, ...(await ports.readNote(path)) };
	const result = await ports.postJson(
		{ ...sender, path: request.route, campaignId: request.campaignId },
		JSON.stringify(await characterBody(ports, note)),
	);
	if (!result.ok || result.id === null) return result;
	await writeIdBack(path, () => ports.setFrontmatter(path, request.frontmatterKey, result.id as string));
	return result;
}

/**
 * Only the properties the body mapper reads go on - anything else in the frontmatter could
 * only trip the image walk or the markdown flattening. The sheet is parsed from the note text.
 */
async function characterBody(
	ports: SendPorts,
	note: { path: string; frontmatter: Record<string, unknown>; content: string },
): Promise<PlayerCharacterBody> {
	const filtered: Record<string, unknown> = {};
	for (const key of PLAYER_CHARACTER_PROPERTIES) {
		if (key in note.frontmatter) filtered[key] = note.frontmatter[key];
	}
	if ('image' in filtered) filtered.image = unwrapWikilink(filtered.image) ?? filtered.image;
	const withImages = await embedFrom(ports, stripMarkdown(filtered), note.path);
	return playerCharacterBody(withImages as Record<string, unknown>, parsePcSheet(note.content));
}
