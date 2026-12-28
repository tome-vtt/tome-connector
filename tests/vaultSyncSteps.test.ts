import { describe, expect, it } from 'vitest';

import type { Sendable } from '../src/recognizers/noteScan';
import type { NoteSource } from '../src/scopeReader';
import { describeReport, runBulkSend, THROTTLE_MS } from '../src/bulkSend';
import { sendScannedToTome, type Destination, type SendPorts } from '../src/sendModule';
import { scanScope } from '../src/vaultSyncSteps';
import { inMemorySendPorts } from './fixtures/inMemorySendPorts';

const DESTINATION = { baseUrl: 'https://tome.example.com/', apiKey: 'key', campaignId: 'campaign-1' };
const GOBLIN = { name: 'Goblin', size: 'Small', type: 'humanoid', ac: 15, hp: 7, stats: [8, 14, 10, 10, 8, 8] };

/** A statblock fence; JSON is YAML, so `JSON.parse` stands in for Obsidian's parser. */
const statblock = (block: Record<string, unknown>): string => '```statblock\n' + JSON.stringify(block) + '\n```\n';

function vault(notes: Record<string, { tags?: string[]; content: string }>): NoteSource {
	return {
		paths: () => Object.keys(notes),
		tags: (note) => notes[note.path]?.tags ?? [],
		read: (path) => Promise.resolve({ path, content: notes[path]?.content ?? '', frontmatter: null }),
	};
}

const NOTES = {
	'Bestiary/Goblin.md': { tags: ['#tome'], content: statblock(GOBLIN) },
	'Bestiary/Orc.md': { content: statblock({ ...GOBLIN, name: 'Orc' }) },
	'Session 1.md': { content: 'Nothing to send here.' },
};
const notes = vault(NOTES);

/** Ports over a fresh copy of the same notes, so a send can write its id back into them. */
const portsOverNotes = (status?: number) =>
	inMemorySendPorts({ status, notes: structuredClone(NOTES) });

const labels = (found: { sendables: Sendable[] }) => found.sendables.map((sendable) => sendable.label);

