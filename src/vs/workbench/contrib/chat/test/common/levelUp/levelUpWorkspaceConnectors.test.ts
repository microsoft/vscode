/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { detectWorkspaceConnectors } from '../../../common/levelUp/levelUpWorkspaceConnectors.js';

suite('Level Up workspace connectors', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('find the connectors of the services the workspace uses, by their files or packages, most relevant first', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.inMemory, store.add(new InMemoryFileSystemProvider())));
		const folder = (name: string) => URI.from({ scheme: Schemas.inMemory, path: `/${name}` });
		const write = (path: string, content = '') => fileService.writeFile(URI.from({ scheme: Schemas.inMemory, path }), VSBuffer.fromString(content));
		const packageJson = (dependencies: object, devDependencies: object = {}) => JSON.stringify({ name: 'app', dependencies, devDependencies });

		await write('/worker/wrangler.toml');
		await write('/worker/package.json', packageJson({ hono: '^4.0.0' }));
		await write('/web/package.json', packageJson({ next: '^15.0.0' }, { '@sentry/nextjs': '^9.0.0' }));
		// Supabase comes before Sentry, and a Supabase folder without a config doesn't count
		await write('/both/supabase/config.toml');
		await write('/both/package.json', packageJson({ '@sentry/node': '^9.0.0' }));
		await write('/look-alike/supabase/seed.sql');
		await write('/look-alike/package.json', packageJson({ 'not-sanity': '^1.0.0', '@sentryish/tool': '^1.0.0' }));
		await write('/broken/package.json', '{ "dependencies": ');

		const detect = async (...names: string[]) => {
			const detected = await detectWorkspaceConnectors(fileService, names.map(folder), CancellationToken.None);
			return detected.map(({ connector, evidenceKind, evidence }) => `${connector.displayName} (${evidenceKind}: ${evidence})`);
		};

		assert.deepStrictEqual({
			worker: await detect('worker'),
			web: await detect('web'),
			both: await detect('both'),
			lookAlike: await detect('look-alike'),
			broken: await detect('broken'),
			missing: await detect('missing'),
			multiRoot: await detect('missing', 'look-alike', 'web'),
			none: await detect(),
		}, {
			worker: ['Cloudflare (file: wrangler.toml)'],
			web: ['Sentry (package: @sentry/nextjs)'],
			both: ['Supabase (file: supabase/config.toml)', 'Sentry (package: @sentry/node)'],
			lookAlike: [],
			broken: [],
			missing: [],
			multiRoot: ['Sentry (package: @sentry/nextjs)'],
			none: [],
		});
	});
});
