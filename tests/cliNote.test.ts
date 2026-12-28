import { describe, expect, it } from 'vitest';

import { cliNoteType, cliTags, isImportable } from '../src/recognizers/compendium/cliNote';

describe('cliNoteType', () => {
	it.each([
		['json5e-monster', 'creature'],
		['json5e-race', 'species'],
		['json5e-background', 'background'],
		['json5e-feat', 'feat'],
		['json5e-spell', 'spell'],
		['json5e-item', 'item'],
		['json5e-class', 'class'],
	])('reads %s as %s', (cssClass, expected) => {
		expect(cliNoteType({ cssclasses: [cssClass] })).toBe(expected);
	});

	/**
	 * Eldritch invocations, metamagic and battle master manoeuvres are stamped
	 * `json5e-feat` and are not feats - 58 of the corpus's 135 feat-classed notes.
	 * Nothing in the body separates them, so the tag is the only signal, and
	 * getting it wrong offers Agonizing Blast to a level 1 fighter.
	 */
	it('reads an optional feature as one, despite the feat class', () => {
		const type = cliNoteType({
			cssclasses: ['json5e-feat'],
			tags: ['ttrpg-cli/compendium/src/5e/xphb', 'ttrpg-cli/optional-feature/ei'],
		});

		expect(type).toBe('optional-feature');
	});

	/** Subclasses share `json5e-class` with their parent; the tag is what splits them. */
	it('separates a subclass from its class', () => {
		const subclass = cliNoteType({
			cssclasses: ['json5e-class'],
			tags: ['ttrpg-cli/subclass/barbarian/path-of-the-berserker'],
		});

		expect(subclass).toBe('subclass');
		expect(cliNoteType({ cssclasses: ['json5e-class'], tags: ['ttrpg-cli/class'] })).toBe('class');
	});

	/**
	 * A `ttrpg-convert-cli` upgrade moved every creature from
	 * `cssclasses: json5e-monster` onto `json5e-object` - the class a siege weapon
	 * already used - and left the tags alone. A vault regenerated with the newer
	 * version has hundreds of creatures the class reads as objects.
	 */
	it('reads a creature by its tag when the class calls it an object', () => {
		const type = cliNoteType({
			cssclasses: ['json5e-object'],
			tags: ['ttrpg-cli/compendium/src/5e/xphb', 'ttrpg-cli/monster/type/aberration'],
		});

		expect(type).toBe('creature');
	});

	/**
	 * A legendary group is lair actions and regional effects shared by a family of
	 * monsters, and has no statblock in it. It is tagged under `monster/` and classed
	 * `json5e-note`, so the tag alone reads it as a creature - which made a preview
	 * promise 4,033 creatures where 3,890 could be sent.
	 */
	it('does not read a legendary group as a creature', () => {
		const type = cliNoteType({
			cssclasses: ['json5e-note'],
			tags: ['ttrpg-cli/compendium/src/5e/xmm', 'ttrpg-cli/monster/legendary-group'],
		});

		expect(type).toBe('legendary-group');
	});

	/** And an actual object, sharing that class, is still an object. */
	it('tells a siege weapon from a creature', () => {
		const type = cliNoteType({
			cssclasses: ['json5e-object'],
			tags: ['ttrpg-cli/object/size/large', 'ttrpg-cli/object/type/siege-weapon'],
		});

		expect(type).toBe('object');
	});

	/**
	 * `ttrpg-convert-cli` writes whatever `tagPrefix` the vault asks for, or none,
	 * on every tag, `compendium/src/` included. The same tags must name the same
	 * types under any prefix, and under `ttrpg-cli/` even beside a bare source tag.
	 */
	it.each([
		['monster/legendary-group', 'json5e-note', 'legendary-group'],
		['monster/type/aberration', 'json5e-object', 'creature'],
		['object/type/siege-weapon', 'json5e-object', 'object'],
		['vehicle/type/ship', 'json5e-object', 'vehicle'],
		['optional-feature/ei', 'json5e-feat', 'optional-feature'],
		['subclass/barbarian/berserker', 'json5e-class', 'subclass'],
	])('reads %s as the same type whatever the tag prefix', (tag, cssClass, expected) => {
		const tagLists = [
			['compendium/src/5e/xphb', `ttrpg-cli/${tag}`],
			...['', 'ttrpg-cli/', '5e/', 'my/vault/'].map((prefix) => [`${prefix}compendium/src/5e/xphb`, `${prefix}${tag}`]),
		];
		for (const tags of tagLists) {
			expect(cliNoteType({ cssclasses: [cssClass], tags })).toBe(expected);
		}
	});

	/** A person tags their own notes `monster/goblin` too; that alone does not make one a converted note. */
	it.each([
		['monster/goblin'],
		['monster/legendary-group'],
		['object/lamp'],
		['vehicle/ship'],
		['optional-feature/ei'],
		['subclass/wizard/my-school'],
	])('is null for a hand-written note tagged only %s', (tag) => {
		expect(cliNoteType({ tags: [tag] })).toBeNull();
		expect(cliNoteType({ cssclasses: ['my-notes'], tags: [tag, 'homebrew'] })).toBeNull();
	});

	/** Any one sign of the converter is enough for the tag to name the type. */
	it.each([
		['a converter class', { cssclasses: ['json5e-note'], tags: ['monster/type/fey'] }],
		['a source tag', { tags: ['compendium/src/5e/xmm', 'monster/type/fey'] }],
		['a source tag under a custom prefix', { tags: ['5e/compendium/src/5e/xmm', '5e/monster/type/fey'] }],
		['the ttrpg-cli/ prefix', { tags: ['ttrpg-cli/monster/type/fey'] }],
	])('reads a type tag beside %s', (_sign, frontmatter) => {
		expect(cliNoteType(frontmatter)).toBe('creature');
	});

	/** An older vault still reads correctly, which is why the stale class stays mapped. */
	it('still reads a creature from an older vault', () => {
		expect(cliNoteType({ cssclasses: ['json5e-monster'] })).toBe('creature');
	});

	/** A folder listing carries `json5e-note` too, and is not one. */
	it('reads an index as an index', () => {
		expect(cliNoteType({ cssclasses: ['json5e-note', 'json5e-index'] })).toBe('index');
	});

	it.each([
		[null],
		[{}],
		[{ cssclasses: ['json5e-note'] }],
		[{ cssclasses: 'something-else' }],
	])('is null for %o', (frontmatter) => {
		expect(cliNoteType(frontmatter)).toBeNull();
	});

	/** Obsidian gives back a bare string when the user wrote one. */
	it('accepts cssclasses written as a string', () => {
		expect(cliNoteType({ cssclasses: 'json5e-monster' })).toBe('creature');
	});
});

