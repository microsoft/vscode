/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//@ts-check
'use strict';

// mocha disables running through electron by default. Note that this must
// come before any mocha imports.
process.env.MOCHA_COLORS = '1';

const { app, BrowserWindow, WebContentsView, ipcMain, crashReporter, net: electronNet, protocol, session } = require('electron');
// A renderer's execPath points at the helper executable on macOS.
process.env.VSCODE_TEST_ELECTRON_PATH = process.execPath;
const product = require('../../../product.json');
const { tmpdir } = require('os');
const { existsSync, mkdirSync, promises } = require('fs');
const http = require('http');
const path = require('path');
const mocha = require('mocha');
const events = require('events');
const MochaJUnitReporter = require('mocha-junit-reporter');
const url = require('url');
const net = require('net');
const createStatsCollector = require('mocha/lib/stats-collector');
const { applyReporter, importMochaReporter } = require('../reporter');
const { getWorkerCount, getWorkerCountForFiles, removeArgument, runInWorkers, runEachFileAlone, writeWorkerReport } = require('../parallel.ts');
const { findTestFiles } = require('./testFiles.ts');

const minimist = require('minimist');

protocol.registerSchemesAsPrivileged([
	{
		scheme: 'vscode-file',
		privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true }
	},
	{
		scheme: 'vscode-remote-resource',
		privileges: { secure: true, supportFetchAPI: true, corsEnabled: true }
	}
]);

/**
 * @type {{
 * _: string[];
 * grep: string;
 * run: string | string[];
 * runList: string;
 * runGlob: string;
 * excludeRunGlob: string;
 * testSplit: string;
 * testShard: string;
 * dev: boolean;
 * reporter: string;
 * 'reporter-options': string;
 * 'waitServer': string;
 * timeout: string;
 * 'crash-reporter-directory': string;
 * tfs: string;
 * build: boolean;
 * coverage: boolean;
 * coveragePath: string;
 * coverageFormats: string | string[];
 * 'per-test-coverage': boolean;
 * 'rerun-failed-files': string;
 * workers: string;
 * worker: string;
 * workerDir: string;
 * isolate: boolean;
 * help: boolean;
 * }}
 */
const args = minimist(process.argv.slice(2), {
	string: ['grep', 'run', 'runList', 'runGlob', 'excludeRunGlob', 'reporter', 'reporter-options', 'waitServer', 'timeout', 'crash-reporter-directory', 'tfs', 'coveragePath', 'coverageFormats', 'testSplit', 'testShard', 'rerun-failed-files', 'workers', 'worker', 'workerDir'],
	boolean: ['build', 'coverage', 'help', 'dev', 'per-test-coverage', 'isolate'],
	alias: {
		'grep': ['g', 'f'],
		'runGlob': ['glob', 'runGrep'],
		'dev': ['dev-tools', 'devTools'],
		'help': 'h'
	},
	default: {
		'reporter': 'spec',
		'reporter-options': ''
	}
});

const isCI = !!process.env.BUILD_ARTIFACTSTAGINGDIRECTORY || !!process.env.GITHUB_WORKSPACE;

/**
 * With more failed tests and suites than this, a rerun repeats whole test files
 * instead of selecting the failures by title.
 */
const MAX_RERUN_TARGETS = 50;

if (args.help) {
	console.log(`Usage: node ${process.argv[1]} [options] [file...]

Bare .ts/.js file paths passed as positional arguments are treated as
--run arguments.

Options:
--grep, -g, -f <pattern>      only run tests matching <pattern>
--run <file>                  only run tests from <file>
--runList <file>              only run tests whose files are listed in <file>, one per line
--runGlob, --glob, --runGrep <file_pattern> only run tests matching <file_pattern>
--excludeRunGlob <file_pattern> exclude tests matching <file_pattern> from --runGlob
--testSplit <i>/<n>           split tests into <n> parts and run the <i>th part
--testShard <i>/<n>           run every <n>th test of the loaded files, starting with the <i>th, for example to run the tests of one file in several processes
--build                       run with build output (out-build)
--coverage                    generate coverage report
--per-test-coverage           generate a per-test V8 coverage report, only valid with the full-json-stream reporter
--dev, --dev-tools, --devTools <window> open dev tools, keep window open, reuse app data
--reporter <reporter>         the mocha reporter (default: "spec")
--reporter-options <options>  the mocha reporter options (default: "")
--waitServer <port>           port to connect to and wait before running tests
--timeout <ms>                timeout for tests
--crash-reporter-directory <path> crash reporter directory
--rerun-failed-files <count>  rerun failed tests (suites for failed hooks) in a fresh window up to <count> more times; use whole files for many failures
--workers <count>             run all test files, or those of --runList, in <count> parallel processes, at most one per CPU and per 2 GB of memory; with --runList, one per 75 test files that run, but at least 2 and at most one per file; ignored with --run, --runGlob, --grep, --testSplit, --testShard, --dev, --waitServer or coverage; reruns use one window
--isolate                     run every test file of the run alone in a fresh window, as many at once as --workers, to find test files that only pass when other test files are loaded too; not with --dev, --waitServer, --testSplit, --testShard or coverage, and without --tfs results
--tfs <url>                   TFS server URL
--help, -h                    show the help`);
	process.exit(0);
}

// Treat bare .ts/.js positional arguments as --run values
const bareFiles = (args._ || []).filter(a => typeof a === 'string' && (a.endsWith('.ts') || a.endsWith('.js')));
if (bareFiles.length > 0) {
	const existing = !args.run ? [] : Array.isArray(args.run) ? args.run : [args.run];
	args.run = [...existing, ...bareFiles];
	args._ = (args._ || []).filter(a => !bareFiles.includes(a));
}

// The renderer reads the --runList file (see findTestFiles in testFiles.ts)
if (args.runList) {
	args.runList = path.resolve(args.runList);
}

