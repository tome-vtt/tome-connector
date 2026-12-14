/** Types for `dependency-scan.mjs`, so `tests/dependencyScan.test.ts` can import it (see `ratchet.d.mts`). */

export interface ScanInput {
	/** npm audit's exit status; null when it was killed. */
	status: number | null;
	/** npm audit's `--json` output. */
	stdout: string;
	/** package-lock.json, parsed. */
	lock: { packages?: Record<string, { version?: string; [field: string]: unknown }> };
}

/** Lines for stdout and stderr, and the exit code. */
export function scanResult(input: ScanInput): { code: number; out: string[]; err: string[] };
