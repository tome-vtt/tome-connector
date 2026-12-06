import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// GHSA-g3hv-75wg-m249: minimatch 7.0.0 - 11.0.0 can be made to hang on a crafted pattern (TC-S66-T1).
const lock = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package-lock.json'), 'utf8')) as {
	packages: Record<string, { version?: string }>;
};

const inAdvisory = (version: string) => {
	const [major = 0, minor = 0, patch = 0] = version.split(/[.-]/).map(Number);
	return major >= 7 && (major < 11 || (major === 11 && minor === 0 && patch === 0));
};

describe('package-lock.json', () => {
	it('reads the advisory range as >=7.0.0 <11.0.1', () => {
		const versions = ['6.2.0', '7.0.0', '8.0.7', '10.2.6', '11.0.0', '11.0.1', '11.0.10', '3.1.5'];
		expect(versions.filter(inAdvisory)).toEqual(['7.0.0', '8.0.7', '10.2.6', '11.0.0']);
	});

	it('resolves no minimatch inside GHSA-g3hv-75wg-m249', () => {
		const vulnerable = Object.entries(lock.packages)
			.filter(([path, pkg]) => path.endsWith('node_modules/minimatch') && inAdvisory(pkg.version ?? ''))
			.map(([path, pkg]) => `${path}@${pkg.version}`);
		expect(vulnerable).toEqual([]);
	});
});