// A run of all test files, or of those of --runList, is spread across worker processes, reruns of failed tests run in one window
let workerCount = 1;
try {
	workerCount = getWorkerCount(args.workers);
} catch (error) {
	console.error(/** @type {Error} */ (error).message);
	app.exit(1);
}
const workersApply = workerCount > 1 && !args.isolate && !args.run && !args.runGlob && !args.grep && !args.testSplit && !args.testShard && !args.dev && !args.waitServer && !args.coverage && !args['per-test-coverage'];
if (workerCount > 1 && !workersApply && !args.isolate) {
	console.log('Running in a single window, because --workers only applies when all test files or those of --runList run, without --run, --runGlob, --grep, --testSplit, --testShard, --dev, --waitServer or coverage');
}
if (args.isolate && (args.dev || args.waitServer || args.testSplit || args.testShard || args.coverage || args['per-test-coverage'] || args.worker)) {
	console.error('--isolate cannot be combined with --dev, --waitServer, --testSplit, --testShard or coverage');
	app.exit(1);
}
// The number of workers for --runList depends on the listed files that run, so find them while the app starts
const listedTestFiles = workersApply && args.runList ? findTestFiles(args, path.join(__dirname, `../../../${args.build ? 'out-build' : 'out'}`)) : undefined;
// Awaited when the app is ready, and an error is reported there
listedTestFiles?.catch(() => { });

let crashReporterDirectory = args['crash-reporter-directory'];
if (crashReporterDirectory) {
	crashReporterDirectory = path.normalize(crashReporterDirectory);

	if (!path.isAbsolute(crashReporterDirectory)) {
		console.error(`The path '${crashReporterDirectory}' specified for --crash-reporter-directory must be absolute.`);
		app.exit(1);
	}

	if (!existsSync(crashReporterDirectory)) {
		try {
			mkdirSync(crashReporterDirectory);
		} catch (error) {
			console.error(`The path '${crashReporterDirectory}' specified for --crash-reporter-directory does not seem to exist or cannot be created.`);
			app.exit(1);
		}
	}

	// Crashes are stored in the crashDumps directory by default, so we
	// need to change that directory to the provided one
	console.log(`Found --crash-reporter-directory argument. Setting crashDumps directory to be '${crashReporterDirectory}'`);
	app.setPath('crashDumps', crashReporterDirectory);

	crashReporter.start({
		companyName: 'Microsoft',
		productName: process.env.VSCODE_DEV ? `${product.nameShort} Dev` : product.nameShort,
		uploadToServer: false,
		compress: true
	});
}

if (!args.dev) {
	app.setPath('userData', path.join(tmpdir(), `vscode-tests-${Date.now()}-${process.pid}`));
	// Parallel test workers show overlapping windows on headless CI displays; prevent Chromium from
	// throttling requestAnimationFrame and timers when a worker window is occluded.
	app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
	app.commandLine.appendSwitch('disable-renderer-backgrounding');
	if (process.platform === 'win32') {
		const existingDisabledFeatures = app.commandLine.getSwitchValue('disable-features');
		app.commandLine.appendSwitch('disable-features', existingDisabledFeatures ? `CalculateNativeWinOcclusion,${existingDisabledFeatures}` : 'CalculateNativeWinOcclusion');
	}
}

function deserializeSuite(suite) {
	return {
		root: suite.root,
		suites: suite.suites,
		tests: suite.tests,
		title: suite.title,
		titlePath: () => suite.titlePath,
		fullTitle: () => suite.fullTitle,
		timeout: () => suite.timeout,
		retries: () => suite.retries,
		slow: () => suite.slow,
		bail: () => suite.bail
	};
}

function deserializeRunnable(runnable) {
	return {
		title: runnable.title,
		titlePath: () => runnable.titlePath,
		fullTitle: () => runnable.fullTitle,
		async: runnable.async,
		slow: () => runnable.slow,
		speed: runnable.speed,
		duration: runnable.duration,
		currentRetry: () => runnable.currentRetry,
		file: runnable.file
	};
}

function deserializeError(err) {
	const inspect = err.inspect;
	err.inspect = () => inspect;
	// Unfortunately, mocha rewrites and formats err.actual/err.expected.
	// This formatting is hard to reverse, so err.*JSON includes the unformatted value.
	if (err.actual) {
		err.actual = JSON.parse(err.actual).value;
		err.actualJSON = err.actual;
	}
	if (err.expected) {
		err.expected = JSON.parse(err.expected).value;
		err.expectedJSON = err.expected;
	}
	return err;
}

/**
 * A failed test or hook of a test file.
 * @typedef {{ title: string; file: string; type: string; parentTitle?: string }} IFailure
 */

/**
 * A test that passed.
 * @typedef {{ title: string; file: string }} IPassed
 */

/**
 * What an attempt ran, in one window or in parallel worker processes.
 * @typedef {{ didFail: boolean; failures: IFailure[]; passed: IPassed[]; unattributedFailures: string[] }} IAttemptResult
 */

/**
 * Runs the test files once in `count` worker processes. Each worker is a separate
 * instance of this script that runs the test files it claims in its own window, and does not
 * rerun its failures: this process reruns them in one window.
 * @param {number} count
 * @returns {Promise<IAttemptResult>}
 */
async function runFirstAttemptInWorkers(count) {
	const { failures, unattributedFailures } = await runInWorkers({
		name: 'Electron unit tests',
		count,
		command: process.execPath,
		args: [__filename, ...removeArgument(removeArgument(process.argv.slice(2), 'workers'), 'rerun-failed-files')],
	});
	// Only reruns check which tests passed
	return { didFail: failures.length > 0 || unattributedFailures.length > 0, failures, passed: [], unattributedFailures };
}

/**
 * Runs every test file of the run alone in a fresh window (`--isolate`), each in its own instance of
 * this script with `--run <file>`, which reruns its own failures with `--rerun-failed-files`. In a run
 * of several test files, every window loads all of them before running any, so a test file can pass
 * only because another one registers what it reads, such as a contribution that the other one imports.
 * @returns {Promise<number>} the exit code of the run
 */
