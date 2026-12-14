/**
 * Decides what, if anything, a note has to send.
 *
 * The existing sync paths are all driven by a button on a *rendered* block, so
 * they never had to answer this: Obsidian had already found the fence and the
 * user had already pointed at it. A vault scan has neither, so this reads file
 * text and frontmatter and reports what it finds.
 *
 * Pure and `obsidian`-free, with the YAML parser passed in — `parseYaml` cannot
 * resolve under vitest, and injecting it is what keeps the interesting half of
 * the scanner testable. That is the same seam the plugin already uses elsewhere;
 * see the header of `tomeChapterPlan.ts`.
 */

import { extractFencedBlocks, type FencedBlock } from './markdownBlocks';
import { asRecord } from '../shared';
import type { SpellNote } from '../libraryItemBody';
import { cliNoteType } from './compendium/cliNote';
import { parseEquipmentItem, type EquipmentItem } from './compendium/equipmentItem';
import { isMagic, parseMagicItem, readImagePath, type MagicItem } from './compendium/magicItem';
import { parseSpell } from './compendium/spell';
import { mapToEncounterPayload, type EncounterPayload } from './encounter';
import { mapReferenceFrom, type MapReference } from './map';
import { hasInlineStats, mapToNpcPayload } from './statblockCreature';
import { noteName, type Note, type Warn } from './note';

/**
 * What was recognised, by kind, each carrying its own typed parse. A creature stays
 * the raw block because it still needs the bestiary; everything else is parsed here.
 */
export type SendableParse =
	| { kind: 'creature'; block: Record<string, unknown> }
	| { kind: 'encounter'; encounter: EncounterPayload }
	| { kind: 'map'; map: MapReference }
	| { kind: 'magicItem'; item: MagicItem }
	| { kind: 'equipmentItem'; item: EquipmentItem }
	| { kind: 'spell'; spell: SpellNote };

/**
 * One thing in one note that could be sent.
 *
 * Deliberately not a finished payload: creatures need the Fantasy Statblocks
 * bestiary and maps need image bytes off disk, and neither is available here.
 * The scan produces intent, and the sender resolves it — which is also what lets
 * the preview count things without reading a single image.
 */
export type Sendable = SendableParse & {
	/** Vault-relative path of the note it came from. */
	path: string;
	/** What the preview lists it as. */
	label: string;
	/** The fence it was read from, so the send can write Tome's id back into it; absent for a whole-note parse. */
	fence?: Pick<FencedBlock, 'language' | 'source'>;
};

export type SendableKind = Sendable['kind'];

/** A block the scan skipped, or an entry it changed, in the note it came from. */
export interface ScanWarning {
	path: string;
	message: string;
}

/**
 * The fences `sendableFromBlock` reads, by what a warning calls them; any other
 * fence is someone else's and skipped quietly.
 */
const BLOCK_NOUNS: Partial<Record<string, string>> = {
	statblock: 'Statblock',
	encounter: 'Encounter',
	leaflet: 'Map',
	zoommap: 'Map',
};

/**
 * Injected so this module never imports `obsidian`. Throws on malformed YAML, as
 * Obsidian's `parseYaml` does; otherwise may return null or a scalar.
 */
export type YamlParser = (source: string) => unknown;

/**
 * Whether a note's frontmatter declares it a creature.
 *
 * `ttrpg-convert-cli` writes **`statblock: inline`**, not `statblock: true` — the
 * plugin accepts several values here and the docs lead with `true`, so reading
 * only that would miss every note the CLI generates. Anything truthy that is not
 * an explicit `false` counts.
 */
export function declaresStatblock(frontmatter: Record<string, unknown> | null): boolean {
	if (!frontmatter) return false;
	const value = frontmatter.statblock;
	if (value === undefined || value === null) return false;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string') return value.trim().toLowerCase() !== 'false';
	return true;
}

/** Whether a note's text holds a fence this scan reads: statblock, encounter or map. */
export function hasSendableFence(markdown: string): boolean {
	return extractFencedBlocks(markdown).some((block) => BLOCK_NOUNS[block.language] !== undefined);
}

/**
 * Whether a file's menu offers "Send this note to Tome": a markdown note whose
 * frontmatter declares a statblock or whose text holds a sendable fence.
 */
export function offersNoteSend(
	extension: string,
	frontmatter: Record<string, unknown> | null,
	holdsSendableFence: boolean,
): boolean {
	return extension === 'md' && (holdsSendableFence || declaresStatblock(frontmatter));
}

export function creatureLabel(record: Record<string, unknown>, fallback: string): string {
	const name = record.name ?? record.monster;
	return typeof name === 'string' && name.trim() !== '' ? name.trim() : fallback;
}

/**
 * Everything sendable in one note.
 *
 * A note may hold several — a location note with a map and the encounter that
 * happens there is ordinary — so this returns a list rather than a first match.
 *
 * A creature is taken from the frontmatter *only* when the note has no statblock
 * fence. The CLI writes both, with the fence holding the real stats and the
 * frontmatter carrying `statblock: inline` to point at it; reading both would
 * import every one of its 667 creatures twice.
 *
 * Every recognised block it skips, and every entry it changes, is passed to `warn`.
 */
