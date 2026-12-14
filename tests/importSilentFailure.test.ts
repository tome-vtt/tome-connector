import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type TomeConnectorPlugin from '../src/main';
import type { BulkReport } from '../src/bulkSend';

/**
 * Every caller starts the folder Reference import and the Storybook adventure import
 * with `void`, so an error thrown outside their own catches would otherwise be an
 * unhandled rejection the user never sees.
 */

const notices: string[] = [];
const hidden = vi.hoisted(() => ({ count: 0 }));
const state = vi.hoisted(() => ({
	reviewBreaks: false,
	planBreaks: false,
	entities: (): Promise<BulkReport<unknown>> => Promise.resolve({ sent: [], failed: [], cancelled: false }),
	images: (): Promise<BulkReport<unknown>> => Promise.resolve({ sent: [], failed: [], cancelled: false }),
}));
// Obsidian's globals.
vi.stubGlobal('sleep', () => Promise.resolve());
vi.stubGlobal('createFragment', (build: (fragment: { text: string; appendText: (text: string) => void }) => void) => {
	const fragment = {
		text: '',
		appendText(text: string) {
			this.text += text;
		},
	};
	build(fragment);
	return fragment;
});
vi.stubGlobal('document', {
	body: { className: '', createDiv: () => ({ remove: () => undefined }) },
	head: { innerHTML: '' },
});
vi.mock('obsidian', () => ({
	App: class {},
	Component: class {
		load(): void {}
		unload(): void {}
	},
	Modal: class {},
	Notice: class {
		constructor(message: string | { text: string }) {
			notices.push(typeof message === 'string' ? message : message.text);
		}
	},
	TFile: class {},
	TFolder: class {},
	normalizePath: (path: string) => path,
	parseYaml: () => ({}),
}));
vi.mock('../src/tomeProgressNotice', () => ({
	TomeProgressNotice: class {
		setProgress(): void {}
		setMessage(): void {}
		hide(): void {
			hidden.count++;
		}
	},
}));
vi.mock('../src/tomeConnectorSettings', () => ({ getApiKey: () => 'key' }));
vi.mock('../src/tomeCampaigns', () => ({
	chooseCampaign: () => Promise.resolve({ id: 'c1', name: 'Campaign' }),
	loadCampaignChoice: () => Promise.resolve({ campaigns: [{ id: 'c1', name: 'Campaign' }], campaignId: 'c1' }),
	chosenCampaign: () => ({ id: 'c1', name: 'Campaign' }),
	rememberCampaign: () => Promise.resolve(),
	renderCampaignSelector: () => undefined,
}));
vi.mock('../src/tomeChapterPlan', () => ({
	buildChapterPlan: () => {
		if (state.planBreaks) throw new Error('the folder plan broke');
		return [];
	},
	countChapters: () => 1,
}));
vi.mock('../src/tomeExportDocument', () => ({
	buildExportDocument: () => Promise.reject(new Error('the folder would not render')),
}));
const uploadReferencePdf = vi.hoisted(() => vi.fn());
vi.mock('../src/tomeReferenceUpload', () => ({ uploadReferencePdf, formatBytes: () => '' }));
vi.mock('../src/adventure/adventureVault', () => ({
	buildAdventurePlan: () =>
		Promise.resolve({ folder: 'Keep', title: 'Keep', summary: null, chapters: [], entities: [], images: [], coverKey: null }),
}));
vi.mock('../src/adventure/adventureReviewModal', () => ({
	AdventureReviewModal: class {
		constructor(_app: unknown, _plan: unknown, _choice: unknown, private readonly resolve: (id: string | null) => void) {}
		open(): void {
			if (state.reviewBreaks) throw new Error('the review dialog broke');
			this.resolve('c1');
		}
	},
}));
const postJsonAndRead = vi.hoisted(() => vi.fn());
vi.mock('../src/tomeApiClient', () => ({ tomeHttp: { postJsonAndRead } }));
vi.mock('../src/adventure/adventurePasses', () => ({
	entitiesPass: () => state.entities(),
	imagesPass: () => state.images(),
	isEntityTarget: () => true,
	isImageTarget: () => false,
}));
vi.mock('../src/adventure/writeAdventureIdsToVault', () => ({ writeAdventureIdsToVault: () => Promise.resolve() }));
vi.mock('../src/obsidianSendPorts', () => ({ obsidianSendPorts: () => ({}) }));

const { runFolderExport } = await import('../src/syncFolderToTome');
const { runAdventureFolderImport } = await import('../src/adventure/sendAdventureToTome');

const plugin = { app: { vault: { getName: () => 'Vault' } }, settings: { baseUrl: 'https://tome.example.com/' } } as unknown as TomeConnectorPlugin;
const folder = { name: 'Keep', children: [] } as unknown as Parameters<typeof runFolderExport>[1];

function sent(replaced: boolean) {
	return { item: { label: 'Goblin', path: 'Goblin.md', value: {} }, ok: true, id: 'id', message: null, attempts: 1, replaced };
}

let logged: MockInstance<typeof console.error>;
beforeEach(() => {
	notices.length = 0;
	hidden.count = 0;
	state.reviewBreaks = false;
	state.planBreaks = false;
	state.entities = () => Promise.resolve({ sent: [], failed: [], cancelled: false });
	state.images = () => Promise.resolve({ sent: [], failed: [], cancelled: false });
	postJsonAndRead.mockReset();
	uploadReferencePdf.mockReset();
	logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	logged.mockRestore();
});

describe('imports that fail before they send', () => {
	it('shows a notice and uploads nothing when the folder plan throws', async () => {
		state.planBreaks = true;

		await runFolderExport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the folder plan broke']);
		expect(uploadReferencePdf).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledOnce();
	});

	it('hides the folder progress bar and shows a notice when rendering the folder throws', async () => {
		await runFolderExport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the folder would not render']);
		expect(hidden.count).toBe(1);
		expect(uploadReferencePdf).not.toHaveBeenCalled();
	});

	it('shows a notice and sends nothing when the adventure review dialog throws', async () => {
		state.reviewBreaks = true;

		await runAdventureFolderImport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the review dialog broke']);
		expect(postJsonAndRead).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledOnce();
	});

	it('hides the progress notice and shows a notice when an adventure pass throws', async () => {
		state.entities = () => Promise.reject(new Error('the creature pass broke'));

		await runAdventureFolderImport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the creature pass broke']);
		// Once after reading the folder, once when the pass broke.
		expect(hidden.count).toBe(2);
		// The plan names nothing to look up, so the book is the only request it could have made.
		expect(postJsonAndRead).not.toHaveBeenCalled();
	});
});

describe('an adventure import that finishes', () => {
	it('says how many uploads replaced an existing item of the same name', async () => {
		state.entities = () => Promise.resolve({ sent: [sent(true), sent(false)], failed: [], cancelled: false });
		state.images = () => Promise.resolve({ sent: [sent(true)], failed: [], cancelled: false });
		postJsonAndRead.mockResolvedValue({
			ok: true,
			value: { chaptersCreated: 1, chaptersMatched: 0, scenesCreated: 2, scenesMatched: 0, blocksWritten: 1, chapters: [] },
		});

		await runAdventureFolderImport(plugin, folder);

		expect(notices).toEqual([
			'Tome connector: "Keep" sent to Campaign - 1 chapter, 2 scenes, 1 block. ' +
				'2 replaced an existing item of the same name.',
		]);
		expect(logged).not.toHaveBeenCalled();
	});
});