async function runEachTestFileAlone() {
	/** @type {string[]} */
	let files;
	if (args.run) {
		files = Array.isArray(args.run) ? args.run : [args.run];
	} else {
		try {
			const found = await findTestFiles(args, path.join(__dirname, `../../../${args.build ? 'out-build' : 'out'}`));
			files = found.files.map(file => `src/${file.replace(/\.js$/, '.ts')}`);
		} catch (error) {
			console.error(error);
			return 1;
		}
	}

	// Every child selects its test file with --run, and writes no results file that another child would overwrite
	let childArgs = process.argv.slice(2).filter(arg => arg !== '--isolate' && !arg.startsWith('--isolate=') && !bareFiles.includes(arg));
	for (const name of ['run', 'runList', 'runGlob', 'glob', 'runGrep', 'excludeRunGlob', 'workers', 'tfs']) {
		childArgs = removeArgument(childArgs, name);
	}

	const failed = await runEachFileAlone({ name: 'Electron unit tests', files, count: workerCount, command: process.execPath, args: [__filename, ...childArgs] });
	if (failed.length === 0) {
		return 0;
	}

	console.error(`\n${failed.length} test file(s) failed when they ran alone in a fresh window. If they pass with other test files, they depend on what those load: make each test file import or register what it uses. Reproduce with ./scripts/test.sh --run <file>:`);
	for (const file of failed) {
		console.error(`  ${file}`);
		if (process.env.GITHUB_ACTIONS) {
			console.log(`::error file=${file},title=Test file fails alone::${file} fails when it runs alone in a fresh window. If it passes with other test files, it depends on what they load: import or register what it uses.`);
		}
	}
	return 1;
}

/**
 * Relays the mocha events of the test run in one window to the reporters in the
 * main process, and records which tests passed and failed.
 */
class IPCRunner extends events.EventEmitter {

	constructor(win) {
		super();

		this.didFail = false;
		this.didEnd = false;

		/** @type {IFailure[]} failed tests and hooks that belong to a test file */
		this.failures = [];
		/** @type {IPassed[]} */
		this.passed = [];
		/** @type {string[]} failures that do not belong to a test file, such as root-level hooks */
		this.unattributedFailures = [];

		ipcMain.on('start', () => this.emit('start'));
		ipcMain.on('end', () => {
			this.didEnd = true;
			this.emit('end');
		});
		ipcMain.on('suite', (e, suite) => this.emit('suite', deserializeSuite(suite)));
		ipcMain.on('suite end', (e, suite) => this.emit('suite end', deserializeSuite(suite)));
		ipcMain.on('test', (e, test) => this.emit('test', deserializeRunnable(test)));
		ipcMain.on('test end', (e, test) => this.emit('test end', deserializeRunnable(test)));
		ipcMain.on('hook', (e, hook) => this.emit('hook', deserializeRunnable(hook)));
		ipcMain.on('hook end', (e, hook) => this.emit('hook end', deserializeRunnable(hook)));
		ipcMain.on('pass', (e, test) => {
			this.passed.push({ title: test.fullTitle, file: test.file });
			this.emit('pass', deserializeRunnable(test));
		});
		ipcMain.on('fail', (e, test, err) => {
			this.didFail = true;
			if (test.file) {
				this.failures.push({ title: test.fullTitle, file: test.file, type: test.type, parentTitle: test.parentTitle });
			} else {
				this.unattributedFailures.push(test.fullTitle);
			}
			this.emit('fail', deserializeRunnable(test), deserializeError(err));
		});
		ipcMain.on('pending', (e, test) => this.emit('pending', deserializeRunnable(test)));
		ipcMain.on('all done', () => this.emit('all done'));

		ipcMain.handle('startCoverage', async () => {
			win.webContents.debugger.attach();
			await win.webContents.debugger.sendCommand('Debugger.enable');
			await win.webContents.debugger.sendCommand('Profiler.enable');
			await win.webContents.debugger.sendCommand('Profiler.startPreciseCoverage', {
				detailed: true,
				allowTriggeredUpdates: false,
			});
		});

		const coverageScriptsReported = new Set();
		ipcMain.handle('snapshotCoverage', async (_, test) => {
			const coverage = await win.webContents.debugger.sendCommand('Profiler.takePreciseCoverage');
			await Promise.all(coverage.result.map(async (r) => {
				if (!coverageScriptsReported.has(r.scriptId)) {
					coverageScriptsReported.add(r.scriptId);
					const src = await win.webContents.debugger.sendCommand('Debugger.getScriptSource', { scriptId: r.scriptId });
					r.source = src.scriptSource;
				}
			}));

			if (!test) {
				this.emit('coverage init', coverage);
			} else {
				this.emit('coverage increment', test, coverage);
			}
		});
	}

	dispose() {
		for (const channel of ['start', 'end', 'suite', 'suite end', 'test', 'test end', 'hook', 'hook end', 'pass', 'fail', 'pending', 'all done']) {
			ipcMain.removeAllListeners(channel);
		}
		ipcMain.removeHandler('startCoverage');
		ipcMain.removeHandler('snapshotCoverage');
	}
}

