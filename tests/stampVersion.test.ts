import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The release-version workflow runs scripts/stamp-version.mjs on a release/vX.Y.Z
// branch and commits the result: that commit sets main's version (TC-S77-T1). The
// release workflow runs it again on the runner before the build, so the built
// main.js and attached manifest.json carry the tag's version (TC-S52-T1).
const script = resolve(import.meta.dirname, '../scripts/stamp-version.mjs');

let dir: string;

const write = (name: string, value: unknown) =>
	writeFileSync(join(dir, name), `${JSON.stringify(value, null, '\t')}\n`);
const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;

function stamp(tag: string | undefined) {
	const env: Record<string, string | undefined> = { ...process.env, GITHUB_OUTPUT: join(dir, 'output') };
	delete env.RELEASE_TAG;
	if (tag !== undefined) env.RELEASE_TAG = tag;
	return spawnSync(process.execPath, [script], { cwd: dir, env, encoding: 'utf8' });
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'stamp-version-'));
	write('manifest.json', { id: 'tome-connector', version: '1.0.0', minAppVersion: '1.11.4' });
	write('package.json', { name: 'tome-connector', version: '1.0.0' });
	write('versions.json', { '1.0.0': '1.11.4' });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('stamp-version', () => {
	it('turns tag 1.2.3 into version 1.2.3 in manifest.json and package.json', () => {
		const result = stamp('1.2.3');

		expect(result.status).toBe(0);
		expect(read('manifest.json')).toEqual({ id: 'tome-connector', version: '1.2.3', minAppVersion: '1.11.4' });
		expect(read('package.json').version).toBe('1.2.3');
	});

	it('maps the new version to the manifest minAppVersion in versions.json', () => {
		stamp('1.2.3');

		expect(read('versions.json')).toEqual({ '1.0.0': '1.11.4', '1.2.3': '1.11.4' });
	});

	it('keeps the tab-indented layout the repo files use', () => {
		stamp('1.2.3');

		expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe(
			'{\n\t"id": "tome-connector",\n\t"version": "1.2.3",\n\t"minAppVersion": "1.11.4"\n}\n',
		);
	});

	it('reports the version and that a plain tag is no pre-release', () => {
		stamp('1.2.3');

		expect(readFileSync(join(dir, 'output'), 'utf8')).toBe('version=1.2.3\nprerelease=false\n');
	});

	it('stamps a suffixed tag whole and marks it a pre-release', () => {
		const result = stamp('1.2.3-beta.1');

		expect(result.status).toBe(0);
		expect(read('manifest.json').version).toBe('1.2.3-beta.1');
		expect(readFileSync(join(dir, 'output'), 'utf8')).toBe('version=1.2.3-beta.1\nprerelease=true\n');
	});

	it.each([
		['multi-digit numbers', '10.20.30'],
		['zero numbers', '0.0.0'],
		['a hyphen inside the suffix', '1.2.3-rc-1'],
	])('accepts a tag with %s and stamps it in every file', (_, tag) => {
		const result = stamp(tag);

		expect(result.status).toBe(0);
		expect(read('manifest.json').version).toBe(tag);
		expect(read('package.json').version).toBe(tag);
		expect(read('versions.json')).toEqual({ '1.0.0': '1.11.4', [tag]: '1.11.4' });
	});

	it.each([
		['a leading v', 'v1.2.3'],
		['a missing patch number', '1.2'],
		['a leading zero', '01.2.3'],
		['a leading zero in the minor number', '1.02.3'],
		['a leading zero in the patch number', '1.2.03'],
		['a suffix starting with a dot', '1.2.3-.x'],
		['an empty suffix', '1.2.3-'],
		['shell text', '1.2.3$(touch pwned)'],
		['shell text after a valid suffix start', '1.2.3-a$(x)'],
		['a newline and a second line', '1.2.3\nx=1'],
		['a trailing newline', '1.2.3\n'],
		['a refs/tags/ prefix', 'refs/tags/1.2.3'],
		['build metadata', '1.2.3+build'],
		['a branch name', 'main'],
		['an empty tag', ''],
	])('refuses a tag with %s and leaves the files alone', (_, tag) => {
		const result = stamp(tag);

		expect(result.status).toBe(1);
		expect(result.stderr).toContain('is not a release tag: push a tag such as 1.2.3');
		expect(read('manifest.json').version).toBe('1.0.0');
		expect(read('package.json').version).toBe('1.0.0');
		expect(read('versions.json')).toEqual({ '1.0.0': '1.11.4' });
		expect(existsSync(join(dir, 'output'))).toBe(false);
	});

	it('replaces the minAppVersion of a version stamped before, so a re-stamp is not stale', () => {
		write('versions.json', { '1.0.0': '1.11.4', '1.2.3': '1.10.0' });

		const result = stamp('1.2.3');

		expect(result.status).toBe(0);
		expect(read('versions.json')).toEqual({ '1.0.0': '1.11.4', '1.2.3': '1.11.4' });
	});

	it('stamps without GITHUB_OUTPUT, as on a local run', () => {
		const env: Record<string, string | undefined> = { ...process.env, RELEASE_TAG: '1.2.3' };
		delete env.GITHUB_OUTPUT;
		const result = spawnSync(process.execPath, [script], { cwd: dir, env, encoding: 'utf8' });

		expect(result.status).toBe(0);
		expect(read('manifest.json').version).toBe('1.2.3');
	});

	it('refuses to run without a tag', () => {
		const result = stamp(undefined);

		expect(result.status).toBe(1);
		expect(read('manifest.json').version).toBe('1.0.0');
	});
});
