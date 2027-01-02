/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import childProcess from 'child_process';
import { getLocation } from 'jsonc-parser';
import * as sinon from 'sinon';
import { CompletionItem, CompletionItemKind, Uri, workspace } from 'vscode';
import { PackageJSONContribution } from '../features/packageJSONContribution';

suite('Package JSON dependency metadata', () => {
	teardown(() => sinon.restore());

	test('runs npm only in a trusted working directory and preserves the public registry fallback', async () => {
		const folder = Uri.file('/project');
		const resource = Uri.joinPath(folder, 'package.json');
		const text = '{"dependencies":{"example":"^1.0.0"}}';
		const location = getLocation(text, text.indexOf('^'));
		const isResourceTrusted = sinon.stub(workspace, 'isResourceTrusted');
		isResourceTrusted.onFirstCall().resolves(false);
		isResourceTrusted.onSecondCall().resolves(true);
		const execFile = sinon.stub(childProcess, 'execFile').callsArgWith(3, null, '');
		const urls: string[] = [];
		const contribution = new PackageJSONContribution(async options => {
			urls.push(options.url);
			return {
				responseText: JSON.stringify({ description: 'RegistryMetadata', 'dist-tags': { latest: '1.0.0' } }),
				status: 200,
				body: new Uint8Array(),
				headers: {},
			};
		}, 'npm');

		const untrustedHover = await contribution.getInfoContribution(resource, location);
		const completion = await contribution.resolveSuggestion(undefined, new CompletionItem('example', CompletionItemKind.Property));
		const virtualHover = await contribution.getInfoContribution(resource.with({ scheme: 'untitled' }), location);
		assert.deepStrictEqual({
			npmCalls: execFile.callCount,
			checkedDirectories: isResourceTrusted.args.map(([uri]) => uri.fsPath),
			fallbackResults: [untrustedHover?.[0], completion?.documentation, virtualHover?.[0]].map(documentation => typeof documentation !== 'string' && documentation?.value.startsWith('RegistryMetadata')),
			urls,
		}, {
			npmCalls: 0,
			checkedDirectories: [folder.fsPath],
			fallbackResults: [true, true, true],
			urls: Array(3).fill('https://registry.npmjs.org/example'),
		});

		await contribution.getInfoContribution(resource, location);
		assert.deepStrictEqual(execFile.args.map(([, args, options]) => ({ args, cwd: options?.cwd })), [
			{ args: ['--prefix=.', 'view', '--json', '--ignore-scripts', '--', 'example', 'description', 'dist-tags.latest', 'homepage', 'version', 'time'], cwd: folder.fsPath },
			{ args: ['--prefix=.', 'ls', '--json', '--depth=0', '--ignore-scripts', '--', 'example'], cwd: folder.fsPath },
		]);
	});
});