app.on('ready', async () => {
	if (args.isolate) {
		app.exit(await runEachTestFileAlone());
		return;
	}
	session.defaultSession.setSpellCheckerLanguages([]);
	session.defaultSession.setSpellCheckerEnabled(false);
	const outDir = args.build ? 'out-build' : 'out';
	const [{ registerRemoteResourceProtocol }, { getRemoteResourceResponseHeaders }, { REGISTER_REMOTE_RESOURCE_CHANNEL }] = await Promise.all([
		import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/protocol/electron-main/remoteResourceProtocol.js`)).href),
		import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/server/node/remoteResourceResponse.js`)).href),
		import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/remote/common/electronRemoteResources.js`)).href),
	]);
	/** @type {import('http').IncomingHttpHeaders | undefined} */
	let remoteResourceRequestHeaders;
	/** @type {string[]} */
	const remoteResourceRequests = [];
	/** @type {import('http').RequestListener} */
	const serveRemoteResource = (request, response) => {
		remoteResourceRequests.push(request.url ?? '');
		remoteResourceRequestHeaders = request.headers;
		const redirect = new URL(request.url ?? '/', 'http://localhost').searchParams.get('redirect');
		if (redirect) {
			response.writeHead(Number(redirect), { Location: `http://127.0.0.1:${otherRemoteResourceServerAddress.port}/redirect-target` });
			response.end();
			return;
		}
		response.writeHead(200, {
			...getRemoteResourceResponseHeaders(request.headers.origin, () => false),
			'Content-Type': 'image/svg+xml',
		});
		response.write('<svg xmlns="http://www.w3.org/2000/svg">');
		setTimeout(() => response.end('</svg>'), 10);
	};
	const remoteResourceServer = http.createServer(serveRemoteResource);
	const otherRemoteResourceServer = http.createServer(serveRemoteResource);
	await Promise.all([remoteResourceServer, otherRemoteResourceServer].map(server => new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	})));
	const remoteResourceServerAddress = remoteResourceServer.address();
	const otherRemoteResourceServerAddress = otherRemoteResourceServer.address();
	if (!remoteResourceServerAddress || typeof remoteResourceServerAddress === 'string' || !otherRemoteResourceServerAddress || typeof otherRemoteResourceServerAddress === 'string') {
		throw new Error('Remote resource test server did not bind to a TCP port');
	}
	const remoteResourceProtocol = registerRemoteResourceProtocol({ warn() { } });
	const remoteResourceUrl = `vscode-remote-resource://127.0.0.1:${remoteResourceServerAddress.port}/vscode-remote-resource`;
	ipcMain.handle('vscode:test-remote-resource-url', (_event, other = false) => other
		? `vscode-remote-resource://127.0.0.1:${otherRemoteResourceServerAddress.port}/vscode-remote-resource`
		: remoteResourceUrl);
	/** @type {Map<string, import('electron').BrowserWindow>} */
	const remoteResourceOwners = new Map();
	ipcMain.handle('vscode:test-register-remote-resource', async (_event, authority, resource, owner = 'default') => {
		let window = remoteResourceOwners.get(owner);
		if (!window) {
			window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
			remoteResourceOwners.set(owner, window);
			const pagePath = url.pathToFileURL(path.join(__dirname, 'fixtures/remote-resource.html')).pathname;
			await window.loadURL(`vscode-file://vscode-app${pagePath}`);
		}
		await window.webContents.executeJavaScript(`require('electron').ipcRenderer.invoke(${JSON.stringify(REGISTER_REMOTE_RESOURCE_CHANNEL)}, ${JSON.stringify(authority)}, ${JSON.stringify(resource)})`);
	});
	ipcMain.handle('vscode:test-remote-resource-owner', async (_event, owner, action) => {
		const window = remoteResourceOwners.get(owner);
		if (!window) {
			throw new Error('Remote resource owner not found');
		}
		if (action === 'reload') {
			await window.loadURL(window.webContents.getURL());
		} else if (action === 'destroy') {
			const destroyed = new Promise(resolve => window.webContents.once('destroyed', resolve));
			window.destroy();
			await destroyed;
			remoteResourceOwners.delete(owner);
		} else {
			throw new Error('Unknown remote resource owner action');
		}
	});
	ipcMain.handle('vscode:test-remote-resource-fetch', async (_event, resource, method = 'GET') => {
		remoteResourceRequests.length = 0;
		let loaded = false;
		try {
			const response = await electronNet.fetch(resource, { method });
			await response.arrayBuffer();
			loaded = response.ok;
		} catch {
			// Network errors are expected for rejected protocol requests.
		}
		return { loaded, requests: [...remoteResourceRequests] };
	});
	ipcMain.handle('vscode:test-platform-request', async (_event, options, cancelOnRedirect = false, cancelOnBody = false) => {
		const [{ nodeRequest }, { CancellationTokenSource }, { streamToBuffer }] = await Promise.all([
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/request/node/requestService.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/base/common/cancellation.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/base/common/buffer.js`)).href),
		]);
		const source = new CancellationTokenSource();
		/** @type {string[]} */
		const redirectModes = [];
		try {
			if (options.headers) {
				Object.freeze(options.headers);
			}
			const context = await nodeRequest({
				...options,
				isChromiumNetwork: true,
				getRawRequest: () => (requestOptions, callback) => {
					redirectModes.push(requestOptions.redirect ?? 'follow');
					const request = electronNet.request(requestOptions, callback);
					if (cancelOnRedirect) {
						request.once('redirect', () => queueMicrotask(() => source.cancel()));
					}
					return request;
				},
			}, source.token);
			if (cancelOnBody) {
				context.stream.on('data', () => source.cancel());
			}
			return { statusCode: context.res.statusCode, body: (await streamToBuffer(context.stream)).toString(), redirectModes };
		} finally {
			source.dispose();
		}
	});
	// A second view lets tests blur the page without stealing desktop focus.
	/** @type {Map<number, import('electron').WebContentsView>} */
	const focusTestViews = new Map();
	// Moves the page's pointer off the window, so `:hover` from a real pointer does not carry over between suites.
	ipcMain.handle('vscode:test-pointer-leave', event => {
		event.sender.sendInputEvent({ type: 'mouseLeave', x: -1, y: -1 });
	});
	ipcMain.handle('vscode:test-set-web-contents-focus', async (event, focused) => {
		const window = BrowserWindow.fromWebContents(event.sender);
		if (!window) {
			throw new Error('Focus test requires a BrowserWindow');
		}
		if (focused) {
			event.sender.focus();
			const view = focusTestViews.get(event.sender.id);
			if (view) {
				window.contentView.removeChildView(view);
				view.webContents.close();
				focusTestViews.delete(event.sender.id);
			}
		} else {
			const view = new WebContentsView();
			focusTestViews.set(event.sender.id, view);
			window.contentView.addChildView(view);
			await view.webContents.loadURL('about:blank');
			view.webContents.focus();
		}
	});
	ipcMain.handle('vscode:test-remote-resource', async () => {
		const remoteResourceTestWindow = new BrowserWindow({ show: false });
		try {
			const pagePath = url.pathToFileURL(path.join(__dirname, 'fixtures/remote-resource.html')).pathname;
			await remoteResourceTestWindow.loadURL(`vscode-file://vscode-app${pagePath}`);

			await remoteResourceTestWindow.webContents.executeJavaScript(`
				new Promise((resolve, reject) => {
					const image = new Image();
					image.crossOrigin = 'anonymous';
					image.onload = resolve;
					image.onerror = () => reject(new Error('Remote resource image failed to load'));
					image.src = ${JSON.stringify(`${remoteResourceUrl}?path=%2Fimage.svg`)};
					document.body.append(image);
				})
			`);
			return {
				loaded: true,
				requestHeaders: {
					origin: remoteResourceRequestHeaders?.origin,
					secFetchMode: remoteResourceRequestHeaders?.['sec-fetch-mode'],
				},
			};
		} finally {
			remoteResourceTestWindow.close();
		}
	});

	ipcMain.handle('vscode:test-file-resource', async (_event, requestUrl, roots, options) => {
		const [{ ProtocolMainService }, { URI }] = await Promise.all([
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/protocol/electron-main/protocolMainService.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/base/common/uri.js`)).href),
		]);
		// Preserve the production root registration and guard; replace only protocol registration.
		class TestProtocolMainService extends ProtocolMainService {
			handleProtocols() { }
		}
		/** @type {string[]} */
		const errors = [];
		const service = new TestProtocolMainService(
			{ ...roots, ...options, workspaceStorageHome: URI.file(roots.workspaceStorageHome), isBuilt: options?.isBuilt ?? true },
			{ defaultProfile: { globalStorageHome: URI.file(roots.globalStorageHome) } },
			{ error: message => errors.push(message) },
		);
		try {
			const response = await new Promise(resolve => {
				service.handleResourceRequest({ url: requestUrl, method: 'GET', headers: {}, referrer: '' }, response => {
					const allowed = 'path' in response;
					resolve({
						status: allowed ? 200 : 0,
						path: allowed ? response.path : undefined,
						headers: allowed ? response.headers : undefined,
						error: allowed ? undefined : response.error,
						errors,
					});
				});
			});
			let stack;
			if (options?.sampleStack) {
				const stackSession = session.fromPartition(`stack-sampling-test-${Date.now()}`);
				stackSession.protocol.registerStringProtocol('vscode-file', (request, callback) => {
					service.handleResourceRequest(request, response => {
						callback('path' in response ? { data: '<!doctype html>', mimeType: 'text/html', headers: response.headers } : response);
					});
				});
				const stackWindow = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, session: stackSession } });
				const readyChannel = `vscode:test-stack-ready-${stackWindow.id}`;
				let signalReady;
				let readyTimeout;
				const ready = new Promise((resolve, reject) => {
					signalReady = resolve;
					readyTimeout = setTimeout(() => reject(new Error('The stack sampling probe did not start')), 5000);
				});
				const onReady = event => {
					if (event.sender === stackWindow.webContents) {
						signalReady();
					}
				};
				ipcMain.on(readyChannel, onReady);
				try {
					await stackWindow.loadURL(requestUrl);
					const execution = stackWindow.webContents.executeJavaScript(`(function stackSamplingProbe() {
						require('electron').ipcRenderer.send(${JSON.stringify(readyChannel)});
						const end = performance.now() + 1000;
						while (performance.now() < end) { }
					})()`);
					[, stack] = await Promise.all([execution, (async () => {
						await ready;
						return stackWindow.webContents.mainFrame.collectJavaScriptCallStack();
					})()]);
				} finally {
					clearTimeout(readyTimeout);
					ipcMain.removeListener(readyChannel, onReady);
					stackWindow.destroy();
					stackSession.protocol.unregisterProtocol('vscode-file');
				}
			}
			return { ...response, ...(options?.sampleStack ? { stack } : {}) };
		} finally {
			service.dispose();
		}
	});

	// Drives a real main-process BrowserView through steps and returns its private-session screencast commands.
	ipcMain.handle('vscode:test-browser-view-frame-capture', async (_event, steps) => {
		const [{ BrowserView }, { Event }, { NullLogService }, { NullTelemetryService }] = await Promise.all([
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/browserView/electron-main/browserView.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/base/common/event.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/log/common/log.js`)).href),
			import(url.pathToFileURL(path.join(__dirname, `../../../${outDir}/vs/platform/telemetry/common/telemetryUtils.js`)).href),
		]);
		const win = new BrowserWindow({ show: false });
		const codeWindow = { win, config: undefined, onDidClose: Event.None, onWillLoad: Event.None };
		const browserSession = {
			electronSession: session.fromPartition('vscode-test-browser-view-frame-capture'),
			network: undefined,
			permissions: { onDidRequestPermission: Event.None, onDidRequestDevice: Event.None, onDidChange: Event.None, serialize: () => ({}) },
			trust: { installCertErrorHandler() { }, getCertificateError() { return undefined; } },
			remote: { proxy: undefined },
			history: { add() { } },
		};
		const view = new BrowserView('frame-capture-test', { windowId: win.id }, { type: 'agent', sessionId: 'test' }, undefined, browserSession, undefined,
			() => { throw new Error('Not supported'); }, () => { }, undefined,
			{ getWindowById: () => codeWindow }, {}, new NullLogService(), NullTelemetryService);
		/** @type {unknown[]} */
		const commands = [];
		/** @type {unknown[][]} */
		const snapshots = [];
		/** @type {Set<Promise<unknown>>} */
		const pending = new Set();
		/** @type {(() => void)[]} */
		const held = [];
		let toHold = 0;
		const interceptor = view.debugger.registerCommandInterceptor((method, params, cdpSession) => {
			if (cdpSession || (method !== 'Page.startScreencast' && method !== 'Page.stopScreencast')) {
				return undefined;
			}
			commands.push(params ? [method, params] : method);
			const release = toHold > 0 ? new Promise(resolve => held.push(() => resolve(undefined))) : Promise.resolve();
			toHold = Math.max(0, toHold - 1);
			const result = release.then(() => view.debugger.sendCommandRaw(method, params));
			pending.add(result);
			result.finally(() => pending.delete(result)).catch(() => { });
			return result;
		});
		const waitUntil = async (/** @type {() => boolean} */ condition) => {
			for (let idleTicks = 0, count = -1; idleTicks < 3;) {
				await new Promise(resolve => setTimeout(resolve, 10));
				idleTicks = condition() && commands.length === count ? idleTicks + 1 : 0;
				count = commands.length;
			}
		};
		try {
			await view.webContents.loadURL('about:blank');
			const connection = await view.debugger.attach();
			await connection.sendCommand('Page.enable');
			for (const step of steps) {
				const [name, arg] = step.split(' ');
				switch (name) {
					case 'activate': case 'deactivate':
						await connection.sendCommand('Page.setInterceptFileChooserDialog', { enabled: name === 'activate' });
						break;
					case 'show':
						view.setVisible(true);
						view.layout({ windowId: win.id, x: 0, y: 0, width: 800, height: 600, zoomFactor: 1, cornerRadius: 0 });
						break;
					case 'hide': view.setVisible(false); break;
					case 'dispose': view.dispose(); break;
					case 'hold': toHold = Number(arg); break;
					case 'release': held.shift()?.(); break;
					case 'waitFor': await waitUntil(() => commands.length >= Number(arg)); break;
					case 'settle': await waitUntil(() => pending.size === 0); break;
					case 'snapshot': snapshots.push([...commands]); break;
					default: throw new Error(`Unknown step: ${step}`);
				}
			}
			return { commands, snapshots };
		} finally {
			held.splice(0).forEach(release => release());
			interceptor.dispose();
			view.dispose();
			win.destroy();
		}
	});

	// needed when loading resources from the renderer, e.g xterm.js or the encoding lib
	session.defaultSession.protocol.handle('vscode-file', request => {
		const fileUrl = new URL(request.url.replace(/^vscode-file:/, 'file:'));
		if (fileUrl.hostname === 'vscode-app') {
			fileUrl.hostname = '';
		}

		return electronNet.fetch(fileUrl, {
			method: request.method,
			headers: request.headers,
			bypassCustomProtocolHandlers: true
		}).catch(() => Response.error());
	});

	ipcMain.on('error', (_, err) => {
		if (!args.dev) {
			console.error(err);
			app.exit(1);
		}
	});

	// We need to provide a basic `ISandboxConfiguration`
	// for our preload script to function properly because
	// some of our types depend on it (e.g. product.ts).
	ipcMain.handle('vscode:test-vscode-window-config', async () => {
		return {
			product: {
				version: '1.x.y',
				nameShort: 'Code - OSS Dev',
				nameLong: 'Code - OSS Dev',
				applicationName: 'code-oss',
				dataFolderName: '.vscode-oss',
				urlProtocol: 'code-oss',
			}
		};
	});

	// No-op since invoke the IPC as part of IIFE in the preload.
	ipcMain.handle('vscode:fetchShellEnv', event => { });

	/**
	 * Validates that a file path is within the project root for security purposes.
	 * @param {string} filePath - The file path to validate
	 * @throws {Error} If the path is outside the project root
	 */
	function validatePathWithinProject(filePath) {
		const projectRoot = path.join(__dirname, '../../..');
		const resolvedPath = path.resolve(filePath);
		const normalizedRoot = path.resolve(projectRoot);

		// On Windows, paths are case-insensitive
		const isWindows = process.platform === 'win32';
		const rel = path.relative(
			isWindows ? normalizedRoot.toLowerCase() : normalizedRoot,
			isWindows ? resolvedPath.toLowerCase() : resolvedPath
		);
		if (rel.startsWith('..') || path.isAbsolute(rel)) {
			const error = new Error(`Access denied: Path '${filePath}' is outside the project root`);
			console.error(error.message);
			throw error;
		}
	}

	// Handle file reading for tests
	ipcMain.handle('vscode:readFile', async (event, filePath) => {
		validatePathWithinProject(filePath);

		try {
			return await promises.readFile(path.resolve(filePath));
		} catch (error) {
			console.error(`Error reading file ${filePath}:`, error);
			throw error;
		}
	});

	// Handle file stat for tests
	ipcMain.handle('vscode:statFile', async (event, filePath) => {
		validatePathWithinProject(filePath);

		try {
			const stats = await promises.stat(path.resolve(filePath));
			return {
				isFile: stats.isFile(),
				isDirectory: stats.isDirectory(),
				isSymbolicLink: stats.isSymbolicLink(),
				ctimeMs: stats.ctimeMs,
				mtimeMs: stats.mtimeMs,
				size: stats.size,
				isReadonly: (stats.mode & 0o200) === 0 // Check if owner write bit is not set
			};
		} catch (error) {
			console.error(`Error stating file ${filePath}:`, error);
			throw error;
		}
	});

	/**
	 * Runs the tests selected by `runArgs` in a new window, and so in a new renderer
	 * process. `done` resolves with the runner once the tests finished and the
	 * reporters are drained.
	 * @param {typeof args} runArgs
	 * @param {number} attempt
	 */
	function runInWindow(runArgs, attempt) {
		const win = new BrowserWindow({
			height: 600,
			width: 800,
			show: false,
			webPreferences: {
				preload: path.join(__dirname, 'preload.js'), // ensure similar environment as VSCode as tests may depend on this
				additionalArguments: [`--vscode-window-config=vscode:test-vscode-window-config`],
				nodeIntegration: true,
				contextIsolation: false,
				backgroundThrottling: false,
				spellcheck: false
			}
		});

		if (isCI) {
			// Hidden windows throttle requestAnimationFrame on Windows even when background throttling is disabled.
			win.showInactive();
		}

		win.webContents.on('did-finish-load', () => {
			if (runArgs.dev) {
				win.show();
				win.webContents.openDevTools();
			}

			const sendRun = () => win.webContents.send('run', runArgs);
			if (runArgs.waitServer) {
				waitForServer(Number(runArgs.waitServer)).then(sendRun);
			} else {
				sendRun();
			}
		});

		const target = url.pathToFileURL(path.join(__dirname, 'renderer.html'));
		target.searchParams.set('argv', JSON.stringify(runArgs));
		win.loadURL(target.href);

		const runner = new IPCRunner(win);
		createStatsCollector(runner);

		// Handle renderer crashes, #117068
		win.webContents.on('render-process-gone', (evt, details) => {
			if (!runner.didEnd) {
				console.error(`Renderer process crashed with: ${JSON.stringify(details)}`);
				app.exit(1);
			}
		});

		const reporters = createReporters(runner, attempt);

		/** @type {Promise<IPCRunner>} */
		const done = new Promise(resolve => runner.once('all done', async () => {
			await Promise.all(reporters.map(r => r.drain?.()));
			resolve(runner);
		}));

		return { win, done };
	}

	function createReporters(runner, attempt) {
		if (!args.tfs) {
			return [applyReporter(runner, args)];
		}

		// every attempt and worker writes its own results file, so that reruns do not overwrite earlier failures
		const attemptSuffix = attempt > 1 ? `-attempt-${attempt}` : '';
		const workerSuffix = args.worker ? `-worker${args.worker}` : '';
		const testResultsRoot = process.env.BUILD_ARTIFACTSTAGINGDIRECTORY || process.env.GITHUB_WORKSPACE;
		// without a results folder, mocha-junit-reporter writes test-results.xml to the working directory
		const mochaFile = testResultsRoot
			? path.join(testResultsRoot, `test-results/${process.platform}-${process.arch}-${args.tfs.toLowerCase().replace(/[^\w]/g, '-')}${workerSuffix}${attemptSuffix}-results.xml`)
			: args.worker ? `test-results${workerSuffix}.xml` : undefined;
		return [
			new mocha.reporters.Spec(runner),
			new MochaJUnitReporter(runner, {
				reporterOptions: {
					testsuitesTitle: `${args.tfs} ${process.platform}${args.worker ? ` (worker ${args.worker})` : ''}${attempt > 1 ? ` (attempt ${attempt})` : ''}`,
					mochaFile
				}
			}),
		];
	}

	async function waitForServer(port) {
		let timeout;
		let socket;

		return new Promise(resolve => {
			socket = net.connect(port, '127.0.0.1');
			socket.on('error', e => {
				console.error('error connecting to waitServer', e);
				resolve(undefined);
			});

			socket.on('close', () => {
				resolve(undefined);
			});

			timeout = setTimeout(() => {
				console.error('timed out waiting for before starting tests debugger');
				resolve(undefined);
			}, 15000);
		}).finally(() => {
			if (socket) {
				socket.end();
			}
			clearTimeout(timeout);
		});
	}

	// mocha patches symbols to use windows escape codes, but it seems like
	// Electron mangles these in its output.
	if (!args.tfs && process.platform === 'win32') {
		Object.assign(importMochaReporter('base').symbols, {
			ok: '+',
			err: 'X',
			dot: '.',
		});
	}

	if (args.dev) {
		// keep the window open for debugging
		runInWindow(args, 1);
		return;
	}

	// With --runList, only as many workers as the listed test files that run need, see getWorkerCountForFiles
	let parallelWorkers = workersApply ? workerCount : 1;
	let firstRunArgs = args;
	if (listedTestFiles) {
		try {
			const { files, listed } = await listedTestFiles;
			// the renderers do not report them then, see loadTestModules in renderer.js
			console.log(`Running the ${files.length} test files of the ${listed} files listed in ${args.runList}`);
			parallelWorkers = getWorkerCountForFiles(workerCount, files.length);
			if (parallelWorkers === 1) {
				// the window loads the files found here as if they were passed with --run, instead of finding them again
				firstRunArgs = { ...args, run: files };
			}
		} catch (error) {
			console.error(error);
			app.exit(1);
			return;
		}
	}

	// Coverage is collected from the first window only. A worker only runs the first attempt, see runFirstAttemptInWorkers.
	const maxReruns = args.coverage || args['per-test-coverage'] ? 0 : Math.max(0, Number(args['rerun-failed-files']) || 0);

	/** @type {Map<string, IRerunRecord>} every failure that was a rerun target, by key */
	const records = new Map();
	/** @type {Map<string, IRerunTarget>} the failures that did not pass since they failed */
	let targets = new Map();
	/** @type {IRerunPlan | undefined} what the current attempt reruns, unless it is the first */
	let plan;
	let runArgs = firstRunArgs;
	let previousWindow;
	let exitCode = 0;

	for (let attempt = 1; ; attempt++) {
		/** @type {IAttemptResult} */
		let runner;
		if (attempt === 1 && parallelWorkers > 1) {
			runner = await runFirstAttemptInWorkers(parallelWorkers);
		} else {
			const { win, done } = runInWindow(runArgs, attempt);
			previousWindow?.destroy();
			previousWindow = win;

			const windowRunner = await done;
			windowRunner.dispose();
			if (args.worker && args.workerDir) {
				writeWorkerReport({ workerId: args.worker, workerDir: args.workerDir }, windowRunner);
			}
			runner = windowRunner;
		}

		if (!plan && !runner.didFail) {
			break;
		}

		// A failure outside any test file can stop the run early, so the attempt does not establish that anything passed.
		if (plan && runner.unattributedFailures.length === 0) {
			for (const key of findPassedTargets(targets, runner)) {
				targets.delete(key);
				const record = records.get(key);
				if (record) {
					record.passedInAttempt = attempt;
				}
			}
		}
		targets = new Map([...targets, ...targetsFromFailures(runner.failures)]);
		recordNotPassed(records, targets, attempt);

		if (targets.size === 0 && runner.unattributedFailures.length === 0) {
			break;
		}

		if (runner.unattributedFailures.length > 0 && maxReruns > 0) {
			console.error(`\n${plan ? `Not counting attempt ${attempt}` : 'Not rerunning failed tests'}: ${runner.unattributedFailures.length} failure(s) do not belong to a test file:\n${runner.unattributedFailures.map(title => `  ${title}`).join('\n')}`);
		} else if (attempt <= maxReruns) {
			plan = planRerun(targets);
			console.log(plan.byTitle
				? `\nRerunning ${targets.size} failed test(s) in a fresh window (attempt ${attempt + 1} of ${maxReruns + 1}):\n${[...targets.values()].map(target => `  ${describeTarget(target)}`).join('\n')}\n`
				: `\nRerunning the test files of ${targets.size} failed test(s) in a fresh window (attempt ${attempt + 1} of ${maxReruns + 1}):\n${plan.files.map(file => `  ${file}`).join('\n')}\n`);
			runArgs = { ...args, run: plan.files, grep: plan.grep, runGlob: undefined, excludeRunGlob: undefined, testSplit: undefined, testShard: undefined, waitServer: undefined };
			continue;
		}

		if (plan) {
			console.error(`\n${targets.size} failed test(s) did not pass in ${attempt} attempts:\n${[...targets.values()].map(target => `  ${describeTarget(target)}`).join('\n')}`);
		}
		exitCode = 1;
		break;
	}

	reportFlakyTests(records);

	for (const window of remoteResourceOwners.values()) {
		window.destroy();
	}
	remoteResourceProtocol.dispose();
	await Promise.all([remoteResourceServer, otherRemoteResourceServer].map(server => new Promise(resolve => server.close(resolve))));
	app.exit(exitCode);
});

