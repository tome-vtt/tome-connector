import { Modal, Notice, Setting } from 'obsidian';
import type { App, TextComponent } from 'obsidian';

import type TomeConnectorPlugin from './main';
import { pickDefaultCover } from './adventure/adventureCover';
import { scanCompendium, suggestedKey, suggestedName, uploadPackage, type CompendiumScan } from './contentImport';
import { renderCover, type CoverChoice } from './coverPicker';
import { oneAtATime } from './oneAtATime';
import { describeError } from './shared';
import { validateManifest, type ImportManifest } from './recognizers/compendium/importRequest';
import {
	describeCounts,
	describeReadKinds,
	describeUnavailableFeats,
	isEmpty,
	type AssembleOptions,
	type PackageReport,
} from './recognizers/compendium/package';
import { suggestedAttribution } from './recognizers/compendium/sourceLine';
import { describeScope, type SyncScope } from './scopeReader';
import { tomeHttp } from './tomeApiClient';
import { getApiKey } from './tomeConnectorSettings';
import { readImageAsDataUri } from './tomeImageEmbedding';
import { TomeProgressNotice } from './tomeProgressNotice';
import { vaultNotes } from './vaultNotes';

/**
 * Importing a `ttrpg-convert-cli` compendium as a content source.
 *
 * The sibling of `syncVaultToTome`, and deliberately not the same thing. That one
 * sends N notes as N requests, because a creature is a row in a library. This
 * sends one request: species, backgrounds, feats, spells, subclasses and equipment
 * are not rows, they are *a ruleset*, and the server takes them as a single package
 * it can switch on and off for a campaign.
 *
 * The parsing, the assembly and the licence reading are all in
 * `recognizers/compendium/`, tested against the real corpus. This file scans,
 * asks, posts and reports.
 */

const LICENCES = ['CC-BY-4.0', 'OGL-1.0a', 'personal-use', 'own-work'];
const OTHER = 'other';

/** What the person has typed, carried over when a toggle reopens the dialog. */
type TypedFields = Partial<ImportManifest>;

/** Import on a yes, reassemble on a toggle, null on Cancel or Close. */
type ImportAnswer = { manifest: ImportManifest } | { options: AssembleOptions } | null;

/**
 * Shows what was found, collects the manifest, and waits for a yes.
 *
 * Nothing is uploaded before this. The counts are the important half: a scan that
 * reports "391 spells" and then imports 388 of them is the failure this whole
 * pipeline is built to make visible, so the unparseable notes are listed here
 * rather than mentioned afterwards.
 */
class ConfirmImportModal extends Modal {
	private confirmed = false;
	/** Set when a toggle closes the dialog to be reassembled under new options. */
	private nextOptions: AssembleOptions | null = null;
	private readonly manifest: ImportManifest;

