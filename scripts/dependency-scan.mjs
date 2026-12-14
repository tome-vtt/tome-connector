// The gate's `dependencies` entry (silk.yml): `npm audit` over package-lock.json. On a failure whose
// report lists every finding it prints `dependency-scan: findings: [...]`, which Spider matches against
// the base branch to let through findings the base already has (Spider pipeline-config § 3.15c).
// An audit error, a killed run or a report it cannot account for in full prints no such line.
// Tested by tests/dependencyScan.test.ts.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LOCK = 'package-lock.json';
const FINDINGS = 'dependency-scan: findings: ';

/** Every finding as `package-lock.json npm/<package>@<version> <GHSA id>`, sorted; throws unless the report accounts for all. */
function findings(report, lock) {
	if (report?.auditReportVersion !== 2 || typeof report.vulnerabilities !== 'object' || !report.vulnerabilities) {
		throw new Error('not an npm audit v2 report');
	}
	const entries = Object.entries(report.vulnerabilities);
	if (report.metadata?.vulnerabilities?.total !== entries.length) throw new Error('the report counts more or fewer packages than it lists');
	const found = entries.flatMap(([name, entry]) => {
		if (!Array.isArray(entry?.via) || !entry.via.length) throw new Error(`${name} names no advisory`);
		if (!Array.isArray(entry.nodes) || !entry.nodes.length) throw new Error(`${name} names no installed path`);
		const versions = entry.nodes.map((node) => {
			const version = lock.packages?.[node]?.version;
			if (!node.endsWith(`node_modules/${name}`) || typeof version !== 'string' || !version) {
				throw new Error(`${name}'s path ${node} is not in ${LOCK}`);
			}
			return version;
		});
		return entry.via.flatMap((via) => {
			// A string is a vulnerable dependency, whose own entry carries the advisory.
			if (typeof via === 'string') {
				if (!(via in report.vulnerabilities)) throw new Error(`${name} depends on ${via}, which the report does not list`);
				return [];
			}
			const ghsa = /\/(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})$/.exec(via?.url ?? '')?.[1];
			if (via?.name !== name || !ghsa) throw new Error(`${name} has an advisory with no GHSA id of its own`);
			// ponytail: pairs every advisory with every installed version, ignoring via.range, so a version outside one
			// advisory's range can be over-listed; the base lists it the same way. Check ranges if that ever blocks a landing.
			return versions.map((version) => `${LOCK} npm/${name}@${version} ${ghsa}`);
		});
	});
	if (!found.length) throw new Error('no advisory in the report');
	return [...new Set(found)].sort();
}

/** What the gate prints and its exit code, from npm audit's exit status and stdout and the parsed lockfile. */
export function scanResult({ status, stdout, lock }) {
	const out = [];
	const err = [];
	let report;
	try { report = JSON.parse(stdout); } catch { /* handled below */ }
	if (status === 0 && report && !Object.keys(report.vulnerabilities ?? {}).length) {
		out.push(`dependency scan: no advisories in ${LOCK}`);
		return { code: 0, out, err };
	}
	err.push(`Dependency scan failed for ${LOCK}: ${status === null ? 'npm audit did not finish' : `npm audit exit ${status}`}`);
	if (report?.error) {
		err.push(`npm audit error: ${report.message ?? JSON.stringify(report.error)}`);
		return { code: 1, out, err };
	}
	try {
		// npm audit exits 1 on findings; anything else (killed, or 0 beside a finding) is not a finished scan.
		if (status !== 1) throw new Error('npm audit did not finish with findings');
		const found = findings(report, lock);
		for (const finding of found) out.push(`Vulnerable: ${finding}`);
		out.push(`${FINDINGS}${JSON.stringify(found)}`);
	} catch (error) {
		err.push(`No complete findings: ${error instanceof Error ? error.message : String(error)}`);
	}
	return { code: 1, out, err };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	// shell on Windows only, to find npm.cmd; the arguments are fixed.
	const audit = spawnSync('npm', ['audit', '--json', '--package-lock-only'], {
		encoding: 'utf8',
		shell: process.platform === 'win32',
		maxBuffer: 64 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	if (audit.error) console.error(audit.error.message);
	const result = scanResult({ status: audit.status, stdout: audit.stdout ?? '', lock: JSON.parse(readFileSync(LOCK, 'utf8')) });
	for (const line of result.err) console.error(line);
	for (const line of result.out) console.log(line);
	process.exitCode = result.code;
}
