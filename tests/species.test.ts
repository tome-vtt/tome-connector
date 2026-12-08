import { describe, expect, it } from 'vitest';

import { parseSpecies, readSize, readSpeed } from '../src/recognizers/compendium/species';
import { slug } from '../src/recognizers/labelledMarkdown';

/** `races/aasimar-xphb.md`, trimmed but structurally exact. */
const aasimar = `---
cssclasses:
- json5e-race
---
# Aasimar
*Source: Player's Handbook (2024) p. 186*
![](3-Mechanics/CLI/races/img/aasimar.webp#right)

- **Ability Scores**: None
- **Type**: humanoid
- **Size**: Small or Medium
- **Speed**: 30 ft.
- **Spellcasting**: Charisma

## Traits

### Celestial Resistance

You have [Resistance](3-Mechanics/CLI/rules/variant-rules/resistance-xphb.md) to Necrotic damage and Radiant damage.

### Darkvision

You have [Darkvision](3-Mechanics/CLI/rules/senses.md#Darkvision) with a range of 60 feet.

### Healing Hands

As a [Magic](3-Mechanics/CLI/rules/actions.md#Magic) action, you touch a creature and roll a number of d4s.

## Description

Aasimar are mortals who carry a spark of the Upper Planes within their souls.

They resemble their parents, but they live for up to 160 years.`;

describe('slug', () => {
	it.each([
		['Celestial Resistance', 'celestial-resistance'],
		["Storm's Thunder", 'storm-s-thunder'],
		['Darkvision', 'darkvision']
	])('%s -> %s', (input, expected) => {
		expect(slug(input)).toBe(expected);
	});
});

describe('readSize', () => {
	it.each([
		['Medium', 'Medium'],
		['Small', 'Small'],
		['Tiny', 'Tiny']
	])('reads %s', (input, expected) => {
		expect(readSize(input)).toBe(expected);
	});

	/**
	 * Three of the ten species offer a choice and the model holds one value, so
	 * the larger wins - defaulting to Medium and being changed down is the
	 * ordinary case. The sentence survives in sizeDetail either way.
	 */
	it('takes the larger of a choice', () => {
		expect(readSize('Small or Medium')).toBe('Medium');
	});

	it.each([[undefined], [''], ['see below']])('is null for %o', (input) => {
		expect(readSize(input)).toBeNull();
	});
});

describe('readSpeed', () => {
	it.each([
		['30 ft.', 30],
		['35 ft.', 35],
		['30 feet, fly 30 ft.', 30]
	])('%s -> %o', (input, expected) => {
		expect(readSpeed(input)).toBe(expected);
	});

	it('is null when there is no number', () => {
		expect(readSpeed('varies')).toBeNull();
	});
});