	constructor(
		app: App,
		private readonly report: PackageReport,
		// Not `scope`: Modal already has one, for hotkeys.
		private readonly importScope: SyncScope,
		/** The options this report was built with, so the toggles show their state. */
		private readonly options: AssembleOptions,
		/** Wins over the defaults; a field left alone still follows the new report. */
		private readonly typed: TypedFields,
		/** Shared by every reopen, like `typed`: the cover row changes it in place. */
		private readonly cover: CoverChoice,
		private readonly onDone: (answer: ImportAnswer) => void,
	) {
		super(app);

		this.manifest = {
			key: suggestedKey(importScope),
			name: suggestedName(importScope),
			version: '1.0.0',
			publisher: '',
			// Prefilled only when every note said it is SRD content. Book content
			// arrives blank on purpose - see `suggestedLicense`.
			license: report.suggested.license ?? '',
			attribution: report.suggested.attribution ?? '',
			url: '',
			...typed,
		};
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: 'Import a content source' });

		if (isEmpty(this.report)) {
			this.renderEmpty(contentEl);
			return;
		}

		contentEl.createEl('p', {
			text: `Found ${describeCounts(this.report.counts)} in ${describeScope(this.importScope)}.`,
		});

		this.renderNotImported(contentEl);
		this.renderLicenceNotice(contentEl);
		this.renderToggles(contentEl);
		this.renderLegacyFeats(contentEl);
		renderCover(this.app, contentEl.createDiv({ cls: 'tome-connector-adventure-cover' }), this.cover);
		this.renderFields(contentEl);
		this.addButtons(contentEl, true);
	}

	private renderEmpty(contentEl: HTMLElement): void {
		contentEl.createEl('p', {
			text: `No compendium content in ${describeScope(this.importScope)}.`,
		});
		contentEl.createEl('p', {
			cls: 'tome-connector-sync-hint',
			text:
				'Looked for notes written by ttrpg-convert-cli: ' +
				`${describeReadKinds()}, identified by their cssclasses.`,
		});
		this.addButtons(contentEl, false);
	}

	/** What is in the scope but not in the package, so the numbers add up out loud. */
	private renderNotImported(contentEl: HTMLElement): void {
		const skipped = describeCounts(this.report.unsupported);
		if (skipped !== '') {
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text: `Not included: ${skipped}. Creatures and magic items go to a campaign with "Import Library items to Tome" instead.`,
			});
		}

		// The single most useful line in the dialog: it turns "391 spells" into "74
		// spells you do not already have", which is both the truth and the better
		// answer. Rerunning with the box ticked is a full rescan, which is cheap.
		if (this.report.alreadyShipped > 0) {
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text:
					`${this.report.alreadyShipped} more are SRD content Tome already provides, so they ` +
					'were left out - importing them would give you two of each. Tick the box below to ' +
					'use your own text instead.',
			});
		}

		// Subclasses for a class Tome does not have - the Artificer's, most likely.
		// The server drops them either way; saying so is the difference between
		// content that is missing and content that vanished.
		const orphaned = this.report.orphanedSubclasses;
		if (orphaned.length > 0) {
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text:
					`${orphaned.length} subclass(es) belong to a class Tome does not have and cannot ` +
					`be imported: ${orphaned.slice(0, 4).join(', ')}${orphaned.length > 4 ? '…' : ''}`,
			});
		}

		// 2014 subclasses filed under a 2024 class. What happens to them is the
		// toggle below; this says which way it is currently set.
		const unreachable = this.report.unreachableSubclasses;
		if (unreachable.length > 0) {
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text:
					this.options.raiseEarlySubclassFeatures === true
						? `${unreachable.length} older subclass(es) grant a feature before level 3; ` +
							'those features will be moved to level 3 so a character actually gets them.'
						: `${unreachable.length} subclass(es) grant a feature before level 3, where a ` +
							'subclass is chosen — those features will not be offered. These are older ' +
							'subclasses filed under a 2024 class.',
			});
		}

		if (this.report.failed.length === 0) return;

		contentEl.createEl('p', {
			cls: 'tome-connector-sync-hint',
			text: `${this.report.failed.length} note(s) could not be read and will be left out:`,
		});
		const list = contentEl.createEl('ul', { cls: 'tome-connector-sync-failures' });
		for (const path of this.report.failed.slice(0, 10)) {
			list.createEl('li', { text: path });
		}
	}

	/**
	 * Says plainly whether this content can be shared.
	 *
	 * The point of reading the source lines at all. Someone importing the Player's
	 * Handbook should be told it stays on their account, and someone importing SRD
	 * content should be told the attribution is a licence condition rather than a
	 * nicety - neither is obvious from a form with a "Licence" box on it.
	 */
	private renderLicenceNotice(contentEl: HTMLElement): void {
		const { sources } = this.report;

		if (sources.allSrd) {
			contentEl.createEl('p', {
				cls: 'tome-connector-sync-hint',
				text:
					'Every note says it is SRD content, so this can be offered under CC-BY-4.0. ' +
					'The attribution below is the licence condition, not a courtesy.',
			});
			return;
		}

		const books = suggestedAttribution(sources);
		contentEl.createEl('p', {
			cls: 'tome-connector-sync-hint',
			text:
				`${sources.nonSrdCount} of these notes are book content rather than SRD` +
				`${books === null ? '' : ` (${books})`}. ` +
				'It stays private to your account and cannot be shared. Say what licence you hold it under.',
		});
	}

	/** The two choices that change what gets sent, each re-running the scan. */
	private renderToggles(contentEl: HTMLElement): void {
		const toggle = (
			name: string,
			description: string,
			value: boolean,
			apply: (on: boolean) => AssembleOptions,
		): void => {
			new Setting(contentEl)
				.setName(name)
				.setDesc(description)
				.addToggle((control) =>
					control.setValue(value).onChange((on) => {
						// Reopened on a fresh report rather than patched in place: the
						// counts, the licence notice and the prefilled fields all move
						// together. What the person typed is carried over.
						this.nextOptions = apply(on);
						this.close();
					}),
				);
		};

		if (this.report.alreadyShipped > 0 || this.options.includeSrdContent === true) {
			toggle(
				'Include SRD content',
				'Import the notes Tome already provides too. Their text replaces the built-in copy, ' +
					'which also loses the damage and saving-throw data the built-in spells carry.',
				this.options.includeSrdContent === true,
				(on) => ({ ...this.options, includeSrdContent: on }),
			);
		}

		if (this.report.unreachableSubclasses.length === 0) return;

		toggle(
			'Move early subclass features to level 3',
			'Older subclasses grant features at level 1 or 2, when a 2024 character has not chosen ' +
				'a subclass yet. Turning this on grants them at level 3 instead, which is where the ' +
				'2024 versions put them. Leave it off to import them exactly as written.',
			this.options.raiseEarlySubclassFeatures === true,
			(on) => ({ ...this.options, raiseEarlySubclassFeatures: on }),
		);
	}

	private renderFields(contentEl: HTMLElement): void {
		const fields = [
			['key', 'Key', 'Re-importing the same key replaces this source.'],
			['name', 'Name', 'What it is called in the content list.'],
			['attribution', 'Attribution', 'Who to credit.'],
			['version', 'Version', 'Your own version for this package.'],
			['publisher', 'Publisher', 'Optional.'],
		] as const;

		for (const [property, name, description] of fields) {
			if (property === 'attribution') this.renderLicence(contentEl);
			new Setting(contentEl).setName(name).setDesc(description).addText((text) =>
				text.setValue(this.manifest[property] ?? '').onChange((value) => {
					this.manifest[property] = value;
					this.typed[property] = value;
				}),
			);
		}
	}

	private renderLegacyFeats(contentEl: HTMLElement): void {
		const warning = describeUnavailableFeats(this.report);
		if (warning) contentEl.createEl('p', { cls: 'tome-connector-sync-hint', text: warning });
		if (this.report.legacyFeats === 0) return;
		new Setting(contentEl)
			.setName('Offer older-book feats at level 4')
			.setDesc('File older feats as General feats. Feats with a prerequisite Tome cannot check, such as a race, are still not offered.')
			.addToggle((control) => control
				.setValue(this.options.generalLegacyFeats === true)
				.onChange((on) => {
					this.nextOptions = { ...this.options, generalLegacyFeats: on };
					this.close();
				}));
	}

	/** The common licences, plus "Other" for a box that takes anything else. */
	private renderLicence(contentEl: HTMLElement): void {
		const current = this.manifest.license;
		// Blank (book content) stays unpicked, so `validateManifest` stops the import until one is chosen.
		const common = current === '' || LICENCES.includes(current);
		let other: TextComponent | null = null;
		new Setting(contentEl)
			.setName('Licence')
			.setDesc('CC-BY-4.0 for SRD content, or own-work if it is yours.')
			.addDropdown((menu) => {
				menu.addOption('', 'Choose a licence');
				for (const value of LICENCES) menu.addOption(value, value);
				menu
					.addOption(OTHER, 'Other')
					.setValue(common ? current : OTHER)
					.onChange((value) => {
						other?.inputEl.toggle(value === OTHER);
						this.setLicence(value === OTHER ? (other?.getValue() ?? '') : value);
					});
			})
			.addText((text) => {
				other = text;
				text.setPlaceholder('Licence name').setValue(common ? '' : current);
				text.inputEl.toggle(!common);
				text.onChange((value) => this.setLicence(value));
			});
	}

	private setLicence(value: string): void {
		this.manifest.license = value;
		this.typed.license = value;
	}

	private addButtons(contentEl: HTMLElement, canImport: boolean): void {
		const buttons = contentEl.createDiv({ cls: 'tome-connector-sync-buttons' });
		buttons
			.createEl('button', { text: canImport ? 'Cancel' : 'Close' })
			.addEventListener('click', () => this.close());

		if (!canImport) return;

		buttons.createEl('button', { text: 'Import', cls: 'mod-cta' }).addEventListener('click', () => {
			// Checked here rather than only on the server: a 391-spell package would
			// otherwise cross the wire before being refused for a missing licence.
			const problems = validateManifest(this.manifest);
			if (problems.length > 0) {
				new Notice(`Tome connector: ${problems.join(' ')}`);
				return;
			}

			this.confirmed = true;
			this.close();
		});
	}

	override onClose(): void {
		this.contentEl.empty();
		this.onDone(
			this.confirmed
				? { manifest: this.manifest }
				: this.nextOptions !== null
					? { options: this.nextOptions }
					: null,
		);
	}
}

