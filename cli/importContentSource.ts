import { statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { scanCompendium, suggestedKey, suggestedName, uploadPackage, type ImportHttp } from '../src/contentImport';
import { validateManifest, type ImportManifest } from '../src/recognizers/compendium/importRequest';
import { describeCounts, isEmpty, type PackageReport } from '../src/recognizers/compendium/package';
import { describeScope, type SyncScope } from '../src/scopeReader';
import { describeError } from '../src/shared';
import { createTomeHttp, type TomeTransport } from '../src/tomeHttp';
import { diskNotes } from './diskNotes';

/**
 * Imports one folder of a vault on disk as a Tome content source, through the plugin's own
 * scan and upload, so a machine with no Obsidian can do what the folder menu's
 * **Import as a Tome content source** does. `run.ts` binds it to `fetch` and the console.
 *
 * ponytail: no cover is sent (the plugin's cover is downscaled through the DOM) and the
 * dialog's toggles keep their defaults; add flags when a caller needs either.
 */

const USAGE =
	'Usage: npm run import-content -- <folder> <server> [--vault <dir>] [--license <license>] [--save <file>]\n' +
	'The API key is read from the TOME_API_KEY environment variable.';

interface Input {
	scope: SyncScope;
	vault: string;
	baseUrl: string;
	apiKey: string;
	license?: string;
	save?: string;
}

/** Runs the import and returns the exit code: 0 imported, 1 nothing to import or refused, 2 bad input. */
export async function importFolder(
	argv: string[],
	env: Record<string, string | undefined>,
	transport: TomeTransport,
	print: (line: string) => void,
): Promise<number> {
	const input = readInput(argv, env);
	if (typeof input === 'string') {
		print(input);
		return 2;
	}

	let scan;
	try {
		scan = await scanCompendium(diskNotes(input.vault), input.scope);
	} catch (error) {
		print(`Could not read the folder: ${describeError(error)}`);
		return 1;
	}
	const report = scan.assemble({});
	if (isEmpty(report)) {
		print(`No compendium content in ${describeScope(scan.scope)}.`);
		return 1;
	}
	describeReport(report, scan.scope, print);

	// What the dialog starts with; only the licence, which it never guesses for book content, is the caller's.
	// ponytail: mirrors ConfirmImportModal's defaults; shared, they cost the plugin bundle bytes the ticket forbids.
	const manifest: ImportManifest = {
		key: suggestedKey(scan.scope),
		name: suggestedName(scan.scope),
		version: '1.0.0',
		license: input.license ?? report.suggested.license ?? '',
		attribution: report.suggested.attribution ?? '',
	};
	const problems = validateManifest(manifest);
	if (problems.length > 0) {
		print(`${problems.join(' ')} Pass it with --license.`);
		return 2;
	}

	const tome = { answered: false };
	const outcome = await uploadPackage(sender(input, transport, print, tome), manifest, report);
	if (!outcome.ok) {
		print(`${tome.answered ? 'Tome refused the import' : 'Import failed before Tome answered'}: ${outcome.message}`);
		return 1;
	}
	print(`Imported "${manifest.name}" as ${manifest.key}.`);
	return 0;
}

/** The checked arguments and key, or the message saying what is wrong with them. */
function readInput(argv: string[], env: Record<string, string | undefined>): Input | string {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			allowPositionals: true,
			options: { vault: { type: 'string' }, license: { type: 'string' }, save: { type: 'string' } },
		});
	} catch (error) {
		return `${describeError(error)}\n${USAGE}`;
	}
	const [folderArg, baseUrl] = parsed.positionals;
	if (folderArg === undefined || baseUrl === undefined || parsed.positionals.length > 2) return USAGE;

	// From the environment only, so the key shows in no process list or log.
	const apiKey = env['TOME_API_KEY'] ?? '';
	if (apiKey === '') return 'Set the API key in the TOME_API_KEY environment variable.';
	// fetch's refusal of a header value it cannot send describes the value, key and all.
	if ([...apiKey].some((char) => char < ' ' || char === '\u007f' || char > 'ÿ')) {
		return 'The API key in TOME_API_KEY holds a line break or another character a request header cannot carry.';
	}

	const folder = resolve(folderArg);
	if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return `There is no folder at ${folderArg}.`;
	// A book folder's entries sit elsewhere in its vault; without --vault, its parent stands in.
	const vault = resolve(parsed.values.vault ?? dirname(folder));
	const path = relative(vault, folder).split(sep).join('/');
	if (path === '' || path.startsWith('..') || isAbsolute(path)) return `${folderArg} is not a folder inside ${vault}.`;

	return {
		scope: { kind: 'folder', folder: { path, name: basename(folder) } },
		vault,
		baseUrl,
		apiKey,
		license: parsed.values.license,
		save: parsed.values.save,
	};
}

function describeReport(report: PackageReport, scope: SyncScope, print: (line: string) => void): void {
	print(`Found ${describeCounts(report.counts)} in ${describeScope(scope)}.`);
	const skipped = describeCounts(report.unsupported);
	if (skipped !== '') print(`Not included: ${skipped}.`);
	if (report.alreadyShipped > 0) print(`Left out as SRD content Tome already provides: ${report.alreadyShipped}.`);
	if (report.failed.length > 0) print(`Could not read, left out: ${report.failed.join(', ')}`);
}

/**
 * Posts through the plugin's Tome client, saving the body first when asked, prints Tome's
 * answer, and notes in `tome` whether one came.
 */
function sender(
	input: Input,
	transport: TomeTransport,
	print: (line: string) => void,
	tome: { answered: boolean },
): ImportHttp {
	const http = createTomeHttp(async (request) => {
		try {
			return await transport(request);
		} catch (error) {
			// `fetch` says only "fetch failed"; why (a certificate, a refused connection) is in its `cause`.
			const cause = (error as { cause?: unknown } | null)?.cause;
			throw new Error(cause === undefined ? describeError(error) : `${describeError(error)}: ${describeError(cause)}`);
		}
	});
	return async (path, body, contentType) => {
		if (input.save !== undefined) await writeFile(input.save, new Uint8Array(body));
		const result = await http.postMultipart({ baseUrl: input.baseUrl, path, apiKey: input.apiKey }, body, contentType);
		tome.answered = result.status !== 0;
		if (tome.answered) print(`Tome answered ${result.status}: ${result.text}`);
		return result;
	};
}
