import { Modal, Notice, parseYaml } from 'obsidian';
import type { App } from 'obsidian';

import type TomeConnectorPlugin from './main';
import { describeReport, runBulkSend, sentWithoutId, THROTTLE_MS, type BulkOutcome, type BulkReport } from './bulkSend';
import { oneAtATime } from './oneAtATime';
import { summarise, type ScanWarning, type Sendable, type SendableKind } from './recognizers/noteScan';
import { obsidianSendPorts } from './obsidianSendPorts';
import { sendScannedToTome } from './sendModule';
import { describeScope, type SyncScope } from './scopeReader';
import {
	chosenCampaign,
	loadCampaignChoice,
	rememberCampaign,
	renderCampaignSelector,
	type CampaignChoice,
	type TomeCampaign,
} from './tomeCampaigns';
import { getApiKey } from './tomeConnectorSettings';
import { TomeProgressNotice } from './tomeProgressNotice';
import { vaultNotes } from './vaultNotes';
import { scanScope } from './vaultSyncSteps';
import { describeError } from './shared';

/**
 * Scanning a folder or the whole vault and sending everything found.
 *
 * Until now the only way to move anything was clicking a button on one rendered
 * block, which does not scale to a converted compendium. The policy — pacing,
 * retries, what counts as a failure — lives in `bulkSend.ts` and is tested there;
 * which notes a scope holds is `scopeReader.ts`; this file scans them, asks, and
 * reports.
 */

const KIND_NOUNS: Record<SendableKind, [string, string]> = {
	creature: ['creature', 'creatures'],
	encounter: ['encounter', 'encounters'],
	map: ['map', 'maps'],
	magicItem: ['magic item', 'magic items'],
	equipmentItem: ['piece of equipment', 'pieces of equipment'],
	spell: ['spell', 'spells'],
};

/** What the scan skipped or changed, listed under the note it is in. */
export function renderWarnings(contentEl: Node, warnings: ScanWarning[]): void {
	if (warnings.length === 0) return;

	const byNote = new Map<string, string[]>();
	for (const { path, message } of warnings) {
		const messages = byNote.get(path);
		if (messages) messages.push(message);
		else byNote.set(path, [message]);
	}

	contentEl.createEl('h4', { text: 'Not read in full' });
	const list = contentEl.createEl('ul', { cls: 'tome-connector-sync-failures' });
	for (const [path, messages] of byNote) {
		const item = list.createEl('li', { text: path });
		const reasons = item.createEl('ul');
		for (const message of messages) reasons.createEl('li', { text: message });
	}
}

/**
 * Shows what the scan found and waits for a yes.
 *
 * Nothing is sent before this. A vault-wide scan that started uploading on the
 * command is how somebody ends up with seven hundred creatures in a campaign they
 * were only poking at, and no way to take them back out in one go.
 */
class ConfirmSyncModal extends Modal {
	private confirmed = false;
	private campaignId: string;

	constructor(
		app: App,
		private readonly sendables: Sendable[],
		private readonly warnings: ScanWarning[],
		// Not `scope`: Modal already has one, for hotkeys.
		private readonly syncScope: SyncScope,
		private readonly choice: CampaignChoice,
		/** The chosen campaign on Send, null on Cancel or Close. */
		private readonly onDone: (campaignId: string | null) => void,
	) {
		super(app);
		this.campaignId = choice.campaignId;
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: 'Send to Tome' });
		renderCampaignSelector(contentEl, this.choice, (campaignId) => {
			this.campaignId = campaignId;
		});

		const counts = summarise(this.sendables);
		const lines = (Object.entries(counts) as [SendableKind, number][])
			.filter(([, count]) => count > 0)
			.map(([kind, count]) => `${count} ${KIND_NOUNS[kind][count === 1 ? 0 : 1]}`);

		if (lines.length === 0) {
			contentEl.createEl('p', {
				text: `Nothing to send in ${describeScope(this.syncScope)}.`,
			});
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text:
					'Looked for statblock, encounter, leaflet and zoommap blocks, notes whose ' +
					'frontmatter declares a statblock, plus equipment, magic-item, and spell notes.',
			});
			renderWarnings(contentEl, this.warnings);
			this.addButtons(contentEl, false);
			return;
		}

		contentEl.createEl('p', {
			text: `Found ${lines.join(', ')} in ${describeScope(this.syncScope)}.`,
		});
		contentEl.createEl('p', {
			cls: 'tome-connector-sync-hint',
			text:
				'Anything already sent from these notes will be updated rather than duplicated.' +
				(this.syncScope.kind === 'note' ? '' : ' This can take a while for a large folder.'),
		});
		renderWarnings(contentEl, this.warnings);

		this.addButtons(contentEl, true);
	}

	private addButtons(contentEl: HTMLElement, canSend: boolean): void {
		const buttons = contentEl.createDiv({ cls: 'tome-connector-sync-buttons' });

		buttons.createEl('button', { text: canSend ? 'Cancel' : 'Close' }).addEventListener(
			'click',
			() => this.close(),
		);

		if (!canSend) return;

		const send = buttons.createEl('button', { text: 'Send', cls: 'mod-cta' });
		send.addEventListener('click', () => {
			this.confirmed = true;
			this.close();
		});
	}

	override onClose(): void {
		this.contentEl.empty();
		this.onDone(this.confirmed ? this.campaignId : null);
	}
}

