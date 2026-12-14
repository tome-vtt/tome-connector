import { sentTo } from '../tomeHttp';
import { noun } from './adventureReviewRows';

export interface AdventureImportCounts {
	title: string;
	campaignName: string;
	chapters: number;
	scenes: number;
	blocks: number;
	/** Creatures, items, maps and props that failed to send. */
	failures: number;
	/** Sends that replaced an existing library item of the same name. */
	replaced: number;
}

/** `Tome connector: "Keep" sent to "Campaign" - 1 chapter, 3 scenes, 12 blocks. 2 replaced an existing item of the same name.` */
export function describeAdventureImport(counts: AdventureImportCounts): string {
	const parts = [
		noun(counts.chapters, 'chapter', 'chapters'),
		noun(counts.scenes, 'scene', 'scenes'),
		noun(counts.blocks, 'block', 'blocks'),
	].filter((part): part is string => part !== null);
	const tally = parts.length > 0 ? ` - ${parts.join(', ')}` : '';
	const replacedNote = counts.replaced > 0 ? ` ${counts.replaced} replaced an existing item of the same name.` : '';
	const failureNote =
		counts.failures > 0 ? ` ${counts.failures} item${counts.failures === 1 ? '' : 's'} failed - see the console.` : '';
	return `Tome connector: ${sentTo(`"${counts.title}"`, counts.campaignName)}${tally}.${replacedNote}${failureNote}`;
}
