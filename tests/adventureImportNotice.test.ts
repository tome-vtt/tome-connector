import { describe, expect, it } from 'vitest';

import { describeAdventureImport } from '../src/adventure/adventureImportNotice';

/** The notice the adventure import shows once the book is written. */

const sent = {
	title: 'The Sunless Keep',
	campaignName: 'Campaign',
	chapters: 1,
	scenes: 1,
	blocks: 1,
	failures: 0,
	replaced: 0,
};

describe('the adventure import notice', () => {
	it('counts one chapter, scene and block in the singular', () => {
		expect(describeAdventureImport(sent)).toBe(
			'Tome connector: "The Sunless Keep" sent to Campaign - 1 chapter, 1 scene, 1 block.',
		);
	});

	it('counts many chapters, scenes and blocks in the plural', () => {
		expect(describeAdventureImport({ ...sent, chapters: 2, scenes: 2, blocks: 2 })).toBe(
			'Tome connector: "The Sunless Keep" sent to Campaign - 2 chapters, 2 scenes, 2 blocks.',
		);
	});

	it('leaves out what it wrote none of', () => {
		expect(describeAdventureImport({ ...sent, chapters: 0, scenes: 0, blocks: 0 })).toBe(
			'Tome connector: "The Sunless Keep" sent to Campaign.',
		);
	});

	it('says how many items replaced an existing item of the same name', () => {
		expect(describeAdventureImport({ ...sent, replaced: 2 })).toBe(
			'Tome connector: "The Sunless Keep" sent to Campaign - 1 chapter, 1 scene, 1 block. ' +
				'2 replaced an existing item of the same name.',
		);
	});

	it('says nothing about replacing when nothing was replaced, and names failures', () => {
		expect(describeAdventureImport({ ...sent, failures: 1 })).toBe(
			'Tome connector: "The Sunless Keep" sent to Campaign - 1 chapter, 1 scene, 1 block. ' +
				'1 item failed - see the console.',
		);
	});
});
