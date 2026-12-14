import { describe, expect, it } from 'vitest';

// The gate's `dependencies` entry (silk.yml) runs scripts/dependency-scan.mjs. Spider reads its
// `dependency-scan: findings: [...]` line to let through findings the base branch already has, so
// the line must appear only when the report lists every finding (Spider pipeline-config § 3.15c).
import { scanResult } from '../scripts/dependency-scan.mjs';

const FINDINGS = 'dependency-scan: findings: ';

const lock = {
	packages: {
		'': { name: 'x' },
		'node_modules/lodash': { version: '4.17.20' },
		'node_modules/minimist': { version: '1.2.5' },
		'node_modules/mkdirp': { version: '0.5.5' },
	},
};

// Trimmed from a real `npm audit --json` (npm 12) on a lockfile with lodash 4.17.20 and minimist 1.2.5.
const advisory = (name: string, ghsa: string) => ({
	source: 1,
	name,
	dependency: name,
	title: 'An advisory',
	url: `https://github.com/advisories/${ghsa}`,
	severity: 'high',
	range: '<9',
});
const vulnerableReport = () => ({
	auditReportVersion: 2,
	vulnerabilities: {
		lodash: {
			name: 'lodash',
			via: [advisory('lodash', 'GHSA-35jh-r3h4-6jhm'), advisory('lodash', 'GHSA-29mw-wpgm-hmr9')],
			nodes: ['node_modules/lodash'],
		},
		minimist: { name: 'minimist', via: [advisory('minimist', 'GHSA-xvch-5gv4-984h')], nodes: ['node_modules/minimist'] },
		mkdirp: { name: 'mkdirp', via: ['minimist'], nodes: ['node_modules/mkdirp'] },
	},
	metadata: { vulnerabilities: { total: 3 } },
});

const run = (status: number | null, report: unknown) =>
	scanResult({ status, stdout: typeof report === 'string' ? report : JSON.stringify(report), lock });
const findingsLines = (out: string[]) => out.filter((line) => line.startsWith(FINDINGS));

describe('dependency scan', () => {
	it('passes and prints no findings line when npm audit finds nothing', () => {
		const result = run(0, { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } });
		expect(result.code).toBe(0);
		expect(findingsLines(result.out)).toEqual([]);
	});

	it('fails and lists every finding as lockfile, npm/package@version and GHSA id', () => {
		const result = run(1, vulnerableReport());
		expect(result.code).toBe(1);
		expect(findingsLines(result.out)).toEqual([
			`${FINDINGS}${JSON.stringify([
				'package-lock.json npm/lodash@4.17.20 GHSA-29mw-wpgm-hmr9',
				'package-lock.json npm/lodash@4.17.20 GHSA-35jh-r3h4-6jhm',
				'package-lock.json npm/minimist@1.2.5 GHSA-xvch-5gv4-984h',
			])}`,
		]);
	});

	it('prints the findings line last, so it is one physical line Spider can match', () => {
		const { out } = run(1, vulnerableReport());
		const last = out[out.length - 1] ?? '';
		expect(last.startsWith(FINDINGS)).toBe(true);
		expect(last).not.toContain('\n');
	});

	it('lists a package once per installed version', () => {
		const report = vulnerableReport();
		report.vulnerabilities.minimist.nodes.push('node_modules/mkdirp/node_modules/minimist');
		const nested = { packages: { ...lock.packages, 'node_modules/mkdirp/node_modules/minimist': { version: '1.2.0' } } };
		const result = scanResult({ status: 1, stdout: JSON.stringify(report), lock: nested });
		expect(findingsLines(result.out)[0]).toContain('"package-lock.json npm/minimist@1.2.0 GHSA-xvch-5gv4-984h"');
		expect(findingsLines(result.out)[0]).toContain('"package-lock.json npm/minimist@1.2.5 GHSA-xvch-5gv4-984h"');
	});

	it('lists a finding once when two installed paths share a version', () => {
		const report = vulnerableReport();
		report.vulnerabilities.minimist.nodes.push('node_modules/mkdirp/node_modules/minimist');
		const nested = { packages: { ...lock.packages, 'node_modules/mkdirp/node_modules/minimist': { version: '1.2.5' } } };
		const [line] = findingsLines(scanResult({ status: 1, stdout: JSON.stringify(report), lock: nested }).out);
		const found = JSON.parse(line!.slice(FINDINGS.length)) as string[];
		expect(found.filter((f) => f.startsWith('package-lock.json npm/minimist@'))).toEqual([
			'package-lock.json npm/minimist@1.2.5 GHSA-xvch-5gv4-984h',
		]);
	});

	it('fails with no findings line when npm audit reports an error', () => {
		const result = run(1, { message: 'request to the registry failed, reason: connect ECONNREFUSED', error: { summary: '', detail: '' } });
		expect(result.code).toBe(1);
		expect(findingsLines(result.out)).toEqual([]);
		expect(result.err.join('\n')).toContain('ECONNREFUSED');
	});

	it('fails with no findings line when npm audit prints no JSON', () => {
		expect(findingsLines(run(1, 'npm error something broke').out)).toEqual([]);
		expect(run(1, '').code).toBe(1);
	});

	it('fails with no findings line when npm audit was killed', () => {
		const result = run(null, vulnerableReport());
		expect(result.code).toBe(1);
		expect(findingsLines(result.out)).toEqual([]);
	});

	it('fails with no findings line when npm audit exits 0 yet lists a vulnerability', () => {
		const result = run(0, vulnerableReport());
		expect(result.code).toBe(1);
		expect(findingsLines(result.out)).toEqual([]);
	});

	describe('prints no findings line for a partial report', () => {
		const partial: [string, (report: ReturnType<typeof vulnerableReport>) => void][] = [
			['a total that disagrees with the list', (r) => { r.metadata.vulnerabilities.total = 4; }],
			['no total', (r) => { delete (r as { metadata?: unknown }).metadata; }],
			['another report version', (r) => { r.auditReportVersion = 1; }],
			['an advisory with no GHSA id', (r) => { r.vulnerabilities.lodash.via[0]!.url = 'https://npmjs.com/advisories/1'; }],
			['an advisory URL that does not end in its GHSA id', (r) => {
				r.vulnerabilities.lodash.via[0]!.url = 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm/withdrawn';
			}],
			['an advisory naming another package', (r) => { r.vulnerabilities.lodash.via[0]!.name = 'minimist'; }],
			['a vulnerable package with no advisory', (r) => { r.vulnerabilities.minimist.via = []; }],
			['a dependency path to a package not listed', (r) => { r.vulnerabilities.mkdirp.via = ['left-pad']; }],
			['a package with no installed path', (r) => { r.vulnerabilities.minimist.nodes = []; }],
			['a path missing from package-lock.json', (r) => { r.vulnerabilities.minimist.nodes = ['node_modules/gone']; }],
			['a path to another package', (r) => { r.vulnerabilities.minimist.nodes = ['node_modules/lodash']; }],
			['no advisory at all', (r) => {
				r.vulnerabilities = { mkdirp: r.vulnerabilities.mkdirp } as typeof r.vulnerabilities;
				r.metadata.vulnerabilities.total = 1;
			}],
		];
		it.each(partial)('%s', (_name, cut) => {
			const report = vulnerableReport();
			cut(report);
			const result = run(1, report);
			expect(result.code).toBe(1);
			expect(findingsLines(result.out)).toEqual([]);
			expect(result.err.join('\n')).toContain('No complete findings');
		});
	});
});