/**
 * Scans the scope, assembles a package, asks, and posts it.
 *
 * One request, so there is no throttle, no retry ladder and no progress modal -
 * the parts `syncVaultToTome` needs because it sends hundreds.
 */
export const runContentImport = oneAtATime(
	async (plugin: TomeConnectorPlugin, scope: SyncScope): Promise<void> => {
		// Every caller fires this with `void`, so anything thrown would go unseen.
		try {
			await importContent(plugin, scope);
		} catch (error) {
			console.error('Tome Connector: content import failed', error);
			new Notice(`Tome connector: ${describeError(error)}`);
		}
	},
	() => new Notice('Tome connector: an import is already running.'),
);

async function importContent(plugin: TomeConnectorPlugin, scope: SyncScope): Promise<void> {
	const notice = new TomeProgressNotice('Tome connector: reading the compendium…');
	let scan: CompendiumScan;
	try {
		scan = await scanCompendium(
			vaultNotes(plugin.app),
			scope,
			(done, total) => notice.setProgress(done, total),
			(link, from) => plugin.app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null,
		);
	} finally {
		notice.hide();
	}
	const cover: CoverChoice = { images: scan.images, coverKey: pickDefaultCover(scan.images) };

	// Awaited, not fired from a callback: the guard has to hold through the upload.
	let options: AssembleOptions = {};
	// Shared by every reopen: each dialog writes what is typed straight into it.
	const typed: TypedFields = {};
	for (;;) {
		const report = scan.assemble(options);
		const answer = await new Promise<ImportAnswer>((resolve) => {
			new ConfirmImportModal(plugin.app, report, scan.scope, options, typed, cover, resolve).open();
		});
		if (answer === null) return;
		if ('options' in answer) {
			options = answer.options;
			continue;
		}
		const chosen = cover.images.find((image) => image.key === cover.coverKey);
		await upload(plugin, report, answer.manifest, chosen?.dmPath ?? null);
		return;
	}
}

