/** The radio choices the adventure review dialog sets destinations with. */

export interface SelectOption<TTo extends string> {
	value: TTo;
	label: string;
}

/** How a strip of choices is drawn: the row pills by default, or a picture tile's joined control. */
export interface ChoiceLook {
	group: string;
	option: string;
	/** Names the group for a screen reader, when nothing beside it already does. */
	label?: string;
}

const PILLS: ChoiceLook = { group: 'tome-connector-adventure-choices', option: 'tome-connector-adventure-choice' };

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
 *
 * Returns the radio inputs in option order, so a caller can put focus back on one.
 */
export function renderChoices<TTo extends string>(
	parent: HTMLElement,
	options: SelectOption<TTo>[],
	current: TTo | null,
	onChange: (to: TTo) => void,
	look: ChoiceLook = PILLS,
): HTMLInputElement[] {
	const attr: Record<string, string> = { role: 'radiogroup' };
	if (look.label) attr['aria-label'] = look.label;
	const group = parent.createDiv({ cls: look.group, attr });
	const name = `tome-adventure-choice-${choiceGroupCounter++}`;

	return options.map((option) => {
		const pill = group.createEl('label', { cls: look.option });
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
		return input;
	});
}