describe('parseSpecies', () => {
	const parsed = parseSpecies(aasimar, 'aasimar-xphb', 'Aasimar');

	it('reads the name from the title, not the filename', () => {
		expect(parsed?.name).toBe('Aasimar');
	});

	/**
	 * The key comes from the filename because the CLI's names drop the source
	 * suffix - two books' Elves would collide on "elf" otherwise.
	 */
	it('keeps the key it was given', () => {
		expect(parsed?.key).toBe('aasimar-xphb');
	});

	it('reads size and speed, keeping the printed form alongside', () => {
		expect(parsed?.size).toBe('Medium');
		expect(parsed?.sizeDetail).toBe('Small or Medium');
		expect(parsed?.speed).toBe(30);
		expect(parsed?.speedDetail).toBe('30 ft.');
	});

	it('takes the description from its own section', () => {
		expect(parsed?.desc).toContain('spark of the Upper Planes');
		expect(parsed?.desc).toContain('160 years');
		// Not the traits, which are a separate section.
		expect(parsed?.desc).not.toContain('Celestial Resistance');
	});

	it('reads every trait in order, with the links flattened', () => {
		expect(parsed?.traits.map((trait) => trait.name)).toEqual([
			'Celestial Resistance',
			'Darkvision',
			'Healing Hands'
		]);
		expect(parsed?.traits[1]?.desc).toBe('You have Darkvision with a range of 60 feet.');
		expect(parsed?.traits.map((trait) => trait.order)).toEqual([1, 2, 3]);
		expect(parsed?.traits[0]?.key).toBe('celestial-resistance');
	});

	/**
	 * The honest ceiling on scraping prose. Grants carry a free skill, an origin
	 * feat, a hit-point bonus and a lineage trait, and the CLI states none of them
	 * structurally - Elf's lineages are a table inside a trait's prose and Human's
	 * origin feat is a sentence. Pinned as a decision: a species that silently
	 * hands out the wrong proficiency is harder to notice than one that hands out
	 * none.
	 */
	it('grants nothing, because the source does not say what to grant', () => {
		expect(parsed?.grants).toEqual({});
		expect(parsed?.lineages).toEqual([]);
	});

	it('falls back to the given name when the note has no title', () => {
		const noTitle = parseSpecies('- **Size**: Medium\n\n## Traits\n\n### X\n\nY', 'k', 'Fallback');

		expect(noTitle?.name).toBe('Fallback');
	});

	it('reads a species with no description section', () => {
		const bare = parseSpecies('# Orc\n\n- **Size**: Medium\n\n## Traits\n\n### Adrenaline Rush\n\nYou dash.', 'orc', 'Orc');

		expect(bare?.desc).toBe('');
		expect(bare?.traits).toHaveLength(1);
	});

	it('returns null for a note with neither a size nor a trait', () => {
		expect(parseSpecies('# Notes\n\nJust prose.', 'notes', 'Notes')).toBeNull();
	});

	/** A species stating only traits is still a species; only the size is optional. */
	it('accepts a note with traits but no size', () => {
		const traitsOnly = parseSpecies('# Thing\n\n## Traits\n\n### Tough\n\nYou endure.', 'thing', 'Thing');

		expect(traitsOnly?.size).toBeNull();
		expect(traitsOnly?.traits).toHaveLength(1);
	});
});

/**
 * A lineage trait whose options the note lists as their own headings. The
 * builder asks for the choice only when `lineages` is filled, and writes one
 * `Tauren Lineage: Taunka` row from `grants.lineageTrait`, so an option left in
 * `traits` reads on the sheet as a feature the character already has.
 */