/**
 * What a rerun runs to establish that a failure was flaky: a failed test by its full
 * title, the suite of a failed hook, or the test file of a failed hook outside any suite.
 * @typedef {{ kind: 'test' | 'suite' | 'file'; file: string; title: string; label: string }} IRerunTarget
 */

/**
 * The test files that a rerun loads, and the grep that selects their tests.
 * @typedef {{ byTitle: boolean; files: string[]; grep: string | undefined }} IRerunPlan
 */

/**
 * When a rerun target did not pass, and when it passed.
 * @typedef {{ target: IRerunTarget; firstAttempt: number; lastAttempt: number; passedInAttempt?: number }} IRerunRecord
 */

/**
 * Returns the rerun targets of the failed tests and hooks, by key.
 * @param {IFailure[]} failures
 * @returns {Map<string, IRerunTarget>}
 */
function targetsFromFailures(failures) {
	/** @type {Map<string, IRerunTarget>} */
	const targets = new Map();
	for (const failure of failures) {
		/** @type {IRerunTarget} */
		let target;
		if (failure.type !== 'hook') {
			target = { kind: 'test', file: failure.file, title: failure.title, label: failure.title };
		} else if (failure.parentTitle) {
			// a failed hook skips the rest of its suite
			target = { kind: 'suite', file: failure.file, title: failure.parentTitle, label: failure.title };
		} else {
			target = { kind: 'file', file: failure.file, title: '', label: failure.title };
		}

		const key = JSON.stringify([target.kind, target.file, target.title]);
		if (!targets.has(key)) {
			targets.set(key, target);
		}
	}
	return targets;
}

