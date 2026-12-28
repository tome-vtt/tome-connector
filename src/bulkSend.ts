/**
 * Sends a queue of items, paced, with retries, and reports what happened.
 *
 * Pure: the thing that actually posts and the thing that waits are both passed
 * in, so the whole policy - ordering, concurrency, backoff, when to give up, what
 * counts as skipped - is testable without a server or a clock. That matters more
 * here than anywhere else in the plugin, because the failure modes only appear at
 * scale: a run of 709 creatures meeting a rate limit is not something anybody is
 * going to reproduce by hand.
 */

import { describeError } from './shared';
import { IdWriteBackError, sentTo } from './tomeHttp';

/**
 * Milliseconds between items, for every bulk run: the vault sync and the
 * adventure import's upload passes.
 *
 * **The budget is shared with the browser, and that is what sets this number.**
 * The server's limiter allows 600 requests a minute *per user*, not per client,
 * and these endpoints are not under the tighter 30/minute upload policy. At the
 * old 120ms a run sat near 500/minute on its own, which left the person's own
 * Tome tab about a hundred - and a library panel loading spends that instantly.
 * Sending 1,478 magic items locked the UI out of its own server until the tab
 * was reloaded.
 *
 * 200ms puts a run around 260/minute once the request itself is counted, which
 * leaves more than half the budget for whoever is watching it happen. The cost
 * is about two extra minutes on a full magic-item import, which is the right
 * trade against a browser that cannot load a page.
 */
export const THROTTLE_MS = 200;

/** Delay before the first retry; doubles each time. */
const BASE_DELAY_MS = 1_000;

/** Ceiling on the backoff, so a long run cannot stall for minutes. */
const MAX_DELAY_MS = 30_000;

/** Why an item did not go. */
export type FailureReason = 'refused' | 'unresolvable' | 'exhausted';

export interface BulkItem<T> {
	/** Shown in the report. */
	label: string;
	/** Where it came from, so a failure can be found again. */
	path: string;
	value: T;
}

export interface BulkOutcome<T> {
	item: BulkItem<T>;
	ok: boolean;
	id: string | null;
	/** Why it failed; on a sent item, why its id could not be written into the note, else null. */
	message: string | null;
	/** True when the send replaced an existing item of the same name. */
	replaced?: boolean;
	reason?: FailureReason;
	/** How many times it was posted. 0 when it never became a payload. */
	attempts: number;
}

export interface BulkReport<T> {
	sent: BulkOutcome<T>[];
	failed: BulkOutcome<T>[];
	/** True when the caller asked to stop partway. */
	cancelled: boolean;
}

export interface AttemptResult {
	ok: boolean;
	id: string | null;
	message: string | null;
	retryable: boolean;
	replaced?: boolean;
	/** Seconds the server asked us to wait, from Retry-After. */
	retryAfterSeconds?: number;
}

export interface BulkSendOptions<T> {
	items: BulkItem<T>[];
	/**
	 * Turns one item into a sent result. Throwing means the item could not be
	 * turned into a payload at all - a missing image, a bestiary reference with no
	 * bestiary - which is a permanent failure for that item and not a retry. The
	 * exception is {@link IdWriteBackError}: that item was sent, and counts as sent.
	 */
	send: (item: BulkItem<T>) => Promise<AttemptResult>;
	/** Injected so tests do not wait. */
	sleep: (ms: number) => Promise<void>;
	/** Called after each item settles, for a progress bar. */
	onProgress?: (done: number, total: number, latest: BulkOutcome<T>) => void;
	/** Polled between items; true stops the run and reports what is done so far. */
	isCancelled?: () => boolean;
	/** Attempts per item, including the first. */
	maxAttempts?: number;
	/** Pause between items, to stay under the server's limiter. */
	throttleMs?: number;
}

const DEFAULTS = {
	maxAttempts: 4,
	throttleMs: 0,
};

/**
 * How long to wait before attempt `attempt` (1-based, so attempt 2 is the first
 * retry).
 *
 * The server's `Retry-After` wins when it sends one: it knows when its window
 * rolls over and we are guessing. Otherwise exponential from `BASE_DELAY_MS`,
 * capped - a 709-item run that backed off to four minutes would look hung.
 */
