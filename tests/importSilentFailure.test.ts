import { describe, expect, it, vi } from 'vitest';

import type TomeConnectorPlugin from '../src/main';

/**
 * Every caller starts the folder Reference import and the Storybook adventure import
 * with `void`, so an error thrown outside their own catches would otherwise be an
 * unhandled rejection the user never sees.
 */

const notices: string[] = [];
const hidden = vi.hoisted(() => ({ count: 0 }));
const review = vi.hoisted(() => ({ breaks: true }));
// Obsidian's global.
vi.stubGlobal('sleep', () => Promise.resolve());
vi.mock('obsidian', () => ({
	App: class {},
	Component: class {
		load(): void {}
		unload(): void {}
	},
	Modal: class {},
	Notice: class {
		constructor(message: string) {
			notices.push(message);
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
		throw new Error('the folder plan broke');
	},
	countChapters: () => 1,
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
			if (review.breaks) throw new Error('the review dialog broke');
			this.resolve('c1');
		}
	},
}));
const postJsonAndRead = vi.hoisted(() => vi.fn());
vi.mock('../src/tomeApiClient', () => ({ tomeHttp: { postJsonAndRead } }));

vi.mock('../src/adventure/adventurePasses', () => ({
	entitiesPass: () => Promise.reject(new Error('the creature pass broke')),
	imagesPass: () => Promise.resolve({ sent: [], failed: [], cancelled: false }),
	isEntityTarget: () => true,
	isImageTarget: () => false,
}));
vi.mock('../src/obsidianSendPorts', () => ({ obsidianSendPorts: () => ({}) }));

const { runFolderExport } = await import('../src/syncFolderToTome');
const { runAdventureFolderImport } = await import('../src/adventure/sendAdventureToTome');

const plugin = { app: { vault: { getName: () => 'Vault' } }, settings: { baseUrl: 'https://tome.example.com/' } } as unknown as TomeConnectorPlugin;
const folder = { name: 'Keep', children: [] } as unknown as Parameters<typeof runFolderExport>[1];

describe('imports that fail before they send', () => {
	it('shows a notice and uploads nothing when the folder plan throws', async () => {
		notices.length = 0;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		await runFolderExport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the folder plan broke']);
		expect(uploadReferencePdf).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it('shows a notice and sends nothing when the adventure review dialog throws', async () => {
		notices.length = 0;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		await runAdventureFolderImport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the review dialog broke']);
		expect(postJsonAndRead).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it('hides the progress notice and shows a notice when an adventure pass throws', async () => {
		notices.length = 0;
		hidden.count = 0;
		postJsonAndRead.mockResolvedValue({ ok: true, value: { matches: [] } });
		review.breaks = false;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		await runAdventureFolderImport(plugin, folder);

		expect(notices).toEqual(['Tome connector: the creature pass broke']);
		// Once after reading the folder, once when the pass broke.
		expect(hidden.count).toBe(2);
		// The plan names nothing to look up, so the book is the only request it could have made.
		expect(postJsonAndRead).not.toHaveBeenCalled();
		logged.mockRestore();
	});
});