/**
 * Plans a rerun attempt: only the failed tests and the suites of failed hooks, or their
 * whole test files when they cannot be selected by title, such as when there are too many.
 * @param {Map<string, IRerunTarget>} targets
 * @returns {IRerunPlan}
 */
function planRerun(targets) {
	const files = [...new Set([...targets.values()].map(target => target.file))];
	// mocha reads a grep of the form /pattern/flags as a regular expression literal, which cannot be combined
	const byTitle = targets.size <= MAX_RERUN_TARGETS && [...targets.values()].every(target => target.kind !== 'file') && !/^\/.*\/[gimy]{0,4}$/.test(args.grep ?? '');
	if (!byTitle) {
		return { byTitle, files, grep: args.grep };
	}

	// mocha matches the grep against the full title of every test
	const selection = [...targets.values()].map(target => target.kind === 'test' ? escapeRegExp(target.title) : `${escapeRegExp(target.title)} [\\s\\S]*`).join('|');
	return { byTitle, files, grep: args.grep ? `^(?=[\\s\\S]*(?:${args.grep}))(?:${selection})$` : `^(?:${selection})$` };
}

/**
 * Returns the keys of the targets that passed in the rerun. The rerun must have run and
 * passed the failed test, or a test of the failed hook's suite, so that a failure that
 * the rerun did not select does not count as passing. A failed hook outside any suite
 * passes with its whole test file.
 * @param {Map<string, IRerunTarget>} targets
 * @param {{ failures: IFailure[]; passed: IPassed[] }} result
 * @returns {string[]}
 */