describe('cliTags', () => {
	/** The learnt prefix comes off only the tags that carry it. */
	it('leaves a tag without the custom prefix as it is', () => {
		expect(cliTags(['5e/compendium/src/5e/xphb', '5e/feat', 'homebrew'])).toEqual([
			'compendium/src/5e/xphb',
			'feat',
			'homebrew',
		]);
	});
});

describe('isImportable', () => {
	it.each([['species'], ['background'], ['feat'], ['spell'], ['subclass'], ['item']] as const)(
		'%s has a parser',
		(type) => {
			expect(isImportable(type)).toBe(true);
		},
	);

	/**
	 * **A subclass is importable and its class is not**, which looks inconsistent and
	 * is the whole design. All twelve base classes in a generated compendium are SRD
	 * content Tome already ships, level tables and all; the subclasses beyond the one
	 * per class the SRD licenses are what a conversion actually adds. So a subclass
	 * arrives as a patch to its parent and the class note is never read - which is
	 * also how the malformed progression table never gets parsed.
	 *
	 * An optional feature is recognised but never parsed. Keeping recognition and
	 * support apart is what lets a scan say "955 creatures, not included" - a preview
	 * that omits what it cannot handle reads as one that did not find it.
	 */
	it.each([
		['class'],
		['index'],
		['optional-feature'],
		['object'],
		['vehicle'],
	] as const)('%s is recognised but not importable', (type) => {
		expect(isImportable(type)).toBe(false);
	});

	it('is false for an unrecognised note', () => {
		expect(isImportable(null)).toBe(false);
	});
});