describe('parseSpecies lineage options', () => {
	/** Options as later `###` traits that the lineage trait names. */
	const tauren = `# Tauren
*Source: World of Warcraft p. 12*

- **Size**: Medium
- **Speed**: 30 ft.

## Traits

### Hooves

You have hooves.

### Tauren Lineage

You are a Mulgore Tauren, a Highmountain Tauren or a Taunka. Choose one.

### Mulgore Tauren

You know the [Druidcraft](spells/druidcraft.md) cantrip.

### Highmountain Tauren

You can climb.

### Taunka

You resist cold.

### Languages

You speak Common and Taur-ahe.

## Description

Gentle giants of the plains.`;

	const parsed = parseSpecies(tauren, 'tauren-wow', 'Tauren');

	it('sends each named option as a lineage, with its text flattened', () => {
		expect(parsed?.lineages).toEqual([
			{
				key: 'mulgore-tauren',
				name: 'Mulgore Tauren',
				desc: 'You know the Druidcraft cantrip.',
				speed: null,
				spellsByLevel: [{ level: 1, spell: 'Druidcraft' }],
			},
			{ key: 'highmountain-tauren', name: 'Highmountain Tauren', desc: 'You can climb.', speed: null, spellsByLevel: [] },
			{ key: 'taunka', name: 'Taunka', desc: 'You resist cold.', speed: null, spellsByLevel: [] },
		]);
	});

	it('names the lineage trait in the grants', () => {
		expect(parsed?.grants).toEqual({ lineageTrait: 'Tauren Lineage' });
	});

	it('keeps the options out of the traits, which stay in order', () => {
		expect(parsed?.traits.map((trait) => [trait.name, trait.order])).toEqual([
			['Hooves', 1],
			['Tauren Lineage', 2],
			['Languages', 3],
		]);
	});

	/** Options nested a level down, the way the converter writes a trait's own entries. */
	it('reads options nested under the lineage trait', () => {
		const troll = parseSpecies(
			`# Troll

- **Size**: Medium

## Traits

### Troll Lineage

Choose one of the following.

#### Darkspear Troll

You throw spears.

#### Zandalari Troll

You regenerate.

### Tusks

You gore.`,
			'troll-wow',
			'Troll',
		);

		expect(troll?.grants).toEqual({ lineageTrait: 'Troll Lineage' });
		expect(troll?.lineages.map((lineage) => [lineage.key, lineage.desc])).toEqual([
			['darkspear-troll', 'You throw spears.'],
			['zandalari-troll', 'You regenerate.'],
		]);
		expect(troll?.lineages.map((lineage) => [lineage.speed, lineage.spellsByLevel])).toEqual([
			[null, []],
			[null, []],
		]);
		expect(troll?.traits.map((trait) => trait.name)).toEqual(['Troll Lineage', 'Tusks']);
		expect(troll?.traits[0]?.desc).toBe('Choose one of the following.');
	});

	/**
	 * The 2024 Elf's lineages are a table inside the trait's prose. With no option
	 * the note sets apart, nothing is guessed out of the text.
	 */
	it('leaves a lineage trait with no separate options as it is today', () => {
		const elf = parseSpecies(
			'# Elf\n\n- **Size**: Medium\n\n## Traits\n\n### Elven Lineage\n\n| Lineage | Level 1 |\n|---|---|\n| Drow | Darkvision |\n\n### Trance\n\nYou rest.',
			'elf-xphb',
			'Elf',
		);

		expect(elf?.grants).toEqual({});
		expect(elf?.lineages).toEqual([]);
		expect(elf?.traits.map((trait) => trait.name)).toEqual(['Elven Lineage', 'Trance']);
	});

	/**
	 * "lineage" holds "age", and a lineage often mentions a trait the species
	 * already has. Only whole names, in the run straight after the lineage trait,
	 * are options.
	 */
	it('takes no option from part of a word or from past an ordinary trait', () => {
		const elf = parseSpecies(
			'# Elf\n\n- **Size**: Medium\n\n## Traits\n\n### Elven Lineage\n\nYou are part of a lineage. Your Darkvision grows.\n\n### Age\n\nYou mature.\n\n### Trance\n\nYou rest.\n\n### Darkvision\n\nYou see.',
			'elf-xphb',
			'Elf',
		);

		expect(elf?.grants).toEqual({});
		expect(elf?.lineages).toEqual([]);
		expect(elf?.traits.map((trait) => trait.name)).toEqual(['Elven Lineage', 'Age', 'Trance', 'Darkvision']);
	});

	/** A note's prose need not capitalise an option the way its heading does. */
	it('matches option names whatever their case', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a mulgore tauren or a TAUNKA.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
	});

	/** "Horn" starts "Hornsworn", which follows the list, but the text never names it. */
	it('takes no option whose name only starts a longer word', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a Mulgore Tauren or a Taunka, and Hornsworn elders guide you.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.\n\n### Horn\n\nYou gore.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Horn']);
	});

	/**
	 * A lineage trait may mention an ordinary trait listed straight after it. Only
	 * the names it lists together as a choice are options.
	 */
	it('keeps an ordinary trait the lineage text mentions among the traits', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a Mulgore Tauren, a Highmountain Tauren or a Taunka, unlike your Hooves.\n\n### Hooves\n\nYou have hooves.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual([
			'Mulgore Tauren',
			'Highmountain Tauren',
			'Taunka',
		]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves']);
	});

	/**
	 * A name inside a longer option's name is not an option, and options in bold or
	 * linked, or joined by "and", are still read as a list.
	 */
	it('takes only the whole option names the text lists, through its markdown', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nChoose between **Mulgore Tauren** and [Taunka](species/taunka.md).\n\n### Tauren\n\nYou are big.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Tauren']);
	});

	/** A bullet list is the usual markdown way to write a choice. */
	it('reads options the lineage text lists as bullet points', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou choose one:\n\n- mulgore tauren\n- Highmountain Tauren\n- TAUNKA\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.grants).toEqual({ lineageTrait: 'Tauren Lineage' });
		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual([
			'Mulgore Tauren',
			'Highmountain Tauren',
			'Taunka',
		]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage']);
	});

	/** A table row starting with an option's name lists it, as a bullet does. */
	it('reads options the lineage text lists as table rows', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\n| Lineage | Gift |\n|---|---|\n| Mulgore Tauren | Healing |\n| Taunka | Cold |\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
	});

	it('reads options from any cell of a table row', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\n| d3 | Lineage |\n|---|---|\n| 1 | Mulgore Tauren |\n| 2 | Taunka |\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
	});

	it('reads options listed as plus bullets or numbered items', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\n+ Mulgore Tauren\n1. Highmountain Tauren\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Highmountain Tauren']);
	});

	/** One name is no choice: a lineage text naming one trait sets no option apart. */
	it('takes no option from a lineage text naming a single trait', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nUnlike your Hooves, your lineage is a matter of choice.\n\n### Hooves\n\nYou have hooves.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.grants).toEqual({});
		expect(tauren?.lineages).toEqual([]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves']);
	});

	/** "Your" marks a trait the character has, even at a paragraph's start. */
	it('keeps an ordinary trait that starts a paragraph of the lineage text among the traits', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYour Hooves aside, you pick a lineage.\n\nMulgore Tauren or Taunka.\n\n### Hooves\n\nYou have hooves.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves']);
	});

	/** One name on two bullets is still one name, and one name is no choice. */
	it('takes no option from bullets that all start with the same name', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\n- Taunka live north.\n- Taunka are hardy.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages).toEqual([]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Taunka']);
	});

	/** "Tauren" starts "Tauren Elder"; the text names the longer option, not the shorter trait. */
	it('takes the longer option where one name starts another', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a Tauren Elder or a Taunka.\n\n### Tauren\n\nYou are big.\n\n### Tauren Elder\n\nYou guide.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Tauren Elder', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Tauren']);
	});

	/** Every trait "your" introduces stays a trait, wherever the options are listed. */
	it('keeps every ordinary trait the lineage text introduces with "your" among the traits', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYour **Hooves** and your [Horns](species/horns.md) are strong. You are a Mulgore Tauren, a Highmountain Tauren or a Taunka.\n\n### Hooves\n\nYou have hooves.\n\n### Horns\n\nYou gore.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual([
			'Mulgore Tauren',
			'Highmountain Tauren',
			'Taunka',
		]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves', 'Horns']);
	});

	/** The ticket's own bug, with the ordinary trait written right next to the list. */
	it('keeps an ordinary trait "your" introduces right before the options among the traits', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nUnlike your Hooves, a Mulgore Tauren or a Taunka can swim.\n\n### Hooves\n\nYou have hooves.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves']);
	});

	/** A wikilink may show other words than the option's name: the link's page or heading still names it. */
	it('reads options written as wikilinks that show other text or point at a heading', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a [[Mulgore Tauren|mulgore]], a [[Highmountain Tauren#Lore|climber]], a [[hm-wow|Hill Tauren]] or a [[Tauren#Taunka]].\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.\n\n### Hill Tauren\n\nYou roam.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual([
			'Mulgore Tauren',
			'Highmountain Tauren',
			'Hill Tauren',
			'Taunka',
		]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage']);
	});

	/** "your" before a wikilink keeps its trait a trait, whichever of the link's names is the trait's. */
	it('keeps an ordinary trait "your" introduces as a wikilink among the traits', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYour [[Hooves|hard feet]], your [[horns-page|Horns]] and your [[Tauren#Tail]] are strong. You are a Mulgore Tauren or a Taunka.\n\n### Hooves\n\nYou have hooves.\n\n### Horns\n\nYou gore.\n\n### Tail\n\nYou swat.\n\n### Mulgore Tauren\n\nYou heal.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual(['Mulgore Tauren', 'Taunka']);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage', 'Hooves', 'Horns', 'Tail']);
	});

	/** Every option the lineage text names is sent, however the text sets them out. */
	it.each([
		['one option per sentence', 'A Mulgore Tauren heals. A Highmountain Tauren climbs. A Taunka resists cold.'],
		['em-dashes', 'Mulgore Tauren \u2014 Highmountain Tauren \u2014 Taunka'],
		['plain lines', 'You choose one:\n\nMulgore Tauren\nHighmountain Tauren\nTaunka'],
		['a list and a later sentence', 'You are a Mulgore Tauren or a Highmountain Tauren. Taunka are rare.'],
		['two lists', 'Mulgore Tauren or Taunka; also Highmountain Tauren.'],
		['star bullets', '* Mulgore Tauren\n* Highmountain Tauren\n* Taunka'],
		['bullets that start with an article', '- A Mulgore Tauren\n- An Highmountain Tauren\n- The Taunka'],
		['a list with a note in brackets after each', 'You are a Mulgore Tauren (healing), a Highmountain Tauren (climbing) or a Taunka (cold).'],
		['a serial-comma list, each after "the"', 'You are the Mulgore Tauren, the Highmountain Tauren, or the Taunka.'],
		['a list joined by semicolons or slashes', 'You are a Mulgore Tauren; a Highmountain Tauren / a Taunka.'],
	])('reads every option the lineage text names in %s', (_shape, text) => {
		const tauren = parseSpecies(
			`# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\n${text}\n\n### Mulgore Tauren\n\nYou heal.\n\n### Highmountain Tauren\n\nYou can climb.\n\n### Taunka\n\nYou resist cold.`,
			'tauren-wow',
			'Tauren',
		);

		expect(tauren?.lineages.map((lineage) => lineage.name)).toEqual([
			'Mulgore Tauren',
			'Highmountain Tauren',
			'Taunka',
		]);
		expect(tauren?.traits.map((trait) => trait.name)).toEqual(['Tauren Lineage']);
	});
});