function findPassedTargets(targets, result) {
	return [...targets].filter(([, target]) => {
		const failedTitles = new Set(result.failures.filter(failure => failure.file === target.file).map(failure => failure.title));
		// A test that passes and then fails in teardown is reported both ways.
		const passedTitles = result.passed.filter(test => test.file === target.file && !failedTitles.has(test.title)).map(test => test.title);
		if (target.kind === 'file') {
			return failedTitles.size === 0 && passedTitles.length > 0;
		}
		if (target.kind === 'test') {
			return passedTitles.includes(target.title);
		}
		const prefix = `${target.title} `;
		return passedTitles.some(title => title.startsWith(prefix)) && ![...failedTitles].some(title => title.startsWith(prefix));
	}).map(([key]) => key);
}

/**
 * Records that the targets did not pass in the attempt.
 * @param {Map<string, IRerunRecord>} records
 * @param {Map<string, IRerunTarget>} targets
 * @param {number} attempt
 */
function recordNotPassed(records, targets, attempt) {
	for (const [key, target] of targets) {
		const record = records.get(key);
		if (record) {
			record.lastAttempt = attempt;
			record.passedInAttempt = undefined;
		} else {
			records.set(key, { target, firstAttempt: attempt, lastAttempt: attempt });
		}
	}
}