export function backoffDelay(attempt: number, retryAfterSeconds?: number): number {
	if (retryAfterSeconds !== undefined && retryAfterSeconds >= 0) {
		return Math.min(retryAfterSeconds * 1_000, MAX_DELAY_MS);
	}
	const exponential = BASE_DELAY_MS * 2 ** Math.max(0, attempt - 2);
	return Math.min(exponential, MAX_DELAY_MS);
}

/**
 * Runs the queue in order, one item at a time.
 *
 * Sequential deliberately. Parallelism would buy little against a server that is
 * rate limiting by user anyway, and it would make the progress count jump about
 * and the failure order stop matching the list the user just confirmed. The
 * throttle is the knob that matters.
 */
export async function runBulkSend<T>(options: BulkSendOptions<T>): Promise<BulkReport<T>> {
	const settings = { ...DEFAULTS, ...options };
	const sent: BulkOutcome<T>[] = [];
	const failed: BulkOutcome<T>[] = [];
	let done = 0;

	for (const item of settings.items) {
		if (settings.isCancelled?.()) {
			return { sent, failed, cancelled: true };
		}

		const outcome = await sendOne(item, settings);
		(outcome.ok ? sent : failed).push(outcome);
		done += 1;
		settings.onProgress?.(done, settings.items.length, outcome);

		if (settings.throttleMs > 0 && done < settings.items.length) {
			await settings.sleep(settings.throttleMs);
		}
	}

	return { sent, failed, cancelled: false };
}

async function sendOne<T>(
	item: BulkItem<T>,
	settings: Required<Omit<BulkSendOptions<T>, 'onProgress' | 'isCancelled'>> &
		Pick<BulkSendOptions<T>, 'onProgress' | 'isCancelled'>,
): Promise<BulkOutcome<T>> {
	let attempts = 0;
	let last: AttemptResult | null = null;

	while (attempts < settings.maxAttempts) {
		attempts += 1;

		let result: AttemptResult;
		let idProblem: string | null = null;
		try {
			result = await settings.send(item);
		} catch (error) {
			// A throw is one of two things. Either the send landed and only its id could
			// not be written into the note: the item is in Tome, so it counts as sent and
			// carries the problem. Or the item never became a payload, and retrying cannot
			// help: the image is still missing, the bestiary is still absent.
			if (!(error instanceof IdWriteBackError)) {
				return failedOutcome(item, 'unresolvable', describeError(error), attempts - 1);
			}
			result = error.result;
			idProblem = error.message;
		}

		if (result.ok) {
			return { item, ok: true, id: result.id, message: idProblem, attempts, ...(result.replaced ? { replaced: true } : {}) };
		}

		last = result;
		if (!result.retryable) {
			return failedOutcome(item, 'refused', result.message, attempts);
		}

		if (attempts < settings.maxAttempts) {
			await settings.sleep(backoffDelay(attempts + 1, result.retryAfterSeconds));
		}
	}

	return failedOutcome(item, 'exhausted', last?.message ?? null, attempts);
}

function failedOutcome<T>(
	item: BulkItem<T>,
	reason: FailureReason,
	message: string | null,
	attempts: number,
): BulkOutcome<T> {
	return { item, ok: false, id: null, message, reason, attempts };
}

/** The items that reached Tome but whose id could not be written into their note. */
export function sentWithoutId<T>(report: BulkReport<T>): BulkOutcome<T>[] {
	return report.sent.filter((outcome) => outcome.message);
}

/** One line summarising a finished run to `where`: the results dialog's title. */
export function describeReport<T>(report: BulkReport<T>, where: string): string {
	const parts = [sentTo(`${report.sent.length}`, where)];
	const replaced = report.sent.filter((outcome) => outcome.replaced).length;
	if (replaced > 0) parts.push(`${replaced} replaced an existing item of the same name`);
	const withoutId = sentWithoutId(report).length;
	if (withoutId > 0) parts.push(`${withoutId} without its id written to the note`);
	if (report.failed.length > 0) parts.push(`${report.failed.length} failed`);
	if (report.cancelled) parts.push('stopped early');
	return parts.join(', ');
}
