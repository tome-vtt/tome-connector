/**
 * A stand-in for the handful of Obsidian element helpers the adventure review
 * dialog uses, since these tests run with no DOM. It records listeners so a
 * test can fire the same `change`, `click` or `error` the browser would, and
 * tracks which element has focus through `fakeFocus`.
 */

interface ElInfo {
	cls?: string;
	text?: string;
	attr?: Record<string, string>;
}

/** What `activeDocument.activeElement` would be: the last element focused, until it leaves the tree. */
export const fakeFocus: { active: FakeEl | null } = { active: null };

export class FakeEl {
	children: FakeEl[] = [];
	parent: FakeEl | null = null;
	classes = new Set<string>();
	attrs: Record<string, string> = {};
	text = '';
	checked = false;
	disabled = false;
	inert = false;
	src = '';
	loading = '';
	decoding = '';
	alt = '';
	private listeners = new Map<string, (() => void)[]>();

	constructor(readonly tag: string) {}

	createEl(tag: string, info?: ElInfo): FakeEl {
		return this.add(tag, info);
	}
	createDiv(info?: ElInfo): FakeEl {
		return this.add('div', info);
	}
	createSpan(info?: ElInfo): FakeEl {
		return this.add('span', info);
	}
	private add(tag: string, info: ElInfo = {}): FakeEl {
		const child = new FakeEl(tag);
		for (const cls of (info.cls ?? '').split(' ').filter(Boolean)) child.classes.add(cls);
		if (info.text !== undefined) child.text = info.text;
		Object.assign(child.attrs, info.attr ?? {});
		child.parent = this;
		this.children.push(child);
		return child;
	}
	setAttribute(name: string, value: string): void {
		this.attrs[name] = value;
	}
	setText(text: string): void {
		this.text = text;
	}
	empty(): void {
		for (const child of this.children) child.parent = null;
		this.children = [];
	}
	remove(): void {
		if (!this.parent) return;
		this.parent.children = this.parent.children.filter((child) => child !== this);
		this.parent = null;
	}
	/** Whether this element is still inside `root` (itself included). */
	isIn(root: FakeEl): boolean {
		return this === root || (this.parent?.isIn(root) ?? false);
	}
	contains(other: FakeEl | null): boolean {
		return other?.isIn(this) ?? false;
	}
	focus(): void {
		fakeFocus.active = this;
	}
	addClass(cls: string): void {
		this.classes.add(cls);
	}
	removeClass(cls: string): void {
		this.classes.delete(cls);
	}
	toggleClass(cls: string, on: boolean): void {
		if (on) this.classes.add(cls);
		else this.classes.delete(cls);
	}
	hasClass(cls: string): boolean {
		return this.classes.has(cls);
	}
	addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void {
		const wrapped = options?.once
			? () => {
					this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== wrapped));
					listener();
				}
			: listener;
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), wrapped]);
	}
	fire(type: string): void {
		for (const listener of this.listeners.get(type) ?? []) listener();
	}
	/** Every descendant, depth first. */
	all(): FakeEl[] {
		return this.children.flatMap((child) => [child, ...child.all()]);
	}
	find(cls: string): FakeEl[] {
		return this.all().filter((el) => el.hasClass(cls));
	}
	allText(): string {
		return [this.text, ...this.children.map((child) => child.allText())].join(' ');
	}
}

type KeyHandler = (evt: FakeKey) => unknown;
interface FakeKey {
	key: string;
	repeat: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
}

/** A keymap scope: records its key handlers, as Obsidian's `Scope` does. */
export class FakeScope {
	handlers: { modifiers: string[] | null; key: string | null; func: KeyHandler }[] = [];
	constructor(readonly parent?: FakeScope) {}
	register(modifiers: string[] | null, key: string | null, func: KeyHandler): unknown {
		const handler = { modifiers, key, func };
		this.handlers.push(handler);
		return handler;
	}
}

/**
 * Obsidian's keymap, reduced to its scope stack: a key goes to the active
 * scope, and to its parents when no handler there matches. A handler's
 * modifiers must be exactly those held (`[]`: none), as Obsidian's must.
 */
export class FakeKeymap {
	stack: FakeScope[] = [];
	pushScope(scope: FakeScope): void {
		this.stack.push(scope);
	}
	popScope(scope: FakeScope): void {
		this.stack = this.stack.filter((s) => s !== scope);
	}
	/** Presses `key`; says whether a handler took it and whether it asked for the default to be prevented. */
	press(key: string, init: Partial<FakeKey> = {}): { handled: boolean; prevented: boolean } {
		const evt: FakeKey = { key, repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...init };
		const held = (['Ctrl', 'Alt', 'Meta', 'Shift'] as const).filter((mod) => evt[`${mod.toLowerCase()}Key` as keyof FakeKey]);
		const matches = (modifiers: string[] | null) =>
			modifiers === null || (modifiers.length === held.length && held.every((mod) => modifiers.includes(mod)));
		for (let scope: FakeScope | undefined = this.stack[this.stack.length - 1]; scope; scope = scope.parent) {
			const handler = scope.handlers.find((h) => h.key === key && matches(h.modifiers));
			if (handler) return { handled: true, prevented: handler.func(evt) === false };
		}
		return { handled: false, prevented: false };
	}
}

/** The parts of the `obsidian` module the adventure review dialog uses, for `vi.mock`. */
export const fakeObsidian = {
	normalizePath: (path: string) => path,
	setIcon: (el: FakeEl, icon: string) => el.createEl('svg', { attr: { 'data-icon': icon } }),
	Scope: FakeScope,
	Modal: class {
		modalEl = new FakeEl('div');
		// Obsidian draws its close button in modalEl, beside the content rather than in it.
		closeButtonEl = this.modalEl.createDiv({ cls: 'modal-close-button' });
		contentEl = this.modalEl.createDiv({ cls: 'modal-content' });
		scope = new FakeScope();
		constructor(readonly app: { keymap: FakeKeymap }) {
			this.scope.register([], 'Escape', () => {
				this.close();
				return false;
			});
		}
		open(): void {
			this.app.keymap.pushScope(this.scope);
			this.onOpen();
		}
		close(): void {
			this.app.keymap.popScope(this.scope);
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	},
};
