import { App, Notice, TFolder, parseYaml } from 'obsidian';

import type TomeConnectorPlugin from '../main';
import type { BulkReport } from '../bulkSend';
import { obsidianSendPorts } from '../obsidianSendPorts';
import { oneAtATime } from '../oneAtATime';
import type { ScanWarning } from '../recognizers/noteScan';
import { describeError } from '../shared';
import { tomeHttp } from '../tomeApiClient';
import { chosenCampaign, loadCampaignChoice, rememberCampaign, type TomeCampaign } from '../tomeCampaigns';
import { getApiKey } from '../tomeConnectorSettings';
import { readImageAsDataUri } from '../tomeImageEmbedding';
import { TomeProgressNotice } from '../tomeProgressNotice';
import { vaultNotes } from '../vaultNotes';
import { TOME_ROUTES } from '../routes';
import { renderWarnings } from '../syncVaultToTome';
import { entitiesPass, imagesPass, isEntityTarget, isImageTarget, type PassDeps } from './adventurePasses';
import { AdventureReviewModal } from './adventureReviewModal';
import { describeAdventureImport } from './adventureImportNotice';
import { buildAdventurePlan } from './adventureVault';
import { renderBlockText, type ResolvedEntityLink } from './adventureLinkRewrite';
import { writeAdventureIdsToVault } from './writeAdventureIdsToVault';
import { sceneMarkerEdits } from './sceneMarkerEdit';
import type {
	AdventurePlan,
	ImportedChapterResultBody,
	PlannedBlock,
	PlannedEntity,
	PlannedImage,
} from './adventurePlan';

/**
 * The four passes that turn a reviewed {@link AdventurePlan} into a book in
 * Tome: check what already exists, upload the new creatures, magic items
 * and equipment, upload the new maps and props, then send the whole book in
 * one request with entity mentions rewritten into links.
 *
 * **Only pass 3 failing aborts the run.** A partial pass 1 or 2 leaves some
 * `resolvedId`s null; those mentions simply flatten to plain text in pass 3
 * rather than becoming a link, and the book still comes out whole. Sending
 * the same folder again is what pass 0 exists to make cheap. Pass 3 failing
 * is different - creatures and maps landed but there is no book to find them
 * from - and that is reported as its own case.
 */

function chunk<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
	return chunks;
}

async function postJson<TResponse>(
	baseUrl: string,
	path: string,
	body: unknown,
	apiKey: string,
	campaignId: string,
): Promise<TResponse> {
	const result = await tomeHttp.postJsonAndRead<TResponse>({ baseUrl, path, apiKey, campaignId }, JSON.stringify(body));
	if (!result.ok) throw new Error(result.message);
	return result.value;
}

/** `LibraryLookupService.MaxLookupsPerRequest`. */
const MAX_LOOKUPS_PER_REQUEST = 500;

interface ResolveLinksResponseBody {
	matches: { libraryKind: string; name: string; id: string | null }[];
}

/**
 * Asks the server which of the plan's entities it already holds. Throwing
 * here stops the whole run - proceeding would re-upload everything that
 * already exists.
 */
async function resolveLinksPass(
	baseUrl: string,
	apiKey: string,
	campaignId: string,
	plan: AdventurePlan,
): Promise<void> {
	const candidates = plan.entities.filter((entity) => entity.chosen.to !== 'skip');

	for (const batch of chunk(candidates, MAX_LOOKUPS_PER_REQUEST)) {
		const response = await postJson<ResolveLinksResponseBody>(
			baseUrl,
			TOME_ROUTES.resolveLinks,
			{ lookups: batch.map((entity) => ({ libraryKind: entity.chosen.to, name: entity.tomeName })) },
			apiKey,
			campaignId,
		);

		for (const match of response.matches) {
			if (!match.id) continue;
			for (const entity of batch) {
				if (entity.tomeName === match.name && entity.chosen.to === match.libraryKind) {
					entity.resolvedId = match.id;
				}
			}
		}
	}
}