/**
 * A lineage's speed and its spells by level, read from the forms the Warcraft corpus build and the
 * SRD write into each lineage's text. The notes below follow those forms; they are not the corpus
 * notes verbatim.
 */
describe('parseSpecies lineage spells and speed', () => {
	const elf = parseSpecies(
		`# Elf

- **Size**: Medium
- **Speed**: 30 ft.

## Traits

### Elven Lineage

Choose one of the following lineages.

#### Night Elf

You are at home in moonlit forests. At character level 3 you learn [Faerie Fire](spells/faerie-fire.md), and at level 5 Pass without Trace.

#### Void Elf

You also know the [Mind Sliver](spells/mind-sliver.md) cantrip. At character level 3 you learn Entropic Embrace, and at level 5 Misty Step.

#### Nightborne

You know the *Arcane Pulse* cantrip (see below). At character level 3 you learn Detect Magic, and at level 5 Invisibility.

**Arcane Pulse.** A burst of arcane force.

#### Wood Elf

Your Speed increases to 35 feet. You know the Druidcraft cantrip. At character level 3 you learn Longstrider, and at level 5 Pass without Trace.

### Trance

You rest.`,
		'elf-wowaz',
		'Elf',
	);
	const lineage = (name: string) => elf?.lineages.find((entry) => entry.name === name);

	it('reads a cantrip and the level 3 and level 5 spells, by their names alone', () => {
		expect(lineage('Void Elf')).toMatchObject({
			key: 'void-elf',
			speed: null,
			spellsByLevel: [
				{ level: 1, spell: 'Mind Sliver' },
				{ level: 3, spell: 'Entropic Embrace' },
				{ level: 5, spell: 'Misty Step' },
			],
		});
	});

	it('gives only levels 3 and 5 to a lineage that knows no cantrip', () => {
		expect(lineage('Night Elf')?.spellsByLevel).toEqual([
			{ level: 3, spell: 'Faerie Fire' },
			{ level: 5, spell: 'Pass without Trace' },
		]);
	});

	it('names a cantrip without its italics or "(see below)"', () => {
		expect(lineage('Nightborne')?.spellsByLevel[0]).toEqual({ level: 1, spell: 'Arcane Pulse' });
	});

	it('reads the speed a lineage raises', () => {
		expect(lineage('Wood Elf')?.speed).toBe(35);
		expect(lineage('Wood Elf')?.spellsByLevel.map((entry) => entry.spell)).toEqual([
			'Druidcraft',
			'Longstrider',
			'Pass without Trace',
		]);
	});

	it('reads both cantrips a lineage names together', () => {
		const gnome = parseSpecies(
			'# Gnome\n\n- **Size**: Small\n\n## Traits\n\n### Gnomish Lineage\n\nChoose one.\n\n#### Forest Gnome\n\nYou know the *Minor Illusion* cantrip. You also always have the *Speak with Animals* spell prepared.\n\n#### Rock Gnome\n\nYou know the *Mending* and *Prestidigitation* cantrips. You can spend 10 minutes casting *Prestidigitation* to create a Tiny clockwork device.',
			'gnome-xphb',
			'Gnome',
		);

		expect(gnome?.lineages.find((entry) => entry.name === 'Rock Gnome')?.spellsByLevel).toEqual([
			{ level: 1, spell: 'Mending' },
			{ level: 1, spell: 'Prestidigitation' },
		]);
		// "always have ... prepared" is no form the parser reads, so it is left out rather than guessed.
		expect(gnome?.lineages.find((entry) => entry.name === 'Forest Gnome')?.spellsByLevel).toEqual([
			{ level: 1, spell: 'Minor Illusion' },
		]);
	});

	it('reads a Draenei lineage', () => {
		const draenei = parseSpecies(
			'# Draenei\n\n- **Size**: Medium\n\n## Traits\n\n### Draenei Lineage\n\nChoose one.\n\n#### Krokul\n\nBroken by the fel, you endure. You know the Thaumaturgy cantrip. At character level 3 you learn Hellish Rebuke, and at level 5 Darkness.\n\n#### Lightforged Draenei\n\nAt character level 3 you learn Cure Wounds, and at level 5 Lesser Restoration.',
			'draenei-wowaz',
			'Draenei',
		);

		expect(draenei?.lineages[0]).toMatchObject({
			key: 'krokul',
			speed: null,
			spellsByLevel: [
				{ level: 1, spell: 'Thaumaturgy' },
				{ level: 3, spell: 'Hellish Rebuke' },
				{ level: 5, spell: 'Darkness' },
			],
		});
	});

	it('takes no spell name from across two sentences', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nChoose one.\n\n#### Taunka\n\nYou know the old songs\n\nA cantrip you cast is louder. At character level 3 you learn to hunt. Later, and at level 5 you roam.',
			'tauren-wowaz',
			'Tauren',
		);

		expect(tauren?.lineages[0]?.spellsByLevel).toEqual([]);
	});

	it('sends no spells and no speed for a lineage whose text states neither', () => {
		const tauren = parseSpecies(
			'# Tauren\n\n- **Size**: Medium\n\n## Traits\n\n### Tauren Lineage\n\nYou are a Mulgore Tauren or a Taunka.\n\n### Mulgore Tauren\n\nYou are swift across the plains and resist poison.\n\n### Taunka\n\nYou resist cold.',
			'tauren-wowaz',
			'Tauren',
		);

		expect(tauren?.lineages[0]).toEqual({
			key: 'mulgore-tauren',
			name: 'Mulgore Tauren',
			desc: 'You are swift across the plains and resist poison.',
			speed: null,
			spellsByLevel: [],
		});
	});
});
