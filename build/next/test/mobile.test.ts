/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { suite, test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import ts from 'typescript';
import {
	checkMobileBoundary, checkMobileBudgets, checkMobileDependencies, checkMobilePath, mobileDirectory,
	mobileEntryPoint, mobileManifestName, mobilePlugin, mobileQuality,
	packageMobileExtensions, prepareMobile, readMobileExtensions,
	writeMobileManifest, type MobileAsset,
} from '../mobile.ts';
import { getBundleOptions } from '../bundle.ts';
import { getBootstrapEntryPointsForTarget } from '../../lib/esbuild.ts';
import { writePnpmLockfile } from '../../lib/test/pnpmLockfileFixture.ts';
import { getResourcePaths } from '../resources.ts';
import policy from '../mobilePolicy.json' with { type: 'json' };
import packageJson from '../../../package.json' with { type: 'json' };

const entrypoints = {
	workbench: `out/${mobileEntryPoint}.js`,
	stylesheet: `out/${mobileEntryPoint}.css`,
	nls: 'out/nls.messages.js',
};
const build = { commit: '0123456789abcdef0123456789abcdef01234567', version: '1.0.0', date: '2026-10-05T00:00:00Z', quality: 'dev' as const };

async function createFixture(t: TestContext) {
	const directory = path.resolve(import.meta.dirname, '../../../.build/mobile-tests');
	await fs.mkdir(directory, { recursive: true });
	const root = await fs.mkdtemp(path.join(directory, 'fixture-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const write = async (file: string, contents: string) => {
		await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await fs.writeFile(path.join(root, file), contents);
	};
	const mobileRoot = path.join(root, mobileDirectory);
	const out = `${mobileDirectory}/out`;
	return { root, mobileRoot, out, write };
}

function asset(file: string, gzipBytes = 1): MobileAsset {
	return { path: file, bytes: gzipBytes, gzipBytes, sha256: '0'.repeat(64) };
}

suite('isolated mobile package', () => {
	test('mobile bootstrap excludes native entries without changing standard targets', () => {
		assert.deepStrictEqual(['desktop', 'server', 'server-web', 'web', 'mobile'].map(target =>
			getBootstrapEntryPointsForTarget(target as Parameters<typeof getBootstrapEntryPointsForTarget>[0])), [
			['main', 'mainImpl', 'cli', 'bootstrap-fork'],
			['server-main', 'server-cli', 'bootstrap-fork'],
			['server-main', 'server-cli', 'bootstrap-fork'],
			[],
			[],
		]);
	});

	test('refuses alternate output paths before changing any files', async t => {
		const { root, write } = await createFixture(t);
		await write('out/keep', 'normal output');
		await write('out-mobile-preview/keep', 'previous output');
		for (const out of ['out', 'out-build', 'out-vscode-web', 'out-mobile-preview/out', '.', '../out', `${mobileDirectory}/out/../other`]) {
			await assert.rejects(prepareMobile(root, out), /output must be/);
		}
		assert.deepStrictEqual({
			normal: await fs.readFile(path.join(root, 'out/keep'), 'utf8'),
			previous: await fs.readFile(path.join(root, 'out-mobile-preview/keep'), 'utf8'),
		}, { normal: 'normal output', previous: 'previous output' });
	});

	test('refuses an existing directory without its ownership marker', async t => {
		const { root, out, write } = await createFixture(t);
		await write(`${mobileDirectory}/unrelated.txt`, 'keep');
		await assert.rejects(prepareMobile(root, out), /unowned/);
		assert.equal(await fs.readFile(path.join(root, mobileDirectory, 'unrelated.txt'), 'utf8'), 'keep');
	});

	test('does not follow a symlinked ownership marker', { skip: process.platform === 'win32' ? 'File symlinks require elevated privileges' : false }, async t => {
		const { root, out, mobileRoot, write } = await createFixture(t);
		await write('marker.json', '{"schemaVersion":1,"kind":"sessions-mobile"}');
		await fs.mkdir(mobileRoot);
		await fs.symlink(path.join(root, 'marker.json'), path.join(mobileRoot, '.mobile-build.json'));
		await assert.rejects(prepareMobile(root, out), /unowned/);
		assert.equal(await fs.readFile(path.join(root, 'marker.json'), 'utf8'), '{"schemaVersion":1,"kind":"sessions-mobile"}');
	});

	for (const location of ['', 'out', 'node_modules', 'extensions']) {
		test(`refuses a symlink at the ${location || 'package root'} boundary`, async t => {
			const { root, out, mobileRoot } = await createFixture(t);
			const other = path.join(root, 'elsewhere');
			await fs.mkdir(other);
			if (location) {
				await prepareMobile(root, out);
			}
			await fs.symlink(other, path.join(mobileRoot, location), 'junction');
			await assert.rejects(prepareMobile(root, out), /regular directory/);
		});
	}

	test('invalidates completed output before a rebuild and clears only owned libraries', async t => {
		const { root, out, write, mobileRoot } = await createFixture(t);
		const release = await prepareMobile(root, out);
		await write(`${mobileDirectory}/${mobileManifestName}`, '{}');
		await write(`${mobileDirectory}/node_modules/old.js`, 'old');
		await write(`${mobileDirectory}/extensions/old/package.json`, '{}');
		await write('out-build/nls.messages.json', 'original');
		await release();
		const releaseRebuild = await prepareMobile(root, out);
		await releaseRebuild();
		assert.deepStrictEqual({
			contents: (await fs.readdir(mobileRoot)).sort(),
			normalNls: await fs.readFile(path.join(root, 'out-build/nls.messages.json'), 'utf8'),
		}, { contents: ['.mobile-build.json'], normalNls: 'original' });
	});

	test('concurrent builds cannot invalidate each other or publish mixed artifacts', async t => {
		const { root, out, write, mobileRoot } = await createFixture(t);
		const release = await prepareMobile(root, out);
		await write(`${mobileDirectory}/${mobileManifestName}`, 'first build');
		await assert.rejects(prepareMobile(root, out), /build lock/);
		assert.equal(await fs.readFile(path.join(mobileRoot, mobileManifestName), 'utf8'), 'first build');
		await release();
		const releaseNext = await prepareMobile(root, out);
		await release();
		await assert.rejects(prepareMobile(root, out), /build lock/);
		await releaseNext();
		await assert.rejects(fs.access(path.join(mobileRoot, mobileManifestName)), { code: 'ENOENT' });
	});

	test('blocks full entries, native code, test fixtures and unreviewed transitive contributions', () => {
		for (const file of [
			'src/vs/sessions/sessions.common.main.ts',
			'src/vs/workbench/workbench.web.main.internal.ts',
			'src/vs/base/node/terminal.ts',
			'src/vs/sessions/electron-browser/sessions.ts',
			'src/vs/sessions/test/web.test.ts',
			'src/vs/workbench/contrib/newFeature/browser/newFeature.contribution.ts',
			'src\\vs\\sessions\\contrib\\chat\\browser\\chat.desktop.contribution.ts',
			'src/vs/workbench/contrib/sessions/browser/defaultSessionRepositoryPicker.ts',
			'src/vs/workbench/contrib/sessions/browser/defaultSessionsListPresentation.ts',
			'src/vs/workbench/contrib/sessions/providers/agentHost/browser/mobile/mobileChatPhoneInputPresenter.ts',
			'src/vs/workbench/contrib/chat/browser/chatDefaultPresentation.contribution.ts',
			'src/vs/workbench/contrib/chat/browser/widget/chatContentParts/defaultChatEditPresentation.ts',
		]) {
			assert.throws(() => checkMobileDependencies([file]), /boundary failed/);
		}
		assert.deepStrictEqual(checkMobileDependencies([
			'src/vs/workbench/contrib/chat/common/model/chatModel.ts',
			'src/vs/sessions/contrib/mobile/browser/mobile.contribution.ts',
			'src/vs/sessions/contrib/providers/agentHost/browser/mobile/mobileChatPhoneInputPresenter.ts',
		]), ['src/vs/sessions/contrib/mobile/browser/mobile.contribution.ts']);
	});

	test('dependency checks inspect transitive esbuild inputs, not just entry imports', async t => {
		const { root, write } = await createFixture(t);
		await write('src/entry.ts', 'import \'./bridge.js\';');
		await write('src/bridge.ts', 'import \'./vs/sessions/contrib/accidental/browser/accidental.contribution.js\';');
		await write('src/vs/sessions/contrib/accidental/browser/accidental.contribution.ts', 'console.log("unexpected registration");');
		await assert.rejects(esbuild.build({
			...getBundleOptions(true, 'neutral'),
			absWorkingDir: root, entryPoints: ['src/entry.ts'], outfile: path.join(root, 'out/entry.js'),
			metafile: true, plugins: [mobilePlugin(root)], logLevel: 'silent',
		}), /Unreviewed contribution/);
	});

	test('the source boundary check rejects an unreviewed contribution and names the policy owner', async t => {
		const { root, write } = await createFixture(t);
		await write(`src/${mobileEntryPoint}.ts`, 'import \'./bridge.js\';');
		await write(`src/${path.posix.dirname(mobileEntryPoint)}/bridge.ts`, 'import \'../workbench/contrib/accidental/browser/accidental.contribution.js\';');
		await write('src/vs/workbench/contrib/accidental/browser/accidental.contribution.ts', 'console.log("unexpected registration");');
		await assert.rejects(checkMobileBoundary(root),
			/Unreviewed contribution: src\/vs\/workbench\/contrib\/accidental\/browser\/accidental\.contribution\.ts[\s\S]*build\/next\/mobilePolicy\.json[\s\S]*osortega/);
		await assert.rejects(fs.access(path.join(root, mobileDirectory)), { code: 'ENOENT' });
	});

	test('the source boundary check passes reviewed contributions without writing output', async t => {
		const { root, write } = await createFixture(t);
		const [reviewed] = policy.contributions;
		await write(`src/${mobileEntryPoint}.ts`, `import '${path.posix.relative(path.posix.dirname(`src/${mobileEntryPoint}`), reviewed).replace(/\.ts$/, '.js')}';`);
		await write(reviewed, 'console.log("reviewed registration");');
		assert.deepStrictEqual(await checkMobileBoundary(root), [reviewed]);
		await assert.rejects(fs.access(path.join(root, mobileDirectory)), { code: 'ENOENT' });
	});

	test('the measured contribution baseline has no duplicates or forbidden modules', () => {
		assert.equal(new Set(policy.contributions).size, policy.contributions.length);
		assert.deepStrictEqual(checkMobileDependencies(policy.contributions), [...policy.contributions].sort());
	});

	test('copied runtime libraries are repository dependencies, not implicit installs', () => {
		assert.deepStrictEqual(Object.keys(policy.libraries).filter(name => !Object.hasOwn(packageJson.dependencies, name)), []);
	});

	test('quality defaults to dev locally but requires the matching product mixin in CI', () => {
		assert.deepStrictEqual([
			mobileQuality(undefined),
			mobileQuality('insider', 'insider'),
			mobileQuality('stable', 'stable'),
			mobileQuality('exploration', 'exploration'),
		], ['dev', 'insider', 'stable', 'exploration']);
		assert.throws(() => mobileQuality('preview'), /Invalid.*quality/);
		assert.throws(() => mobileQuality(undefined, 'insider'), /matching product.json mixin/);
	});

	test('artifact paths support source grammar filenames without URL escapes or traversal', () => {
		checkMobilePath('extensions/javascript/syntaxes/Regular Expressions (JavaScript).tmLanguage');
		for (const file of ['../outside', 'out/../outside', 'out//file', 'out/file.', 'out/file ', 'out/%20file', 'out/file?query']) {
			assert.throws(() => checkMobilePath(file), /Invalid mobile relative path/);
		}
	});

	test('curated extensions contain only GitHub authentication and static language/theme contributions', async () => {
		const root = path.resolve(import.meta.dirname, '../../..');
		const manifests = await Promise.all(policy.extensions.map(async name => JSON.parse(await fs.readFile(path.join(root, 'extensions', name, 'package.json'), 'utf8'))));
		assert.deepStrictEqual({
			code: manifests.filter(manifest => manifest.main || manifest.browser).map(manifest => manifest.name),
			required: manifests.filter(manifest => ['github-authentication', 'theme-defaults', 'vscode-theme-seti'].includes(manifest.name)).map(manifest => `${manifest.publisher}.${manifest.name}`).sort(),
		}, { code: ['github-authentication'], required: ['vscode.github-authentication', 'vscode.theme-defaults', 'vscode.vscode-theme-seti'] });
	});

	for (const nodeLinker of ['hoisted', 'isolated']) {
		test(`extension packaging builds fresh browser output and preserves explicit dependencies and licenses (${nodeLinker})`, async t => {
			const { root, mobileRoot, write } = await createFixture(t);
			const dependency = nodeLinker === 'hoisted'
				? 'extensions/auth/node_modules/unused'
				: 'extensions/auth/node_modules/.pnpm/unused@1.0.0/node_modules/unused';
			const mappedSource = nodeLinker === 'hoisted'
				? `${dependency}/src/original.ts`
				: 'extensions/auth/node_modules/.pnpm/unused@1.0.0/src/original.ts';
			const sourceMapEntry = path.relative(path.join(mobileRoot, 'extensions/auth/dist/browser'), path.join(root, mappedSource)).replaceAll('\\', '/');
			await write('LICENSE.txt', 'MIT license');
			await write('extensions/auth/package.json', JSON.stringify({
				name: 'auth', publisher: 'vscode', version: '1.0.0', license: 'MIT', engines: { vscode: '^1.0.0' },
				main: './out/extension.js', browser: './dist/browser/extension.js',
				activationEvents: [], extensionDependencies: ['vscode.grammar'], scripts: { build: 'unused' }, dependencies: { unused: '*' },
			}));
			await write('extensions/auth/.vscodeignore', 'esbuild.browser.mts\nout/**\n');
			await write('extensions/auth/esbuild.browser.mts', `
			import { mkdir, writeFile } from 'node:fs/promises';
			import path from 'node:path';
			const output = path.join(process.argv[process.argv.indexOf('--outputRoot') + 1], 'browser');
			await mkdir(output, { recursive: true });
			await writeFile(path.join(output, 'extension.js'), 'fresh browser build');
			await writeFile(path.join(output, 'extension.js.map'), JSON.stringify({ sources: [${JSON.stringify(sourceMapEntry)}] }));
		`);
			await write('extensions/auth/dist/browser/extension.js', 'stale watcher output');
			await write('extensions/auth/dist/node/extension.js', 'desktop output');
			await write('extensions/auth/out/unrelated.js', 'old output');
			await write('extensions/auth/ThirdPartyNotices.txt', 'Extension notices');
			await write(`${dependency}/package.json`, '{"name":"unused","version":"1.0.0","license":"MIT"}');
			await write(`${dependency}/LICENSE`, 'Dependency license text');
			if (nodeLinker === 'isolated') {
				await fs.symlink(path.join(root, dependency), path.join(root, 'extensions/auth/node_modules/unused'), 'junction');
			}
			writePnpmLockfile(path.join(root, 'extensions/auth/pnpm-lock.yaml'), { unused: { version: '1.0.0' } });
			await write('extensions/auth/node_modules/.modules.yaml', JSON.stringify({
				nodeLinker,
				hoistedLocations: nodeLinker === 'hoisted' ? { 'unused@1.0.0': ['node_modules/unused'] } : undefined,
			}));
			await write('extensions/grammar/package.json', '{"name":"grammar","publisher":"vscode","version":"1.0.0","license":"MIT","engines":{"vscode":"^1.0.0"}}');
			await packageMobileExtensions(root, ['auth', 'grammar']);
			const manifest = JSON.parse(await fs.readFile(path.join(mobileRoot, 'extensions/auth/package.json'), 'utf8'));
			assert.deepStrictEqual({
				manifest,
				browser: await fs.readFile(path.join(mobileRoot, 'extensions/auth/dist/browser/extension.js'), 'utf8'),
				license: await fs.readFile(path.join(mobileRoot, 'extensions/auth/LICENSE.txt'), 'utf8'),
				directories: (await fs.readdir(path.join(mobileRoot, 'extensions/auth/dist'))).sort(),
				checkout: await fs.readFile(path.join(root, 'extensions/auth/dist/browser/extension.js'), 'utf8'),
				notices: await fs.readFile(path.join(mobileRoot, 'extensions/auth/ThirdPartyNotices.txt'), 'utf8'),
			}, {
				manifest: { name: 'auth', publisher: 'vscode', version: '1.0.0', license: 'MIT', engines: { vscode: '^1.0.0' }, browser: './dist/browser/extension.js', activationEvents: [], extensionDependencies: ['vscode.grammar'] },
				browser: 'fresh browser build', license: 'MIT license', directories: ['browser'], checkout: 'stale watcher output',
				notices: 'Extension notices\n\nunused@1.0.0\nLicense: MIT\n\nDependency license text\n',
			});
		});
	}

	test('unidentified pnpm source-map dependencies fail instead of omitting their licenses', async t => {
		const { root, mobileRoot, write } = await createFixture(t);
		const sourceMapEntry = path.relative(path.join(mobileRoot, 'extensions/auth/dist/browser'), path.join(root, 'node_modules/.pnpm/missing@1.0.0/src/original.ts')).replaceAll('\\', '/');
		await write('LICENSE.txt', 'MIT license');
		await write('extensions/auth/package.json', '{"name":"auth","publisher":"vscode","version":"1.0.0","license":"MIT","browser":"./dist/browser/extension.js","activationEvents":["*"],"engines":{"vscode":"^1.0.0"}}');
		await write('extensions/auth/.vscodeignore', 'esbuild.browser.mts\n');
		await write('extensions/auth/esbuild.browser.mts', `
			import { mkdir, writeFile } from 'node:fs/promises';
			import path from 'node:path';
			const output = path.join(process.argv[process.argv.indexOf('--outputRoot') + 1], 'browser');
			await mkdir(output, { recursive: true });
			await writeFile(path.join(output, 'extension.js'), 'browser build');
			await writeFile(path.join(output, 'extension.js.map'), JSON.stringify({ sources: [${JSON.stringify(sourceMapEntry)}] }));
		`);
		writePnpmLockfile(path.join(root, 'extensions/auth/pnpm-lock.yaml'), {});
		await write('extensions/auth/node_modules/.modules.yaml', '{"nodeLinker":"isolated"}');
		await assert.rejects(packageMobileExtensions(root, ['auth']), /Unidentified pnpm source-map dependency/);
	});

	test('missing extension sources, browser build inputs and required dependencies fail explicitly', async t => {
		const { root, write } = await createFixture(t);
		await assert.rejects(packageMobileExtensions(root, ['missing']), /ENOENT/);
		await write('extensions/auth/package.json', '{"name":"auth","publisher":"vscode","version":"1.0.0","browser":"./dist/browser/extension.js"}');
		await assert.rejects(packageMobileExtensions(root, ['auth']), /esbuild.browser.mts/);
		await write('extensions/auth/package.json', '{"name":"auth","publisher":"vscode","version":"1.0.0","extensionDependencies":["vscode.missing"]}');
		await assert.rejects(packageMobileExtensions(root, ['auth']), /Required extension vscode.missing/);
	});

	test('packaged theme fonts and browser entries cannot point outside their extension', async t => {
		const { mobileRoot, write } = await createFixture(t);
		const manifest = { name: 'theme', publisher: 'vscode', version: '1.0.0', contributes: { iconThemes: [{ path: './icons/theme.json' }] } };
		await write(`${mobileDirectory}/extensions/theme/package.json`, JSON.stringify(manifest));
		await write(`${mobileDirectory}/extensions/theme/icons/theme.json`, '{"fonts":[{"src":[{"path":"font.woff"}]}]}');
		const assets = new Set(['extensions/theme/package.json', 'extensions/theme/icons/theme.json']);
		await assert.rejects(readMobileExtensions(mobileRoot, assets), /Missing packaged extension resource: .*font.woff/);
		await write(`${mobileDirectory}/extensions/theme/package.json`, JSON.stringify({ ...manifest, browser: '../../../checkout.js' }));
		await assert.rejects(readMobileExtensions(mobileRoot, assets), /Invalid mobile relative path|Missing packaged extension resource/);
	});

	test('retained terminal-output rendering has every string-loaded xterm runtime dependency', async () => {
		const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
		const libraries: Record<string, readonly string[]> = policy.libraries;
		const missing: string[] = [];
		let found = 0;
		for (const file of [
			'src/vs/workbench/contrib/terminal/browser/terminalInstance.ts',
			'src/vs/workbench/contrib/terminal/browser/xterm/xtermAddonImporter.ts',
		]) {
			const source = ts.createSourceFile(file, await fs.readFile(path.join(repositoryRoot, file), 'utf8'), ts.ScriptTarget.Latest, true);
			const visit = (node: ts.Node) => {
				if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'importAMDNodeModule') {
					const [module, resource] = node.arguments;
					if (module && resource && ts.isStringLiteral(module) && ts.isStringLiteral(resource) && module.text.startsWith('@xterm/')) {
						found++;
						if (!libraries[module.text]?.includes(resource.text)) {
							missing.push(`${module.text}/${resource.text}`);
						}
					}
				}
				ts.forEachChild(node, visit);
			};
			visit(source);
		}
		assert.ok(found > 0, 'Inspect the retained output renderer if its runtime loading pattern changes');
		assert.deepStrictEqual(missing, []);
	});

	test('new bare runtime imports cannot rely on the normal workbench import map', async t => {
		const { root, write } = await createFixture(t);
		await write('src/entry.ts', 'import { show } from \'desktop-widget\'; show();');
		await assert.rejects(esbuild.build({
			...getBundleOptions(true, 'neutral'),
			absWorkingDir: root, entryPoints: ['src/entry.ts'], outfile: path.join(root, 'out/entry.js'),
			metafile: true, plugins: [mobilePlugin(root)], logLevel: 'silent',
		}), /Unpackaged mobile dependency: desktop-widget/);
	});

	test('budgets accept the exact limit and fail one byte over it', () => {
		const assets = [asset(entrypoints.workbench, 10), asset(entrypoints.stylesheet, 4), asset(entrypoints.nls, 3), asset('node_modules/runtime.js', 5), asset('extensions/example/runtime.js', 7)];
		const budgets = { workbenchJavaScriptGzipBytes: 10, workbenchCssGzipBytes: 4, initialGzipBytes: 17, runtimeGzipBytes: 22, extensionsGzipBytes: 7 };
		assert.deepStrictEqual(checkMobileBudgets(assets, budgets), { initialGzipBytes: 17, runtimeGzipBytes: 22, extensionsGzipBytes: 7 });
		for (const key of Object.keys(budgets) as (keyof typeof budgets)[]) {
			assert.throws(() => checkMobileBudgets(assets, { ...budgets, [key]: budgets[key] - 1 }), new RegExp(key));
		}
	});

	test('debug maps and localization metadata are inventoried but not counted as runtime downloads', () => {
		assert.deepStrictEqual(checkMobileBudgets([
			...Object.values(entrypoints).map(file => asset(file)),
			asset('out/nls.metadata.json', 100000000), asset(`${entrypoints.workbench}.map`, 100000000),
		]), { initialGzipBytes: 3, runtimeGzipBytes: 3, extensionsGzipBytes: 0 });
		assert.throws(() => checkMobileBudgets([asset(entrypoints.workbench)]), /missing .*\.css/);
	});

	test('publishes only a completed package with its own asset and localization inventory', async t => {
		const { root, out, mobileRoot, write } = await createFixture(t);
		await prepareMobile(root, out);
		const files: Record<string, string> = {
			[entrypoints.workbench]: 'export const example = 1;',
			[entrypoints.stylesheet]: '.mobile-workbench { display: block; }',
			[entrypoints.nls]: 'globalThis._VSCODE_NLS_MESSAGES=["Mobile"];',
			'out/nls.messages.json': '["Mobile"]',
			'out/nls.keys.json': '[["vs/sessions/contrib/mobile/browser/example",["title"]]]',
			'out/nls.metadata.json': '{"keys":{},"messages":{}}',
			'node_modules/example/runtime.js': 'example();',
			'extensions/example/package.json': '{"name":"example","publisher":"vscode","version":"1.0.0"}',
		};
		for (const [file, contents] of Object.entries(files)) {
			await write(`${mobileDirectory}/${file}`, contents);
		}
		await write('out-build/nls.messages.json', '["Normal"]');
		const manifest = await writeMobileManifest(root, build, []);
		assert.deepStrictEqual({
			schemaVersion: manifest.schemaVersion, kind: manifest.kind, entrypoints: manifest.entrypoints,
			preload: manifest.preload, extensions: manifest.extensions, normalNls: await fs.readFile(path.join(root, 'out-build/nls.messages.json'), 'utf8'),
			assets: manifest.assets, stored: JSON.parse(await fs.readFile(path.join(mobileRoot, mobileManifestName), 'utf8')),
		}, {
			schemaVersion: 2, kind: 'sessions-mobile', entrypoints, preload: Object.values(entrypoints),
			extensions: [{ id: 'vscode.example', path: 'extensions/example' }], normalNls: '["Normal"]',
			assets: Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([file, contents]) => ({
				path: file, bytes: Buffer.byteLength(contents), gzipBytes: gzipSync(contents).byteLength,
				sha256: createHash('sha256').update(contents).digest('hex'),
			})),
			stored: manifest,
		});
	});

	test('an unresolved localization placeholder prevents publication', async t => {
		const { root, out, mobileRoot, write } = await createFixture(t);
		await prepareMobile(root, out);
		await write(`${out}/broken.js`, 'localize("%%NLS:example:title%%", "Title");');
		await fs.mkdir(path.join(mobileRoot, 'node_modules'));
		await assert.rejects(writeMobileManifest(root, build, []), /Unresolved localization/);
		await assert.rejects(fs.access(path.join(mobileRoot, mobileManifestName)), { code: 'ENOENT' });
	});

	test('does not publish a package containing an asset symlink', { skip: process.platform === 'win32' ? 'File symlinks require elevated privileges' : false }, async t => {
		const { root, out, mobileRoot, write } = await createFixture(t);
		await prepareMobile(root, out);
		await write('external.js', 'outside();');
		await fs.mkdir(path.join(mobileRoot, 'out'));
		await fs.symlink(path.join(root, 'external.js'), path.join(mobileRoot, 'out', 'linked.js'));
		await assert.rejects(writeMobileManifest(root, build, []), /Symlinks are not allowed/);
		await assert.rejects(fs.access(path.join(mobileRoot, mobileManifestName)), { code: 'ENOENT' });
	});

	test('every target with a UI packages the same built-in skill definitions', async t => {
		const { root, write } = await createFixture(t);
		const skillFiles = ['code-review', 'commit', 'create-pr', 'generate-chat-background']
			.map(skill => `vs/workbench/contrib/chat/skills/${skill}/SKILL.md`);
		for (const file of skillFiles) {
			await write(file, '# Test skill');
		}
		await write('vs/workbench/contrib/chat/skills/commit/README.md', 'Not a skill definition');
		assert.deepStrictEqual(await Promise.all((['desktop', 'mobile', 'server-web', 'web', 'server'] as const)
			.map(target => getResourcePaths(root, target))), [skillFiles, skillFiles, skillFiles, skillFiles, []]);
	});

	test('mobile resources keep worker frames and accessibility audio without shipping a full workbench shell', async t => {
		const { root, write } = await createFixture(t);
		for (const file of [
			'vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
			'vs/platform/accessibilitySignal/browser/media/error.mp3',
			'vs/code/browser/workbench/workbench.html',
			'vs/sessions/browser/mobile/media/mobileWorkbench.css',
			'vs/sessions/services/chatBackground/browser/media/koi-dark.webp',
			'vs/sessions/services/chatBackground/browser/media/koi-dark-static.webp',
			'vs/sessions/services/chatBackground/browser/media/koi-light.webp',
			'vs/sessions/services/chatBackground/browser/media/koi-light-static.webp',
			'vs/sessions/test/fixture.html',
		]) {
			await write(file, '');
		}
		assert.deepStrictEqual(await getResourcePaths(root, 'mobile'), [
			'vs/platform/accessibilitySignal/browser/media/error.mp3',
			'vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
		]);
	});
});
