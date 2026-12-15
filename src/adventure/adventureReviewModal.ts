import { App, Modal } from 'obsidian';

import { renderChoices, type SelectOption } from './adventureChoices';
import { type Enlarge, IMAGE_OPTIONS, renderImageTiles } from './adventureImageTiles';
import { openImageViewer } from './adventureImageViewer';
import { PAGE_SIZE, renderCover, renderShowMore } from '../coverPicker';
import { ENTITY_LABELS, groupBy, IMAGE_LABELS, setAll, summariseImport } from './adventureReviewRows';
import type {
	AdventurePlan,
	EntityDestination,
	ImageDestination,
	PlannedEntity,
	PlannedImage,
} from './adventurePlan';
import { renderCampaignSelector, type CampaignChoice } from '../tomeCampaigns';

/**
 * Shows what an adventure folder parsed into and waits for a yes, following
 * the `ConfirmSyncModal` idiom in `syncVaultToTome.ts`.
 *
 * **Groups collapsed by default, 50 rows at a time when expanded.** A big
 * book can carry a few hundred entities and images; the opening screen is a
 * handful of group headers, each `N creatures -> Send as NPCs` with a
 * set-all control beside it, and most runs never need to expand one at all.
 *
 * Image groups expand into a grid of picture tiles (`adventureImageTiles.ts`),
 * because deciding whether a picture is a battle map or a piece of scene art
 * is a question about the picture and its filename rarely answers it.
 */

/**
 * Short labels, not "Send as NPC" - the group header already names the
 * category ("31 creatures"), so the pill only has to name the destination.
 * That is also what keeps four of these plus a name fitting on one line at
 * Obsidian's default modal width; see the CSS rule this feeds for the rest
 * of the story.
 */
const ENTITY_OPTIONS: SelectOption<EntityDestination['to']>[] = [
	{ value: 'NonPlayerCharacter', label: 'NPC' },
	{ value: 'MagicItem', label: 'Magic item' },
	{ value: 'EquipmentItem', label: 'Equipment' },
	{ value: 'skip', label: 'Skip' },
];

function renderGroup<TTo extends string>(
	parent: HTMLElement,
	label: string,
	count: number,
	options: SelectOption<TTo>[],
	current: TTo,
	onSetAll: (to: TTo) => void,
	renderRows: (body: HTMLElement) => void,
): void {
	const details = parent.createEl('details', { cls: 'tome-connector-adventure-group' });
	const summary = details.createEl('summary');
	summary.createSpan({ text: `${count} ${label}` });

	const actions = summary.createDiv({ cls: 'tome-connector-adventure-group-actions' });
	// The pills sit inside <summary>, which toggles the details on any click -
	// without this, setting the whole group also collapses it underneath you.
	actions.addEventListener('click', (event) => event.stopPropagation());
	const body = details.createDiv({ cls: 'tome-connector-adventure-group-body' });

	// Defaults to the group's own key - a group is items sharing one
	// suggested destination, and `chosen` starts equal to `suggested`, so
	// that pill is what the library already says about every row inside it
	// until something is changed. Overriding a row still shows here as a
	// mismatch waiting to happen rather than a lie: clicking any pill sets
	// every row back to matching it, same as it always did.
	renderChoices(actions, options, current, (to) => {
		onSetAll(to);
		renderRows(body);
	});

	renderRows(body);
}

export class AdventureReviewModal extends Modal {
	private confirmed = false;
	private campaignId: string;
	/** Closes the large picture view, while it is open. */
	private closeViewer: (() => void) | null = null;

	constructor(
		app: App,
		private readonly plan: AdventurePlan,
		private readonly choice: CampaignChoice,
		/** The chosen campaign on Send (the plan is edited in place), null on Cancel or Close. */
		private readonly onDone: (campaignId: string | null) => void,
	) {
		super(app);
		this.campaignId = choice.campaignId;
	}

	override onOpen(): void {
		this.modalEl.addClass('tome-connector-adventure-modal');
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h3', { text: `Import "${this.plan.title}"` });
		renderCampaignSelector(contentEl, this.choice, (campaignId) => {
			this.campaignId = campaignId;
		});
		contentEl.createEl('p', { text: summariseImport(this.plan) });

		// First, above every group: a cover is a decision about the whole book,
		// not one row among the images inside it. Defaulted by adventureCover.ts
		// before the modal ever opens - a cover-named file if the folder has one,
		// otherwise a random non-map picture - so this always starts on a real
		// answer for the GM to verify or override, never on an empty prompt.
		renderCover(this.app, contentEl.createDiv({ cls: 'tome-connector-adventure-cover' }), this.plan);

		for (const group of groupBy(this.plan.entities, (entity) => entity.suggested.to, ENTITY_LABELS)) {
			renderGroup(
				contentEl,
				group.label,
				group.items.length,
				ENTITY_OPTIONS,
				group.key,
				(to) => setAll<PlannedEntity, EntityDestination>(group.items, { to }),
				(body) => this.renderEntityRows(body, group.items),
			);
		}
		for (const group of groupBy(this.plan.images, (image) => image.suggested.to, IMAGE_LABELS)) {
			renderGroup(
				contentEl,
				group.label,
				group.items.length,
				IMAGE_OPTIONS,
				group.key,
				(to) => setAll<PlannedImage, ImageDestination>(group.items, { to }),
				(body) => renderImageTiles(this.app, body, group.items, this.enlarge),
			);
		}

		this.renderButtons(contentEl);
	}

	/** Returns each row's checked choice (its first when none is), the one Tab lands on in that row. */
	private renderEntityRows(body: HTMLElement, items: PlannedEntity[], shown = PAGE_SIZE): HTMLInputElement[] {
		body.empty();
		const choices = items.slice(0, shown).map((item) => {
			const row = body.createDiv({ cls: 'tome-connector-adventure-row' });
			row.createSpan({ cls: 'tome-connector-adventure-label', text: item.tomeName });
			const inputs = renderChoices(row, ENTITY_OPTIONS, item.chosen.to, (to) => {
				item.chosen = { to };
			});
			return inputs.find((input) => input.checked) ?? inputs[0]!;
		});
		renderShowMore(body, items.length, shown, () => this.renderEntityRows(body, items, shown + PAGE_SIZE)[shown]);
		return choices;
	}

	private renderButtons(parent: HTMLElement): void {
		const buttons = parent.createDiv({ cls: 'tome-connector-sync-buttons' });
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());

		const send = buttons.createEl('button', { text: 'Send', cls: 'mod-cta' });
		send.addEventListener('click', () => {
			this.confirmed = true;
			this.close();
		});
	}

	/** Opens the large view of one picture over the dialog's content. */
	private readonly enlarge: Enlarge = (items, index, onClose) => {
		this.closeViewer = openImageViewer(this, items, index, (last) => {
			this.closeViewer = null;
			onClose(last);
		});
	};

	override onClose(): void {
		// Closing the dialog with the large view open must still take its keys away.
		this.closeViewer?.();
		this.closeViewer = null;
		this.contentEl.empty();
		this.onDone(this.confirmed ? this.campaignId : null);
	}
}