/** A live count while the run is going, and somewhere to press stop. */
class SyncProgressModal extends Modal {
	private cancelled = false;
	private statusEl: HTMLElement | null = null;
	private barEl: HTMLProgressElement | null = null;

	constructor(
		app: App,
		private readonly total: number,
	) {
		super(app);
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: 'Sending to Tome' });
		this.statusEl = contentEl.createEl('p', { text: `0 of ${this.total}…` });
		this.barEl = contentEl.createEl('progress', { cls: 'tome-connector-progress-bar' });
		this.barEl.max = this.total;
		this.barEl.value = 0;

		const buttons = contentEl.createDiv({ cls: 'tome-connector-sync-buttons' });
		buttons.createEl('button', { text: 'Stop' }).addEventListener('click', () => {
			this.cancelled = true;
			// Left open so the run can finish the item in flight and report; closing
			// here would leave the user watching nothing while it wound down.
			this.statusEl?.setText('Stopping after the current item…');
		});
	}

	update(done: number, latest: string): void {
		if (this.cancelled) return;
		this.statusEl?.setText(`${done} of ${this.total} — ${latest}`);
		if (this.barEl) this.barEl.value = done;
	}

	isCancelled(): boolean {
		return this.cancelled;
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * The failures, the sends whose id could not be written, and what the scan skipped or
 * changed, so a run over hundreds of notes says which ones need attention.
 */
class SyncReportModal extends Modal {
	constructor(
		app: App,
		private readonly report: BulkReport<Sendable>,
		private readonly campaignName: string,
		private readonly warnings: ScanWarning[],
	) {
		super(app);
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: describeReport(this.report, this.campaignName) });

		this.addOutcomes('Not sent', this.report.failed);
		this.addOutcomes('Sent, but the id was not written', sentWithoutId(this.report));
		renderWarnings(contentEl, this.warnings);

		contentEl
			.createDiv({ cls: 'tome-connector-sync-buttons' })
			.createEl('button', { text: 'Close', cls: 'mod-cta' })
			.addEventListener('click', () => this.close());
	}

	private addOutcomes(heading: string, outcomes: BulkOutcome<Sendable>[]): void {
		if (outcomes.length === 0) return;
		this.contentEl.createEl('h4', { text: heading });
		const list = this.contentEl.createEl('ul', { cls: 'tome-connector-sync-failures' });
		for (const { item, message, reason } of outcomes) {
			list.createEl('li', { text: `${item.label} (${item.path}) — ${message ?? reason ?? 'unknown error'}` });
		}
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * Scans, asks, sends, reports. Each send writes Tome's id back into its note
 * ({@link sendScannedToTome}); one that lands but cannot is reported as sent, with the problem.
 */
export const runVaultSync = oneAtATime(
	async (plugin: TomeConnectorPlugin, scope: SyncScope): Promise<void> => {
		// Every caller fires this with `void`, so anything thrown would go unseen.
		try {
			await scanAskAndSend(plugin, scope);
		} catch (error) {
			console.error('Tome Connector: sync failed', error);
			new Notice(`Tome connector: ${describeError(error)}`);
		}
	},
	() => new Notice('Tome connector: a sync is already running.'),
);

async function scanAskAndSend(plugin: TomeConnectorPlugin, scope: SyncScope): Promise<void> {
	const choice = await loadCampaignChoice(plugin);
	if (choice === null) return;

	const notice = new TomeProgressNotice('Tome connector: scanning…');
	let scan: { sendables: Sendable[]; warnings: ScanWarning[] };
	try {
		scan = await scanScope(vaultNotes(plugin.app), scope, parseYaml, (done, total) =>
			notice.setProgress(done, total),
		);
	} finally {
		notice.hide();
	}

	// Awaited, not fired from the callback: the guard has to hold through the send.
	const campaignId = await new Promise<string | null>((resolve) => {
		new ConfirmSyncModal(plugin.app, scan.sendables, scan.warnings, scope, choice, resolve).open();
	});
	if (campaignId === null) return;

	void rememberCampaign(plugin, campaignId);
	await send(plugin, scan.sendables, scan.warnings, chosenCampaign(choice, campaignId));
}

async function send(
	plugin: TomeConnectorPlugin,
	sendables: Sendable[],
	warnings: ScanWarning[],
	campaign: TomeCampaign,
): Promise<void> {
	const progress = new SyncProgressModal(plugin.app, sendables.length);
	progress.open();

	try {
		const ports = obsidianSendPorts(plugin.app, plugin.settings.downscaleImages);
		const destination = { baseUrl: plugin.settings.baseUrl, apiKey: getApiKey(plugin), campaignId: campaign.id };
		const report = await runBulkSend<Sendable>({
			items: sendables.map((sendable) => ({ label: sendable.label, path: sendable.path, value: sendable })),
			sleep,
			throttleMs: THROTTLE_MS,
			isCancelled: () => progress.isCancelled(),
			onProgress: (done, _total, latest) => progress.update(done, latest.item.label),
			send: (item) => sendScannedToTome(ports, item.value, destination),
		});

		progress.close();
		new SyncReportModal(plugin.app, report, campaign.name, warnings).open();
	} catch (error) {
		progress.close();
		console.error('Tome Connector: bulk sync failed', error);
		const message = describeError(error);
		new Notice(`Tome connector: ${message}`);
	}
}
