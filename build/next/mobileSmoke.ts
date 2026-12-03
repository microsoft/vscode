/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Release smoke test for the packaged phone Agents bundle (`out-mobile/`).
//
// Serves the package with a minimal host page, connects it to the scripted mock
// Agent Host and, in headless Chromium with a phone viewport, creates an Agent
// Host session, sends the scripted `hello` prompt, reloads and reopens that
// session from the sessions list. Fails on uncaught page errors and on
// dependency-injection errors, which are how missing service registrations in
// the phone entry surface at runtime.
//
// Requires `pnpm run bundle-mobile` (the package under test) and
// `pnpm run transpile-client` (the mock Agent Host server in `out/`).
// Usage: node build/next/mobileSmoke.ts [--headed] [--verbose]

import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { chromium, devices, type Browser, type Page } from 'playwright';
import { mobileDirectory, mobileManifestName, type MobileManifest } from './mobile.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const packageRoot = path.join(root, mobileDirectory);
const agentHostMain = path.join(root, 'out', 'vs', 'platform', 'agentHost', 'node', 'agentHostServerMain.js');
const workDirectory = path.join(root, '.build', 'mobile-smoke');
const workspaceName = 'smoke-workspace';
const hostName = 'Smoke Host';

const headed = process.argv.includes('--headed');
const verbose = process.argv.includes('--verbose');

const agentHostReadyTimeout = 30_000;
const bootTimeout = 60_000;
const stepTimeout = 30_000;
const overallTimeout = 180_000;

/**
 * Console errors that fail the run. Missing or cyclic service registrations
 * often surface only as logged errors because the workbench reports them from
 * promise rejections and contribution instantiation instead of throwing.
 */
const fatalConsolePattern = /UNKNOWN service|\[createInstance\]|cyclic dependency between services|RECURSIVELY instantiating service|Unable to create workbench contribution/;

/**
 * Non-fatal console errors left out of the failure summary so that it shows the
 * relevant ones. They never decide the result.
 */
const benignConsolePatterns = [
	// The folder picker cancels its previous search on each keystroke and navigation.
	/^ERR Canceled: Canceled/,
	// Reloading shuts the workbench down; the web lifecycle cannot wait for shutdown joiners.
	/^ERR \[lifecycle\] Long running operations during shutdown are unsupported in the web/,
];

const contentTypes: Record<string, string> = {
	'.css': 'text/css',
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.json': 'application/json',
	'.mjs': 'text/javascript',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.ttf': 'font/ttf',
	'.wasm': 'application/wasm',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
};

function log(message: string): void {
	console.log(`[mobile-smoke] ${message}`);
}

/** Collects errors from the page and turns the first fatal one into a rejection that interrupts the running step. */
class ErrorMonitor {
	readonly fatal: string[] = [];
	readonly consoleErrors: string[] = [];
	readonly interrupted: Promise<never>;
	private reject!: (error: Error) => void;

	constructor() {
		this.interrupted = new Promise<never>((_, reject) => this.reject = reject);
		this.interrupted.catch(() => { /* observed by the running step */ });
	}

	addFatal(message: string): void {
		this.fatal.push(message);
		this.reject(new Error(`Fatal browser error: ${message}`));
	}

	interrupt(error: Error): void {
		this.reject(error);
	}