describe('scanScope', () => {
	it('finds the sendables in the whole vault', async () => {
		expect(labels(await scanScope(notes, { kind: 'vault' }, JSON.parse))).toEqual(['Goblin', 'Orc']);
	});

	it('finds only those in a tag scope', async () => {
		expect(labels(await scanScope(notes, { kind: 'tag', tag: 'tome' }, JSON.parse))).toEqual(['Goblin']);
	});

	it('finds nothing in a folder with no sendables, counting each note read', async () => {
		const progress: [number, number][] = [];
		const folder = { kind: 'folder' as const, folder: { path: 'Session 1.md', name: 'Session 1.md' } };

		const found = await scanScope(notes, folder, JSON.parse, (done, total) => progress.push([done, total]));

		expect(found).toEqual({ sendables: [], warnings: [] });
		expect(progress).toEqual([[1, 1]]);
	});

	it('sends only the one note when the scope is that note’s own path', async () => {
		const note = { kind: 'folder' as const, folder: { path: 'Bestiary/Goblin.md', name: 'Goblin.md' } };

		expect(labels(await scanScope(notes, note, JSON.parse))).toEqual(['Goblin']);
	});

	/** The 2026-10-27 test run: each of these was skipped or narrowed without a word. */
	it('lists every block it skips and every entry it changes, under its note', async () => {
		const fence = (language: string, block: Record<string, unknown>) =>
			'```' + language + '\n' + JSON.stringify(block) + '\n```\n';
		const swamp = vault({
			'Swamp.md': {
				content:
					fence('encounter', { name: ' ', creatures: ['Goblin'] }) +
					fence('encounter', { name: 'Frogs', creatures: [{ '2d4': 'Giant Frog' }, { Ogre: { hp: 70 } }, 42] }) +
					fence('statblock', { layout: 'Basic 5e Layout' }) +
					fence('leaflet', { id: 'swamp-map' }) +
					'```zoommap\n{not yaml\n```\n',
			},
		});

		const found = await scanScope(swamp, { kind: 'vault' }, JSON.parse);

		expect(labels(found)).toEqual(['Frogs']);
		expect(found.warnings).toEqual([
			{ path: 'Swamp.md', message: 'Encounter block skipped: it has no name.' },
			{ path: 'Swamp.md', message: 'Frogs: "2d4: Giant Frog" sent as 1 Giant Frog, since dice are not rolled.' },
			{ path: 'Swamp.md', message: 'Frogs: Ogre sent without its overrides, which Tome does not keep.' },
			{ path: 'Swamp.md', message: 'Frogs: creature entry 42 skipped: it names no creature.' },
			{ path: 'Swamp.md', message: 'Statblock block skipped: it has no stats and no monster: reference.' },
			{ path: 'Swamp.md', message: 'Map block skipped: it names no image.' },
			{ path: 'Swamp.md', message: 'Map block skipped: its YAML could not be read.' },
		]);
	});

	it('warns, naming the encounter, when its creatures field is not a list', async () => {
		const fence = (block: Record<string, unknown>) => '```encounter\n' + JSON.stringify(block) + '\n```\n';
		const swamp = vault({
			'Swamp.md': {
				content:
					fence({ name: 'Swamp', creatures: 'Goblin' }) +
					fence({ name: 'Bog', creatures: { Goblin: 2 } }) +
					fence({ name: 'Empty', creatures: null }),
			},
		});

		const found = await scanScope(swamp, { kind: 'vault' }, JSON.parse);

		expect(labels(found)).toEqual(['Swamp', 'Bog', 'Empty']);
		expect(found.warnings).toEqual([
			{ path: 'Swamp.md', message: 'Swamp: sent with no creatures, since creatures: is not a list.' },
			{ path: 'Swamp.md', message: 'Bog: sent with no creatures, since creatures: is not a list.' },
		]);
	});

	it('lists a statblock trait left out for having no name', async () => {
		const goblin = vault({
			'Goblin.md': { content: statblock({ ...GOBLIN, traits: [{ name: ' ', desc: 'Nimble.' }, { name: 'Sneaky', desc: '' }] }) },
		});

		const found = await scanScope(goblin, { kind: 'vault' }, JSON.parse);

		expect(labels(found)).toEqual(['Goblin']);
		expect(found.warnings).toEqual([
			{ path: 'Goblin.md', message: 'Goblin: entry {"name":" ","desc":"Nimble."} left out: it has no name.' },
		]);
	});

	it('leaves a bestiary reference’s traits to the bestiary, warning about none', async () => {
		const goblin = vault({ 'Goblin.md': { content: statblock({ monster: 'Goblin', traits: ['Goblin', 'Humanoid'] }) } });

		expect((await scanScope(goblin, { kind: 'vault' }, JSON.parse)).warnings).toEqual([]);
	});

	it('shortens a long nameless entry in its warning', async () => {
		const goblin = vault({ 'Goblin.md': { content: statblock({ ...GOBLIN, actions: [{ desc: 'x'.repeat(200) }] }) } });

		const [warning] = (await scanScope(goblin, { kind: 'vault' }, JSON.parse)).warnings;

		expect(warning?.message).toBe(`Goblin: entry {"desc":"${'x'.repeat(48)}... left out: it has no name.`);
	});
});

/** What the vault sync runs: each sendable through the ports, paced and retried by runBulkSend. */
function sendSendables(options: {
	sendables: Sendable[];
	ports: SendPorts;
	destination: Destination;
	sleep: (ms: number) => Promise<void>;
	onProgress?: Parameters<typeof runBulkSend<Sendable>>[0]['onProgress'];
	isCancelled?: () => boolean;
}) {
	const { sendables, ports, destination, ...rest } = options;
	return runBulkSend<Sendable>({
		items: sendables.map((sendable) => ({ label: sendable.label, path: sendable.path, value: sendable })),
		throttleMs: THROTTLE_MS,
		send: (item) => sendScannedToTome(ports, item.value, destination),
		...rest,
	});
}