/** The `Entity`-kind library and id a resolved row sends as - never sent itself, only a link target. */
function resolvedLinksByKey(plan: AdventurePlan): Map<string, ResolvedEntityLink> {
	const resolved = new Map<string, ResolvedEntityLink>();
	for (const entity of plan.entities) {
		if (entity.chosen.to === 'skip' || entity.resolvedId === null) continue;
		resolved.set(entity.key, { libraryKind: entity.chosen.to, id: entity.resolvedId });
	}
	return resolved;
}

interface BlockDto {
	kind: string;
	text: string | null;
	libraryKind: string | null;
	itemId: string | null;
	mapStateId: string | null;
	note: string | null;
	audience: string;
}

/**
 * One block as the server wants it, or null when there is nothing to send.
 *
 * A node is dropped rather than sent whenever the row behind it did not
 * land - skipped in the review dialog, or failed on the way up. The server
 * refuses an `Entity` block with no `ItemId`, and rightly: a node pointing
 * at nothing is worse in the scene than no node at all.
 */
function toBlockDto(
	block: PlannedBlock,
	plan: AdventurePlan,
	resolved: Map<string, ResolvedEntityLink>,
	skippedImages: ReadonlySet<string>,
): BlockDto | null {
	if (block.kind !== 'Entity') {
		return {
			kind: block.kind,
			text: renderBlockText(block.text, block.refs, block.imageRefs, resolved, skippedImages),
			libraryKind: null,
			itemId: null,
			mapStateId: null,
			note: null,
			audience: block.audience,
		};
	}

	const row =
		block.from === 'image'
			? plan.images.find((image) => image.key === block.key)
			: plan.entities.find((entity) => entity.key === block.key);

	if (!row || row.chosen.to === 'skip' || row.resolvedId === null) return null;

	return {
		kind: 'Entity',
		text: null,
		libraryKind: row.chosen.to,
		itemId: row.resolvedId,
		mapStateId: null,
		note: block.note,
		audience: block.audience,
	};
}

/**
 * The one place a cover's bytes are actually read - everything before this
 * (the default pick in adventureCover.ts, a change in AdventureReviewModal)
 * only ever moves `plan.coverKey` around, which is free. `null` covers both
 * "no cover chosen" and "the key no longer resolves", so a stale pick left
 * over from a plan mutated after the modal closed degrades to no cover
 * rather than throwing.
 */
async function resolveCoverDataUri(
	app: App,
	plan: AdventurePlan,
	downscale: boolean,
): Promise<string | null> {
	const cover = plan.images.find((image) => image.key === plan.coverKey);
	return cover ? readImageAsDataUri(app, cover.dmPath, 'cover', downscale) : null;
}

async function buildImportRequest(
	app: App,
	plan: AdventurePlan,
	downscale: boolean,
): Promise<unknown> {
	const resolved = resolvedLinksByKey(plan);
	const skippedImages = new Set(
		plan.images.filter((image) => image.chosen.to === 'skip').map((image) => image.key),
	);
	const cover = await resolveCoverDataUri(app, plan, downscale);

	return {
		title: plan.title,
		summary: plan.summary,
		cover,
		chapters: plan.chapters.map((chapter) => ({
			title: chapter.title,
			id: chapter.id,
			scenes: chapter.scenes.map((scene) => ({
				title: scene.title,
				id: scene.id,
				blocks: scene.blocks
					.map((block) => toBlockDto(block, plan, resolved, skippedImages))
					.filter((block): block is BlockDto => block !== null),
			})),
		})),
	};
}

interface ImportAdventureResponseBody {
	id: string;
	created: boolean;
	chaptersCreated: number;
	chaptersMatched: number;
	scenesCreated: number;
	scenesMatched: number;
	blocksWritten: number;
	untouchedChapters: string[];
	untouchedScenes: string[];
	chapters: ImportedChapterResultBody[];
}

