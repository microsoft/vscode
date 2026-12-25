/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Schemas } from '../../../../../../base/common/network.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import type { IRemoteAgentEnvironment } from '../../../../../../platform/remote/common/remoteAgentEnvironment.js';
import { AbstractPathService } from '../../../../../services/path/common/pathService.js';
import type { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { TestEnvironmentService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestContextService } from '../../../../../test/common/workbenchTestServices.js';
import { resolveOutputLink } from '../../../browser/view/renderers/backLayerWebView.js';

suite('Notebook output links', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const remoteHome = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/c:/Users/me' });
	const localHome = URI.file('/home/me');

	function createPathService(os: OperatingSystem, userHome: URI) {
		const remoteAgentService = upcastPartial<IRemoteAgentService>({
			getEnvironment: async () => upcastPartial<IRemoteAgentEnvironment>({ os, userHome })
		});
		return new class extends AbstractPathService {
			constructor() {
				super(localHome, remoteAgentService, TestEnvironmentService, new TestContextService());
			}
		}();
	}

	async function resolve(hrefs: string[], os: OperatingSystem, userHome: URI) {
		const pathService = createPathService(os, userHome);
		const uris = await Promise.all(hrefs.map(href => resolveOutputLink(href, pathService)));
		return uris.map(({ scheme, authority, path, fragment }) => ({ scheme, authority, path, fragment }));
	}

	test('opens drive paths on a Windows remote', async () => {
		const remote = { scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', fragment: '' };
		assert.deepStrictEqual(await resolve([
			'C:\\Python Lib\\pathlib.py:123',
			'c:/Python/pathlib.py:123:4',
			'D:\\a%20b\\c#\\main.py:1',
		], OperatingSystem.Windows, remoteHome), [
			{ ...remote, path: '/C:/Python Lib/pathlib.py:123' },
			{ ...remote, path: '/c:/Python/pathlib.py:123:4' },
			{ ...remote, path: '/D:/a%20b/c#/main.py:1' },
		]);
	});

	test('keeps drive paths local without a remote', async () => {
		assert.deepStrictEqual(await resolve(['D:\\src\\main.py:42'], OperatingSystem.Windows, localHome), [
			{ scheme: Schemas.file, authority: '', path: '/D:/src/main.py:42', fragment: '' }
		]);
	});

	test('does not change links with a URI scheme', async () => {
		const links = ['file:///C:/src/main.py#L12', 'vscode-remote://ssh-remote+other/src/main.py#L12'];
		const expected = [
			{ scheme: Schemas.file, authority: '', path: '/C:/src/main.py', fragment: 'L12' },
			{ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+other', path: '/src/main.py', fragment: 'L12' },
		];
		assert.deepStrictEqual([
			await resolve(links, OperatingSystem.Windows, remoteHome),
			await resolve(links, OperatingSystem.Linux, remoteHome),
		], [expected, expected]);
	});
});
