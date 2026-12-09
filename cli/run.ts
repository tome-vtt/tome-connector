import type { TomeTransport } from '../src/tomeHttp';
import { importFolder } from './importContentSource';

/** The plugin's `requestUrl` adapter, over Node's `fetch`. */
const fetchTransport: TomeTransport = async (request) => {
	const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body });
	return { status: response.status, text: await response.text(), headers: Object.fromEntries(response.headers) };
};

// Bundled as CommonJS for `yaml`'s sake, which allows no top-level await.
void importFolder(process.argv.slice(2), process.env, fetchTransport, (line) => {
	process.stdout.write(`${line}\n`);
}).then((code) => {
	process.exitCode = code;
});