function reportImport(
	plan: AdventurePlan,
	response: ImportAdventureResponseBody,
	{ failures, replaced }: { failures: number; replaced: number },
	campaignName: string,
	warnings: ScanWarning[],
): void {
	const message = describeAdventureImport({
		title: plan.title,
		campaignName,
		chapters: response.chaptersCreated + response.chaptersMatched,
		scenes: response.scenesCreated + response.scenesMatched,
		blocks: response.blocksWritten,
		failures,
		replaced,
	});
	// A notice listing what was not read in full stays until dismissed, so there is time to read it.
	new Notice(
		createFragment((fragment) => {
			fragment.appendText(message);
			renderWarnings(fragment, warnings);
		}),
		warnings.length > 0 ? 0 : undefined,
	);
}

/** How many rows `entitiesPass`/`imagesPass` will actually try to send - the same filters each uses. */
function countRemainingTargets(plan: AdventurePlan): { entities: number; images: number } {
	return {
		entities: plan.entities.filter(isEntityTarget).length,
		images: plan.images.filter(isImageTarget).length,
	};
}

/**
 * Runs all four passes. `plan` is mutated throughout - `resolvedId` on each
 * entity and image fills in as it goes - so a caller inspecting `plan`
 * afterward sees exactly what landed.
 *
 * **One bar for the whole run, not one per pass.** Only pass 0 (checking
 * what already exists) has no per-item count worth showing - everything
 * after it does, so the total is fixed once pass 0 finishes (entity and
 * image targets, plus one more step for writing the book itself) and the
 * bar only ever moves forward from there, the same shape `syncFolderToTome`
 * uses for its stages that don't each have their own count.
 */
async function resolveAdventureLinks(
	baseUrl: string,
	apiKey: string,
	campaignId: string,
	plan: AdventurePlan,
	notice: TomeProgressNotice,
): Promise<boolean> {
	try {
		await resolveLinksPass(baseUrl, apiKey, campaignId, plan);
		return true;
	} catch (error) {
		notice.hide();
		new Notice(`Tome connector: could not check what Tome already has - nothing was sent. ${describeError(error)}`);
		return false;
	}
}

function reportAdventureFailures(
	entityReport: BulkReport<PlannedEntity>,
	imageReport: BulkReport<PlannedImage>,
): number {
	const failureCount = entityReport.failed.length + imageReport.failed.length;
	if (failureCount > 0) {
		console.warn('Tome Connector: adventure import had failures', {
			entities: entityReport.failed,
			images: imageReport.failed,
		});
	}
	return failureCount;
}

/** How many uploads replaced an existing library item of the same name. */
function countReplaced(
	entityReport: BulkReport<PlannedEntity>,
	imageReport: BulkReport<PlannedImage>,
): number {
	return [...entityReport.sent, ...imageReport.sent].filter((outcome) => outcome.replaced).length;
}

/** The upload passes over the vault: the send module's Obsidian ports and the vault's notes. */
function passDeps(plugin: TomeConnectorPlugin, warnings: ScanWarning[]): PassDeps {
	return {
		ports: obsidianSendPorts(plugin.app, plugin.settings.downscaleImages),
		readNote: (path) => vaultNotes(plugin.app).read(path),
		parseYaml,
		sleep,
		warn: (warning) => warnings.push(warning),
	};
}

export async function runAdventureImport(
	plugin: TomeConnectorPlugin,
	plan: AdventurePlan,
	campaign: TomeCampaign,
): Promise<void> {
	const notice = new TomeProgressNotice(`Tome connector: checking what Tome already has for "${plan.title}"…`);
	try {
		await importAdventure(plugin, plan, campaign, notice);
	} catch (error) {
		// The caller reports it; the bar must not stay on screen behind that.
		notice.hide();
		throw error;
	}
}