/**
 * Reports the failed tests that passed when they were rerun, as warnings in CI, so that
 * flaky tests stay visible whether or not the run passed.
 * @param {Map<string, IRerunRecord>} records
 */
function reportFlakyTests(records) {
	const flaky = [...records.values()].filter(record => record.passedInAttempt !== undefined);
	if (flaky.length === 0) {
		return;
	}

	console.log(`\n${flaky.length} failed test(s) passed when rerun in a fresh window. They are flaky:`);
	for (const record of flaky) {
		const failed = record.firstAttempt === record.lastAttempt ? `failed in attempt ${record.firstAttempt}` : `did not pass in attempts ${record.firstAttempt} to ${record.lastAttempt}`;
		const message = `${describeTarget(record.target)} ${failed} and ${record.target.kind === 'file' ? 'its test file passed' : 'passed'} in attempt ${record.passedInAttempt}`;
		console.log(`  ${message}`);
		// the runner also runs the node.js integration tests, so this is not only about unit tests
		if (process.env.GITHUB_ACTIONS) {
			console.log(`::warning title=Flaky test::${message}`);
		} else if (process.env.TF_BUILD) {
			console.log(`##vso[task.logissue type=warning]Flaky test: ${message}`);
		}
	}
}

/**
 * Describes a rerun target on one line, so that a title with line breaks stays in one
 * list entry and one CI annotation.
 * @param {IRerunTarget} target
 */
function describeTarget(target) {
	return `${target.label.replace(/\s*[\n\r\u2028\u2029]+\s*/g, ' ')} (${target.file})`;
}

/**
 * Escapes a title for a grep. Line terminators are escaped too, because mocha reads a
 * grep string only up to the first one.
 * @param {string} value
 */
function escapeRegExp(value) {
	return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/[\n\r\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
