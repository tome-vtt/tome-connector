// Stamps the release tag's version into manifest.json, package.json and versions.json in the
// current directory, so the built main.js and the uploaded manifest.json carry it. Run by
// .github/workflows/release.yml on the runner, where nothing is committed back, and by
// .github/workflows/release-version.yml, which commits it to the release branch.
// Reads RELEASE_TAG (X.Y.Z or X.Y.Z-suffix, no v) and writes version and prerelease to
// GITHUB_OUTPUT when set. Tested by tests/stampVersion.test.ts.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const tag = process.env.RELEASE_TAG ?? '';
const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-[0-9A-Za-z][0-9A-Za-z.-]*)?$/.exec(tag);
if (!match) {
	console.error(`'${tag}' is not a release tag: push a tag such as 1.2.3, or 1.2.3-beta.1 for a pre-release`);
	process.exit(1);
}

const read = (name) => JSON.parse(readFileSync(name, 'utf8'));
const write = (name, value) => writeFileSync(name, `${JSON.stringify(value, null, '\t')}\n`);

const manifest = read('manifest.json');
manifest.version = tag;
write('manifest.json', manifest);

const pkg = read('package.json');
pkg.version = tag;
write('package.json', pkg);

// Obsidian reads versions.json to offer an older app the newest release it can run.
const versions = read('versions.json');
versions[tag] = manifest.minAppVersion;
write('versions.json', versions);

if (process.env.GITHUB_OUTPUT) {
	appendFileSync(process.env.GITHUB_OUTPUT, `version=${tag}\nprerelease=${Boolean(match[1])}\n`);
}