async function importAdventure(
	plugin: TomeConnectorPlugin,
	plan: AdventurePlan,
	{ id: campaignId, name: campaignName }: TomeCampaign,
	notice: TomeProgressNotice,
): Promise<void> {
	const apiKey = getApiKey(plugin);
	const baseUrl = plugin.settings.baseUrl;
	if (!(await resolveAdventureLinks(baseUrl, apiKey, campaignId, plan, notice))) return;

	const targets = countRemainingTargets(plan);
	const totalSteps = targets.entities + targets.images + 1;
	notice.setProgress(0, totalSteps);

	const warnings: ScanWarning[] = [];
	const deps = passDeps(plugin, warnings);
	const destination = { baseUrl, apiKey, campaignId };

	notice.setMessage(`Tome connector: sending "${plan.title}" - uploading creatures, magic items and equipment…`);
	const entityReport = await entitiesPass(deps, plan, destination, (done) => notice.setProgress(done, totalSteps));

	notice.setMessage(`Tome connector: sending "${plan.title}" - uploading maps and props…`);
	const imageReport = await imagesPass(deps, plan, destination, (done) => notice.setProgress(targets.entities + done, totalSteps));

	notice.setMessage(`Tome connector: sending "${plan.title}" - writing the book…`);
	notice.setProgress(targets.entities + targets.images, totalSteps);
	let response: ImportAdventureResponseBody;
	try {
		const request = await buildImportRequest(plugin.app, plan, plugin.settings.downscaleImages);
		response = await postJson<ImportAdventureResponseBody>(
			baseUrl,
			TOME_ROUTES.importAdventure,
			request,
			apiKey,
			campaignId,
		);
	} catch (error) {
		notice.hide();
		new Notice(
			`Tome connector: creatures and maps were sent, but "${plan.title}" itself was not. ` +
				`Sending "${plan.folder}" again is safe. ${describeError(error)}`,
		);
		return;
	}

	notice.setProgress(totalSteps, totalSteps);
	notice.hide();
	const failureCount = reportAdventureFailures(entityReport, imageReport);

	// Best-effort and after the fact: a note that fails to write its id is no worse off
	// than before this existed, so nothing here is allowed to turn a successful import
	// into a failed one.
	try {
		await writeAdventureIdsToVault(plugin.app, plan, response.chapters, sceneMarkerEdits(plan, response.chapters));
	} catch (error) {
		console.warn('Tome Connector: could not write ids back into the vault.', error);
	}

	const replaced = countReplaced(entityReport, imageReport);
	reportImport(plan, response, { failures: failureCount, replaced }, campaignName, warnings);
}

/**
 * Parses `folder`, opens the review dialog, and runs the four passes if the
 * user presses Send. The entry point every command and menu item calls.
 * One at a time, from the parse through the last pass.
 */
export const runAdventureFolderImport = oneAtATime(
	async (plugin: TomeConnectorPlugin, folder: TFolder): Promise<void> => {
		// Every caller fires this with `void`, so anything thrown would go unseen.
		try {
			await importAdventureFolder(plugin, folder);
		} catch (error) {
			console.error('Tome Connector: adventure import failed', error);
			new Notice(`Tome connector: ${describeError(error)}`);
		}
	},
	() => new Notice('Tome connector: an adventure import is already running.'),
);

async function importAdventureFolder(plugin: TomeConnectorPlugin, folder: TFolder): Promise<void> {
	const choice = await loadCampaignChoice(plugin);
	if (choice === null) return;

	const notice = new TomeProgressNotice(`Tome connector: reading "${folder.name}"…`);
	let plan: AdventurePlan;
	try {
		plan = await buildAdventurePlan(plugin.app, folder, (done, total) => notice.setProgress(done, total));
	} finally {
		notice.hide();
	}

	// Awaited, not fired from the callback: the guard has to hold through the send.
	const campaignId = await new Promise<string | null>((resolve) => {
		new AdventureReviewModal(plugin.app, plan, choice, resolve).open();
	});
	if (campaignId === null) return;

	void rememberCampaign(plugin, campaignId);
	await runAdventureImport(plugin, plan, chosenCampaign(choice, campaignId));
}
