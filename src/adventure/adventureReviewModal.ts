import { App, Modal } from 'obsidian';

import { basename } from './adventurePaths';
import { PAGE_SIZE, renderCover, renderShowMore, renderThumbnail } from '../coverPicker';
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
 * Image rows carry a thumbnail, because deciding whether a picture is a
 * battle map or a piece of scene art is a question about the picture and its
 * filename rarely answers it. See {@link renderThumbnail} for why that costs
 * nothing until a row is actually on screen.
 */

interface SelectOption<TTo extends string> {
	value: TTo;
	label: string;
}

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

const IMAGE_OPTIONS: SelectOption<ImageDestination['to']>[] = [
	{ value: 'Map', label: 'Map' },
	{ value: 'Prop', label: 'Prop' },
	{ value: 'skip', label: 'Skip' },
];

/** Unique per call, so two rows' (or a group header's) radio inputs never group with each other. */
let choiceGroupCounter = 0;

/**
 * A strip of radio pills - every option named and visible, one click away.
 * Used both for a row's own destination and for a group header's set-all
 * control, so the two look identical and a set-all button says what it does
 * without a tooltip or opening the group to watch a row change.
 *
 * `current` is `null` for a set-all control: there is no single destination
 * that already applies to the whole group, only an action each pill performs.
 * Clicking one still lands on it looking checked, the same way a row's pill
 * does - it just also means "and everyone in this group now matches it".
 */
function renderChoices<TTo extends string>(
	parent: HTMLElement,
	options: SelectOption<TTo>[],
	current: TTo | null,
	onChange: (to: TTo) => void,
): void {
	const group = parent.createDiv({ cls: 'tome-connector-adventure-choices' });
	const name = `tome-adventure-choice-${choiceGroupCounter++}`;

	for (const option of options) {
		const pill = group.createEl('label', { cls: 'tome-connector-adventure-choice' });
		const input = pill.createEl('input', { attr: { type: 'radio', name } });
		input.checked = option.value === current;
		pill.toggleClass('is-checked', input.checked);
		// Checking a radio unchecks its group sibling without an event on the
		// loser, so the class is cleared across the whole group here rather
		// than each pill tending its own.
		input.addEventListener('change', () => {
			for (const sibling of Array.from(group.children)) {
				sibling.toggleClass('is-checked', sibling === pill);
			}
			onChange(option.value);
		});
		pill.createSpan({ text: option.label });
	}
}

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
				(body) => this.renderImageRows(body, group.items),
			);
		}

		this.renderButtons(contentEl);
	}

	private renderEntityRows(body: HTMLElement, items: PlannedEntity[], shown = PAGE_SIZE): void {
		body.empty();
		for (const item of items.slice(0, shown)) {
			const row = body.createDiv({ cls: 'tome-connector-adventure-row' });
			row.createSpan({ cls: 'tome-connector-adventure-label', text: item.tomeName });
			renderChoices(row, ENTITY_OPTIONS, item.chosen.to, (to) => {
				item.chosen = { to };
			});
		}
		renderShowMore(body, items.length, shown, () => this.renderEntityRows(body, items, shown + PAGE_SIZE));
	}

	private renderImageRows(body: HTMLElement, items: PlannedImage[], shown = PAGE_SIZE): void {
		body.empty();
		for (const item of items.slice(0, shown)) {
			const row = body.createDiv({ cls: 'tome-connector-adventure-row' });
			renderThumbnail(this.app, row, item.dmPath);

			const text = row.createDiv({ cls: 'tome-connector-adventure-label' });
			text.createDiv({ text: item.label });
			// The filename is what distinguishes two images whose alt text is the
			// same word, which in a gallery of room maps is most of them.
			text.createDiv({ cls: 'tome-connector-adventure-sub', text: basename(item.dmPath) });
			if (item.playerPath) {
				text.createDiv({ cls: 'tome-connector-adventure-sub', text: 'has a player version' });
			}

			renderChoices(row, IMAGE_OPTIONS, item.chosen.to, (to) => {
				item.chosen = { to };
			});
		}
		renderShowMore(body, items.length, shown, () => this.renderImageRows(body, items, shown + PAGE_SIZE));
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

	override onClose(): void {
		this.contentEl.empty();
		this.onDone(this.confirmed ? this.campaignId : null);
	}
}