	watch(page: Page): void {
		page.on('pageerror', error => this.addFatal(`Uncaught page error: ${error.stack ?? error.message}`));
		page.on('console', message => {
			// The workbench logger styles its level prefix: `%c  ERR color: #f33 <message>`.
			const text = message.text().replace(/^%c\s*(?<level>[A-Z]+)\s+color: #[0-9a-f]+\s+/i, '$<level> ');
			if (verbose) {
				console.log(`[console.${message.type()}] ${text}`);
			}
			if (message.type() !== 'error') {
				return;
			}
			if (fatalConsolePattern.test(text)) {
				this.addFatal(`Console error: ${text}`);
			} else if (!benignConsolePatterns.some(pattern => pattern.test(text))) {
				this.consoleErrors.push(text);
			}
		});
		page.on('crash', () => this.addFatal('The page crashed.'));
	}
}

interface AgentHost {
	readonly port: number;
	readonly output: string[];
	stop(): Promise<void>;
}

/** Starts the scripted mock Agent Host on a free loopback port. */
async function startAgentHost(home: string, userDataDirectory: string): Promise<AgentHost> {
	const child = cp.spawn(process.execPath, [
		agentHostMain,
		'--enable-mock-agent',
		'--quiet',
		'--without-connection-token',
		'--host', '127.0.0.1',
		'--port', '0',
		'--user-data-dir', userDataDirectory,
	], {
		cwd: root,
		// The phone's folder picker browses the host's home directory.
		env: { ...process.env, HOME: home, USERPROFILE: home, GIT_CEILING_DIRECTORIES: home },
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	const output: string[] = [];
	const record = (chunk: Buffer) => {
		output.push(...String(chunk).split(/\r?\n/).filter(line => line));
		output.splice(0, Math.max(0, output.length - 100));
	};
	child.stderr.on('data', record);
	const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
	const stop = async () => {
		if (child.exitCode !== null || child.signalCode !== null) {
			return;
		}
		// The server shuts down when its stdin closes.
		child.stdin.end();
		if (await settlesWithin(exited, 5_000)) {
			return;
		}
		child.kill('SIGTERM');
		if (!await settlesWithin(exited, 2_000)) {
			child.kill('SIGKILL');
		}
	};
	try {
		const port = await new Promise<number>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`The mock Agent Host did not report READY within ${agentHostReadyTimeout}ms.`)), agentHostReadyTimeout);
			let stdout = '';
			child.stdout.on('data', chunk => {
				record(chunk);
				stdout += String(chunk);
				const port = /^READY:(?<port>\d+)$/m.exec(stdout)?.groups?.port;
				if (port) {
					clearTimeout(timer);
					resolve(Number(port));
				}
			});
			child.once('error', error => {
				clearTimeout(timer);
				reject(error);
			});
			child.once('exit', code => {
				clearTimeout(timer);
				reject(new Error(`The mock Agent Host exited with code ${code} before it was ready.`));
			});
		});
		return { port, output, stop };
	} catch (error) {
		await stop();
		throw new Error(`${error.message}\n${output.join('\n')}`);
	}
}

async function settlesWithin(promise: Promise<void>, timeout: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<boolean>(resolve => timer = setTimeout(() => resolve(false), timeout));
	try {
		return await Promise.race([promise.then(() => true), expired]);
	} finally {
		clearTimeout(timer);
	}
}

/** The production host page lives elsewhere; this reproduces the parts the bundle needs to boot. */
function createHostPage(manifest: MobileManifest, agentHostPort: number): string {
	const options = {
		productConfiguration: { nameShort: 'Agents', nameLong: 'Agents', enableTelemetry: false },
		configurationDefaults: {
			'chat.remoteAgentHostsEnabled': true,
			'chat.remoteAgentHosts': [{ address: `127.0.0.1:${agentHostPort}`, name: hostName }],
		},
	};
	// `<` is escaped so that option values can never close the inline script.
	const serializedOptions = JSON.stringify(options).replace(/</g, '\\u003c');
	return `<!DOCTYPE html>
<html>
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
	<title>Agents mobile smoke test</title>
	<link rel="stylesheet" href="/${manifest.entrypoints.stylesheet}" />
</head>
<body aria-label="">
	<script>globalThis._VSCODE_FILE_ROOT = new URL('/out/', location.href).toString();</script>
	<script type="module" src="/${manifest.entrypoints.nls}"></script>
	<script type="module">
		import { create } from '/${manifest.entrypoints.workbench}';
		const options = ${serializedOptions};
		// Without a workspace provider, the workbench is not marked as the Agents window and registers editor contributions as well.
		options.workspaceProvider = { workspace: undefined, payload: [['isSessionsWindow', 'true']], open: async () => false };
		create(document.body, options);
	</script>
</body>
</html>
`;
}

