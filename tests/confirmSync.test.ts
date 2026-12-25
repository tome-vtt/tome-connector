import { describe, expect, it, vi } from 'vitest';

import type TomeConnectorPlugin from '../src/main';
import type { SyncScope } from '../src/scopeReader';
import { inMemorySendPorts } from './fixtures/inMemorySendPorts';

/**
 * The "Send to Tome" confirm dialog's wording, for a folder and for one note, and the
 * results dialog's for a send whose id could not be written back.
 *
 * `obsidian` is replaced by a `Modal` that records its text and its buttons; the
 * campaign list and the scan are stubbed, since only the wording is under test.
 */

const shown = { texts: [] as string[], buttons: new Map<string, () => void>() };
let vault = inMemorySendPorts();

vi.mock('obsidian', () => {
	const element = (): Record<string, unknown> => {
		const el: Record<string, unknown> = {
			empty: () => undefined,
			setText: () => undefined,
			createDiv: () => el,
			createEl: (_tag: string, info?: { text?: string }) => {
				if (info?.text !== undefined) shown.texts.push(info.text);
				const child = element();
				child.addEventListener = (_type: string, listener: () => void) => {
					if (info?.text !== undefined) shown.buttons.set(info.text, listener);
				};
				return child;
			},
		};
		return el;
	};

	class Modal {
		contentEl = element();
		constructor(readonly app: unknown) {}
		onOpen(): void {}
		onClose(): void {}
		open(): void {
			shown.texts = [];
			shown.buttons.clear();
			this.onOpen();
		}
		close(): void {
			this.onClose();
		}
	}

	return { Modal, Notice: class {}, parseYaml: () => ({}) };
});

vi.mock('../src/tomeProgressNotice', () => ({
	TomeProgressNotice: class {
		setProgress(): void {}
		hide(): void {}
	},
}));
vi.mock('../src/tomeCampaigns', () => ({
	loadCampaignChoice: () => Promise.resolve({ campaigns: [{ id: 'c1', name: 'Campaign' }], campaignId: 'c1' }),
	renderCampaignSelector: () => undefined,
	rememberCampaign: () => Promise.resolve(),
	chosenCampaign: () => ({ id: 'c1', name: 'Campaign' }),
}));
vi.mock('../src/vaultNotes', () => ({ vaultNotes: () => ({}) }));
vi.mock('../src/obsidianSendPorts', () => ({ obsidianSendPorts: () => vault.ports }));
vi.mock('../src/tomeConnectorSettings', () => ({ getApiKey: () => 'key' }));
vi.mock('../src/vaultSyncSteps', () => ({
	scanScope: () =>
		Promise.resolve({
			sendables: [
				{
					kind: 'creature',
					label: 'Goblin',
					path: 'Bestiary/Goblin.md',
					block: { name: 'Goblin', stats: [8, 14, 10, 10, 8, 8] },
				},
			],
			warnings: [],
		}),
}));

// Obsidian's global, which the send reads even when it has nothing to wait for.
vi.stubGlobal('sleep', () => Promise.resolve());

const { runVaultSync } = await import('../src/syncVaultToTome');

const plugin = {
	app: {},
	settings: { baseUrl: 'https://tome.example.com/' },
} as unknown as TomeConnectorPlugin;

/** Opens the dialog for `scope`, returns its text, and cancels it. */
async function dialogText(scope: SyncScope): Promise<string> {
	// Before the run, not just on open: the scan is awaited first, and a stale Cancel would close the last dialog.
	shown.texts = [];
	shown.buttons.clear();
	const run = runVaultSync(plugin, scope);
	await vi.waitFor(() => expect(shown.buttons.has('Cancel')).toBe(true));
	const text = shown.texts.join('\n');
	shown.buttons.get('Cancel')?.();
	await run;
	return text;
}

describe('the send confirm dialog', () => {
	it('names a folder and warns that a large one takes a while', async () => {
		const text = await dialogText({ kind: 'folder', folder: { path: 'Bestiary', name: 'Bestiary' } });

		expect(text).toContain('Found 1 creature in "Bestiary".');
		expect(text).toContain('This can take a while for a large folder.');
	});

	it('names a single note without its extension and drops the large-folder hint', async () => {
		const text = await dialogText({ kind: 'note', note: { path: 'Bestiary/Goblin.md', basename: 'Goblin' } });

		expect(text).toContain('Found 1 creature in "Goblin".');
		expect(text).not.toContain('large folder');
	});
});

/** Presses Send for the whole vault and returns the results dialog's text. */
async function resultsText(): Promise<string[]> {
	shown.buttons.clear();
	const run = runVaultSync(plugin, { kind: 'vault' });
	await vi.waitFor(() => expect(shown.buttons.has('Send')).toBe(true));
	shown.buttons.get('Send')?.();
	await run;
	return shown.texts;
}

describe('the results dialog', () => {
	it('lists a refused item under "Not sent"', async () => {
		vault = inMemorySendPorts();
		vault.ports.postJson = () =>
			Promise.resolve({ ok: false, status: 400, id: null, message: 'Plan limit', retryable: false });

		expect(await resultsText()).toEqual([
			'0 sent to Campaign, 1 failed',
			'Not sent',
			'Goblin (Bestiary/Goblin.md) — Plan limit',
			'Close',
		]);
	});

	it('lists a send whose id could not be written as sent, not under "Not sent"', async () => {
		vault = inMemorySendPorts();
		vault.ports.setFrontmatter = () => Promise.reject(new Error('note was moved'));

		const texts = await resultsText();

		expect(vault.sent).toHaveLength(1);
		expect(texts).toEqual([
			'1 sent to Campaign, 1 without its id written to the note',
			'Sent, but the id was not written',
			'Goblin (Bestiary/Goblin.md) — Sent to Tome, but its id could not be written to Bestiary/Goblin.md: note was moved',
			'Close',
		]);
	});
});