describe('sendSendables', () => {
	const sleep = () => Promise.resolve();
	const scan = async () => (await scanScope(notes, { kind: 'vault' }, JSON.parse)).sendables;

	it('sends each through the ports and reports progress per item', async () => {
		const { ports, sent } = portsOverNotes();
		const progress: [number, number, string][] = [];

		const report = await sendSendables({
			sendables: await scan(),
			ports,
			destination: DESTINATION,
			sleep,
			onProgress: (done, total, latest) => progress.push([done, total, latest.item.label]),
		});

		expect(report.sent.map((outcome) => outcome.id)).toEqual(['id-1', 'id-2']);
		expect(report).toMatchObject({ failed: [], cancelled: false });
		expect(sent.map((request) => request.headers['X-Campaign-Id'])).toEqual(['campaign-1', 'campaign-1']);
		expect(progress).toEqual([[1, 2, 'Goblin'], [2, 2, 'Orc']]);
	});

	it('ends after the current item when stopped', async () => {
		const { ports, sent } = portsOverNotes();
		let done = 0;

		const report = await sendSendables({
			sendables: await scan(),
			ports,
			destination: DESTINATION,
			sleep,
			onProgress: (count) => (done = count),
			isCancelled: () => done >= 1,
		});

		expect(sent).toHaveLength(1);
		expect(report.cancelled).toBe(true);
		expect(report.sent).toHaveLength(1);
	});

	it('reports a refusal without retrying it', async () => {
		const { ports, sent } = portsOverNotes(400);

		const report = await sendSendables({ sendables: await scan(), ports, destination: DESTINATION, sleep });

		expect(report.sent).toEqual([]);
		expect(report.failed.map((outcome) => outcome.reason)).toEqual(['refused', 'refused']);
		expect(sent).toHaveLength(2);
	});

	it('reports an item that cannot be turned into a request as unresolvable, and carries on', async () => {
		const { ports } = portsOverNotes();
		const sendables: Sendable[] = [
			{ kind: 'creature', path: 'A.md', label: 'Gnoll', block: { monster: 'Gnoll' } },
			...(await scan()),
		];

		const report = await sendSendables({ sendables, ports, destination: DESTINATION, sleep });

		expect(report.failed).toHaveLength(1);
		expect(report.failed[0]).toMatchObject({ reason: 'unresolvable', attempts: 0 });
		expect(report.failed[0]?.message).toMatch(/Fantasy Statblocks/);
		expect(report.sent).toHaveLength(2);
	});

	it('counts an item that reached Tome as sent when only its id write fails, and sends it once', async () => {
		const { ports, sent, notes: written } = portsOverNotes();
		const sendables = await scan();
		delete (written as Record<string, unknown>)['Bestiary/Goblin.md'];

		const report = await sendSendables({ sendables, ports, destination: DESTINATION, sleep });

		expect(sent).toHaveLength(2);
		expect(report.failed).toEqual([]);
		expect(report.sent).toMatchObject([
			{
				ok: true,
				id: 'id-1',
				attempts: 1,
				message: 'Sent to Tome, but its id could not be written to Bestiary/Goblin.md: No note at Bestiary/Goblin.md',
			},
			{ ok: true, id: 'id-2', message: null },
		]);
		expect(describeReport(report, 'Test 2')).toBe('2 sent to Test 2, 1 without its id written to the note');
	});

	it('still counts a replaced item as replaced when its id write fails', async () => {
		const { ports } = portsOverNotes();
		const post = ports.postJson.bind(ports);
		ports.postJson = async (target, payload) => ({ ...(await post(target, payload)), replaced: true });
		ports.editNote = () => Promise.reject(new Error('note is locked'));

		const report = await sendSendables({ sendables: await scan(), ports, destination: DESTINATION, sleep });

		expect(describeReport(report, 'Test 2')).toBe(
			'2 sent to Test 2, 2 replaced an existing item of the same name, 2 without its id written to the note',
		);
	});
});