/** Serves the package and the host page on a free loopback port. */
async function startServer(html: string): Promise<http.Server> {
	const server = http.createServer((request, response) => {
		void (async () => {
			const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
			if (pathname === '/') {
				response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
				response.end(html);
				return;
			}
			const file = path.join(packageRoot, pathname);
			const stat = file.startsWith(packageRoot + path.sep) ? await fs.promises.stat(file).catch(() => undefined) : undefined;
			if (!stat?.isFile()) {
				response.writeHead(404);
				response.end();
				return;
			}
			response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': stat.size });
			fs.createReadStream(file).pipe(response);
		})().catch(error => {
			response.writeHead(500);
			response.end(String(error));
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	return server;
}

async function prepareFixtures(): Promise<{ home: string; userDataDirectory: string }> {
	await fs.promises.rm(workDirectory, { recursive: true, force: true });
	const home = path.join(workDirectory, 'home');
	const userDataDirectory = path.join(workDirectory, 'agent-host-data');
	await fs.promises.mkdir(path.join(home, workspaceName), { recursive: true });
	await fs.promises.writeFile(path.join(home, workspaceName, 'README.md'), '# Mobile smoke test workspace\n');
	await fs.promises.mkdir(userDataDirectory, { recursive: true });
	return { home, userDataDirectory };
}

function readManifest(): MobileManifest {
	const manifestPath = path.join(packageRoot, mobileManifestName);
	if (!fs.existsSync(manifestPath)) {
		throw new Error(`Missing ${path.relative(root, manifestPath)}. Run \`pnpm run bundle-mobile\` first.`);
	}
	if (!fs.existsSync(agentHostMain)) {
		throw new Error(`Missing ${path.relative(root, agentHostMain)}. Run \`pnpm run transpile-client\` first.`);
	}
	return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

async function main(): Promise<void> {
	const started = Date.now();
	const manifest = readManifest();
	const monitor = new ErrorMonitor();
	const overallTimer = setTimeout(() => monitor.interrupt(new Error(`The smoke test exceeded ${overallTimeout}ms.`)), overallTimeout);
	const step = async <T>(name: string, timeout: number, action: () => Promise<T>): Promise<T> => {
		log(name);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<never>((_, reject) => timer = setTimeout(() => reject(new Error(`Timed out after ${timeout}ms: ${name}`)), timeout));
		try {
			return await Promise.race([action(), expired, monitor.interrupted]);
		} finally {
			clearTimeout(timer);
		}
	};

	let agentHost: AgentHost | undefined;
	let server: http.Server | undefined;
	let browser: Browser | undefined;
	let page: Page | undefined;
	let blockedRequests = 0;
	try {
		const { home, userDataDirectory } = await prepareFixtures();
		agentHost = await step('Starting the mock Agent Host', agentHostReadyTimeout + 5_000, () => startAgentHost(home, userDataDirectory));
		server = await startServer(createHostPage(manifest, agentHost.port));
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?skip-sessions-welcome`;

		browser = await step('Launching Chromium', stepTimeout, () => chromium.launch({ headless: !headed }));
		const { defaultBrowserType: _, ...phone } = devices['iPhone 13'];
		const context = await browser.newContext({ ...phone, locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
		// The package must work against a local host without any other network access.
		await context.route('**/*', route => {
			if (new URL(route.request().url()).hostname === '127.0.0.1') {
				return route.continue();
			}
			blockedRequests++;
			return route.abort('blockedbyclient');
		});
		const currentPage = page = await context.newPage();
		monitor.watch(currentPage);

		const openSessions = currentPage.getByRole('button', { name: 'Open sessions', exact: true });
		const chat = currentPage.getByRole('region', { name: /^Session: / }).getByRole('list', { name: 'Chat' });

		await step(`Loading ${url}`, bootTimeout, async () => {
			await currentPage.goto(url);
			await openSessions.waitFor({ timeout: bootTimeout });
		});

		await step(`Selecting ${hostName} in the sessions list`, stepTimeout, async () => {
			await openSessions.tap();
			await currentPage.getByRole('button', { name: /Change where sessions run/ }).tap();
			await currentPage.getByRole('dialog', { name: 'Where sessions run' })
				.getByRole('menuitemradio', { name: new RegExp(`^${hostName}, Connected`) })
				.tap({ timeout: stepTimeout });
			await currentPage.getByRole('button', { name: 'Close sessions', exact: true }).tap();
		});

		await step(`Choosing ${workspaceName} on the host`, stepTimeout, async () => {
			await currentPage.getByRole('button', { name: 'Choose a workspace for the new session', exact: true }).tap();
			const picker = currentPage.getByRole('dialog', { name: 'Choose folder' });
			await picker.getByRole('listitem').filter({ hasText: workspaceName }).first().tap();
			await picker.getByRole('button', { name: `Select '${workspaceName}'`, exact: true }).tap();
			await currentPage.getByRole('button', { name: `Workspace: ${workspaceName}`, exact: true }).waitFor();
		});

		await step('Creating a session with the scripted "hello" prompt', stepTimeout, async () => {
			await currentPage.getByRole('textbox', { name: /^Chat Input/ }).pressSequentially('hello');
			await currentPage.getByRole('button', { name: /^Send/ }).tap();
			await chat.getByText('Hello, world!', { exact: true }).waitFor();
		});

		await step('Reloading and reopening the session from the sessions list', bootTimeout + stepTimeout, async () => {
			await currentPage.reload();
			await openSessions.tap({ timeout: bootTimeout });
			await currentPage.getByRole('treeitem', { name: /, State: / }).first().tap({ timeout: stepTimeout });
			await chat.getByRole('listitem', { name: 'hello', exact: true }).waitFor({ timeout: stepTimeout });
			await chat.getByText('Hello, world!', { exact: true }).waitFor({ timeout: stepTimeout });
		});

		if (monitor.fatal.length) {
			throw new Error(`Fatal browser error: ${monitor.fatal[0]}`);
		}
		log(`PASSED in ${Math.round((Date.now() - started) / 1000)}s (${monitor.consoleErrors.length} non-fatal console errors, ${blockedRequests} blocked non-loopback requests).`);
	} catch (error) {
		process.exitCode = 1;
		// Fatal browser errors are listed in full below.
		console.error(`[mobile-smoke] FAILED: ${monitor.fatal.length ? String(error.message).split('\n')[0] : error.message}`);
		await reportFailure(monitor, page, agentHost);
	} finally {
		clearTimeout(overallTimer);
		await browser?.close().catch(() => undefined);
		await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());
		await agentHost?.stop();
	}
}

async function reportFailure(monitor: ErrorMonitor, page: Page | undefined, agentHost: AgentHost | undefined): Promise<void> {
	const section = (title: string, lines: readonly string[]) => {
		if (lines.length) {
			console.error(`\n[mobile-smoke] ${title}:\n${lines.join('\n')}`);
		}
	};
	section('Fatal browser errors', monitor.fatal);
	section('Other console errors', monitor.consoleErrors.slice(-20));
	if (page && !page.isClosed()) {
		const screenshot = path.join(workDirectory, 'failure.png');
		if (await page.screenshot({ path: screenshot, timeout: 10_000 }).then(() => true, () => false)) {
			console.error(`\n[mobile-smoke] Screenshot: ${screenshot}`);
		}
		const snapshot = await page.locator('body').ariaSnapshot({ timeout: 10_000 }).catch(() => undefined);
		if (snapshot) {
			await fs.promises.writeFile(path.join(workDirectory, 'failure-aria.txt'), snapshot);
			section('Accessibility snapshot', snapshot.split('\n').slice(0, 120));
		}
	}
	section('Mock Agent Host output', agentHost?.output.slice(-30) ?? []);
}

await main();