export function findSendables(note: Note, parseYaml: YamlParser, warn: Warn = () => {}): Sendable[] {
	const found: Sendable[] = [];
	let sawStatblockFence = false;

	for (const block of extractFencedBlocks(note.content)) {
		if (block.language === 'statblock') sawStatblockFence = true;
		const noun = BLOCK_NOUNS[block.language];
		if (noun === undefined) continue;

		const skipped = (reason: string) => warn(`${noun} block skipped: ${reason}.`);
		let record: Record<string, unknown> | null;
		try {
			record = asRecord(parseYaml(block.source));
		} catch {
			skipped('its YAML could not be read');
			continue;
		}
		if (!record) {
			skipped('it is not a set of fields');
			continue;
		}

		const sendable = sendableFromBlock(block.language, record, note, warn);
		if (sendable) found.push({ ...sendable, fence: { language: block.language, source: block.source } });
	}

	const fromFrontmatter = creatureFromFrontmatter(note, sawStatblockFence, warn);
	if (fromFrontmatter) found.push(fromFrontmatter);

	const item = magicItemFrom(note) ?? equipmentItemFrom(note);
	if (item) found.push(item);

	const spell = spellFrom(note, warn);
	if (spell) found.push(spell);

	return found;
}

/** A whole-note spell, using the same structured parser as content-package imports. */
function spellFrom(note: Note, warn: Warn): Sendable | null {
	if (cliNoteType(note.frontmatter) !== 'spell') return null;

	const key = noteName(note.path);
	const parsed = parseSpell(note.content, note.frontmatter, key, key);
	if (!parsed) {
		warn('Spell skipped: it states no casting time or duration.');
		return null;
	}
	const { key: sourceKey, ...spell } = parsed;
	return {
		kind: 'spell',
		path: note.path,
		label: spell.name,
		spell: { ...spell, sourceKey, imagePath: readImagePath(note.content) },
	};
}

/**
 * The magic item a note is, if it is one.
 *
 * Whole-note rather than per-block: an item has no fence, it *is* the note. And
 * unlike the other four compendium types, a magic item is a library row rather
 * than content-package material, so it travels this route - the same one creatures
 * take - and shows up in the same preview.
 */
function magicItemFrom(note: Note): Sendable | null {
	if (cliNoteType(note.frontmatter) !== 'item') return null;

	const key = noteName(note.path);
	const item = parseMagicItem(note.content, note.frontmatter, key, key);

	return item
		? { kind: 'magicItem', path: note.path, label: item.name, item }
		: null;
}

/**
 * The piece of equipment a note is, when it is an item note but not a magic
 * one - `magicItemFrom`'s `rarity/none` twin. Only tried once `magicItemFrom`
 * has already returned null, so an item note is never counted as both.
 */
function equipmentItemFrom(note: Note): Sendable | null {
	if (cliNoteType(note.frontmatter) !== 'item' || isMagic(note.frontmatter)) return null;

	const key = noteName(note.path);
	const item = parseEquipmentItem(note.content, key, key);
	return { kind: 'equipmentItem', path: note.path, label: item.name, item };
}

/**
 * The creature a statblock fence or frontmatter record describes, or null with neither stats nor a
 * `monster:` reference. A bare `monster:` reference is included: it needs the bestiary, and
 * whether that is available is the sender's problem to report per item rather than a reason to
 * hide it from the count.
 */
function creatureSendable(record: Record<string, unknown>, note: Note, warn: Warn, where: string): Sendable | null {
	if (!hasInlineStats(record) && typeof record.monster !== 'string') {
		warn(`${where} skipped: it has no stats and no monster: reference.`);
		return null;
	}
	const label = creatureLabel(record, noteName(note.path));
	// Mapped here only for its warnings; a `monster:` reference waits for the bestiary, which the scan lacks.
	if (hasInlineStats(record)) mapToNpcPayload(record, (message) => warn(`${label}: ${message}`));
	return { kind: 'creature', path: note.path, label, block: record };
}

/** One recognised block, or null when this language or shape is not sendable. */
function sendableFromBlock(
	language: string,
	record: Record<string, unknown>,
	note: Note,
	warn: Warn,
): Sendable | null {
	switch (language) {
		case 'statblock': {
			return creatureSendable(record, note, warn, 'Statblock block');
		}
		case 'encounter': {
			const encounter = mapToEncounterPayload(record, warn);
			return encounter ? { kind: 'encounter', path: note.path, label: encounter.name, encounter } : null;
		}
		case 'leaflet':
		case 'zoommap': {
			const map = mapReferenceFrom(record, warn);
			return map ? { kind: 'map', path: note.path, label: map.title, map } : null;
		}
		default:
			return null;
	}
}

/**
 * The creature a note declares in its frontmatter, when it has no statblock fence.
 *
 * `ttrpg-convert-cli` writes both - a fence holding the real stats, and
 * `statblock: inline` pointing at it - so taking the frontmatter as well would
 * import every one of its 667 creatures twice.
 */
function creatureFromFrontmatter(note: Note, sawStatblockFence: boolean, warn: Warn): Sendable | null {
	if (sawStatblockFence || !note.frontmatter || !declaresStatblock(note.frontmatter)) {
		return null;
	}

	return creatureSendable(note.frontmatter, note, warn, 'Statblock frontmatter');
}

/** Counts by kind, for the preview. Kinds with nothing found are omitted. */
export function summarise(sendables: Sendable[]): Record<SendableKind, number> {
	const counts = { creature: 0, encounter: 0, map: 0, magicItem: 0, equipmentItem: 0, spell: 0 };
	for (const sendable of sendables) {
		counts[sendable.kind] += 1;
	}
	return counts;
}