async function upload(
	plugin: TomeConnectorPlugin,
	report: PackageReport,
	manifest: ImportManifest,
	/** The chosen cover's vault path, or null for none. */
	coverPath: string | null,
): Promise<void> {
	// Read before the notice opens: a file that fails to read throws to `runContentImport`'s report.
	const cover =
		coverPath === null
			? null
			: await readImageAsDataUri(plugin.app, coverPath, 'cover', plugin.settings.downscaleImages);
	const notice = new TomeProgressNotice('Tome connector: importing…');
	const outcome = await uploadPackage(
		(path, body, contentType) =>
			tomeHttp.postMultipart(
				{ baseUrl: plugin.settings.baseUrl, path, apiKey: getApiKey(plugin) },
				body,
				contentType,
			),
		manifest,
		report,
		cover,
	);
	notice.hide();

	if (outcome.ok) {
		new Notice(
			[
				`Tome connector: imported ${describeCounts(report.counts)}.`,
				describeUnavailableFeats(report),
				'Switch it on for a campaign in Tome to use it.',
				outcome.coverRefusal,
			].filter(Boolean).join(' '),
		);
		return;
	}
	if (outcome.thrown !== undefined) console.error('Tome Connector: content import failed', outcome.thrown);
	new Notice(`Tome connector: ${outcome.message}`);
}

