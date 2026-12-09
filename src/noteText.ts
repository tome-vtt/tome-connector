/**
 * Reading a note's own text: its frontmatter as a map and the tags written in its body.
 * `obsidian`-free, so the vault (`vaultNotes.ts`) and the disk (`cli/diskNotes.ts`) read
 * notes the same way; each supplies its own YAML parser.
 */

/** Parsed frontmatter, or null when it is not a YAML map: what Obsidian's cache gives such a note. */
export function frontmatterMap(yaml: string, parseYaml: (yaml: string) => unknown): Record<string, unknown> | null {
	try {
		const parsed: unknown = parseYaml(yaml);
		return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/**
 * The `#tags` written in a note's body, each with its `#`, as Obsidian would index them.
 *
 * ponytail: a regex over the body with code and `%%comments%%` removed, not Obsidian's
 * own parser; it can differ on rare markup (a fence inside a callout or list, indented
 * code, an HTML comment). Obsidian offers no tag parser for raw text; adopt one if it does.
 */
export function inlineTags(body: string): string[] {
	const prose = body
		.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
		.replace(/`[^`\n]*`/g, '')
		.replace(/%%[\s\S]*?%%/g, '');
	return [...prose.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)]
		.map((match) => match[1] ?? '')
		.filter((tag) => /[^\d]/.test(tag))
		.map((tag) => `#${tag}`);
}
