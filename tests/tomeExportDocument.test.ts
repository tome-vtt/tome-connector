import { describe, expect, it, vi } from 'vitest';

import { FakeEl } from './fixtures/fakeDom';

// Obsidian's globals; the settle wait only needs to resolve.
vi.stubGlobal('sleep', () => Promise.resolve());
vi.stubGlobal('window', { requestAnimationFrame: (done: () => void) => done() });

// Obsidian ships no runtime: the renderer stands in by writing the Markdown it was given into the chapter body.
vi.mock('obsidian', () => ({
	Component: class {},
	TFile: class {
		constructor(public path: string) {}
	},
	MarkdownRenderer: {
		render: (_app: unknown, markdown: string, body: FakeEl) => {
			body.createEl('p', { text: markdown });
			return Promise.resolve();
		},
	},
}));

import { Component, TFile } from 'obsidian';
import type TomeConnectorPlugin from '../src/main';
import { buildExportDocument } from '../src/tomeExportDocument';

// The export only queries the tree for headings and images; this book has neither.
Object.assign(FakeEl.prototype, { querySelectorAll: () => [] });

describe('a book PDF export of a note rewritten outside Obsidian', () => {
	it('renders the chapter from the text on disk, not the stale cached copy', async () => {
		const path = 'Keep/Chapter one.md';
		const file = new (TFile as unknown as new (path: string) => TFile)(path);
		const plugin = {
			app: {
				vault: {
					adapter: { getResourcePath: () => 'app://vault/' },
					getAbstractFileByPath: (wanted: string) => (wanted === path ? file : null),
					read: () => Promise.resolve('---\ntitle: One\n---\nThe gate stands open.'),
					cachedRead: () => Promise.resolve('---\ntitle: One\n---\nThe gate is shut.'),
				},
			},
		} as unknown as TomeConnectorPlugin;
		const host = new FakeEl('div');

		const built = await buildExportDocument(
			plugin,
			host as unknown as HTMLElement,
			new Component(),
			[{ kind: 'chapter', path, title: 'Chapter one', level: 1 }],
			() => undefined,
		);

		const body = host.find('tome-chapter-body')[0]!;
		expect(body.allText()).toContain('The gate stands open.');
		expect(body.allText()).not.toContain('The gate is shut.');
		expect(built.skipped).toEqual([]);
	});
});
