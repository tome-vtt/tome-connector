import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { findSendables } from '../src/recognizers/noteScan';
import { sendScannedToTome } from '../src/sendModule';
import { bodyOf, inMemorySendPorts } from './fixtures/inMemorySendPorts';

/**
 * A whole-note or bulk send (the note menu, a folder, a tag or the vault) writes Tome's id
 * back the way a code-block button does, so the next scan carries it and a renamed note
 * updates its row in Tome instead of adding a second one.
 */

const DESTINATION = { baseUrl: 'https://tome.example.com/', apiKey: 'key', campaignId: 'campaign-1' };

/** The id Tome issues for the nth send: a GUID, as only a GUID is carried on a re-send. */
const tomeId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Notes = Record<string, { frontmatter?: Record<string, unknown>; content: string }>;

/** The in-memory ports, with the server answering GUIDs the way Tome does. */
function tome(options: { notes?: Notes; files?: Record<string, string>; status?: number } = {}) {
	const vault = inMemorySendPorts(options);
	const post = vault.ports.postJson.bind(vault.ports);
	vault.ports.postJson = async (target, payload) => {
		const result = await post(target, payload);
		return result.ok ? { ...result, id: tomeId(vault.sent.length) } : result;
	};
	return vault;
}

/** What the vault sync does with one note: scan it, then send each thing it holds. */
async function scanAndSend(
	ports: ReturnType<typeof inMemorySendPorts>['ports'],
	path: string,
	content: string,
	frontmatter: Record<string, unknown> | null = null,
) {
	for (const sendable of findSendables({ path, content, frontmatter }, parseYaml)) {
		await sendScannedToTome(ports, sendable, DESTINATION);
	}
}

describe('a whole-note send writes the Tome id back', () => {
	it('writes the id into the encounter block it sent, and the renamed note re-sends it', async () => {
		const notes: Notes = { 'Encounters/Ambush.md': { content: 'intro\n```encounter\nname: Ambush\n```\n' } };
		const { ports, sent } = tome({ notes });

		await scanAndSend(ports, 'Encounters/Ambush.md', notes['Encounters/Ambush.md']!.content);
		expect(notes['Encounters/Ambush.md']!.content).toBe(
			`intro\n\`\`\`encounter\nname: Ambush\nid: ${tomeId(1)}\n\`\`\`\n`,
		);

		// Renamed, then sent again: the id travels in the note, not in its file name.
		notes['Encounters/Goblin ambush.md'] = notes['Encounters/Ambush.md']!;
		delete notes['Encounters/Ambush.md'];
		await scanAndSend(ports, 'Encounters/Goblin ambush.md', notes['Encounters/Goblin ambush.md'].content);
		expect(bodyOf(sent[1]).id).toBe(tomeId(1));
		expect(notes['Encounters/Goblin ambush.md'].content).toBe(
			`intro\n\`\`\`encounter\nname: Ambush\nid: ${tomeId(2)}\n\`\`\`\n`,
		);
	});

	it('writes each block its own id when one note holds several', async () => {
		const path = 'Places/Cave.md';
		const content = '```leaflet\nid: cave\nimage: cave.png\n```\n\n```encounter\nname: Ambush\n```\n';
		const { ports, notes } = tome({ files: { 'cave.png': 'data:image/png;base64,AA==' }, notes: { [path]: { content } } });

		await scanAndSend(ports, path, content);

		expect(notes[path]!.content).toBe(
			`\`\`\`leaflet\nid: cave\nimage: cave.png\ntome_id: ${tomeId(1)}\n\`\`\`\n\n` +
				`\`\`\`encounter\nname: Ambush\nid: ${tomeId(2)}\n\`\`\`\n`,
		);
	});

	it('writes the id into a statblock fence', async () => {
		const path = 'Bestiary/Goblin.md';
		const content = '```statblock\nname: Goblin\nstats: [8, 14, 10, 10, 8, 8]\n```';
		const { ports, notes } = tome({ notes: { [path]: { content } } });

		await scanAndSend(ports, path, content);

		expect(notes[path]!.content).toBe(`\`\`\`statblock\nname: Goblin\nstats: [8, 14, 10, 10, 8, 8]\nid: ${tomeId(1)}\n\`\`\``);
	});

	it('writes nothing when the block changed between the scan and the send', async () => {
		const path = 'Encounters/Ambush.md';
		const { ports, notes } = tome({ notes: { [path]: { content: '```encounter\nname: Ambush at dusk\n```\n' } } });

		await scanAndSend(ports, path, '```encounter\nname: Ambush\n```\n');

		expect(notes[path]!.content).toBe('```encounter\nname: Ambush at dusk\n```\n');
	});

	it("records a frontmatter creature's id as tome_id, which its next send carries", async () => {
		const path = 'Bestiary/Goblin.md';
		const goblin = { statblock: 'inline', name: 'Goblin', stats: [8, 14, 10, 10, 8, 8] };
		const { ports, sent, frontmatter } = tome({ notes: { [path]: { content: '' } } });

		await scanAndSend(ports, path, 'A goblin.', goblin);
		expect(frontmatter[path]).toEqual({ tome_id: tomeId(1) });

		await scanAndSend(ports, path, 'A goblin.', { ...goblin, ...frontmatter[path] });
		expect(bodyOf(sent[1]).id).toBe(tomeId(1));
	});

	it('writes nothing when the server refuses the send', async () => {
		const path = 'Encounters/Ambush.md';
		const content = '```encounter\nname: Ambush\n```\n';
		const { ports, notes, frontmatter } = tome({ status: 400, notes: { [path]: { content } } });

		await scanAndSend(ports, path, content);

		expect(notes[path]!.content).toBe(content);
		expect(frontmatter).toEqual({});
	});
});
