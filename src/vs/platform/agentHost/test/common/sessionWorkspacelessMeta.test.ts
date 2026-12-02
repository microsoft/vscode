/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { MAX_SESSION_WORKSPACE_DESCRIPTION_LENGTH, MAX_SESSION_WORKSPACE_NAME_LENGTH, parseSessionMultiRootMetadata, readSessionMultiRootMetadata, readSessionScratchFolders, readSessionWorkspaceless, SessionScratchFoldersMetaKey, withSessionScratchFolders, SESSION_META_MULTI_ROOT_KEY, SESSION_META_WORKSPACELESS_KEY, withSessionGitHubStateInput, withSessionMultiRootMetadata, withSessionWorkspaceless } from '../../common/state/sessionState.js';

suite('Session workspace-less meta', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('readSessionWorkspaceless returns false for absent / non-true values', () => {
		assert.strictEqual(readSessionWorkspaceless(undefined), false);
		assert.strictEqual(readSessionWorkspaceless({}), false);
		assert.strictEqual(readSessionWorkspaceless({ [SESSION_META_WORKSPACELESS_KEY]: false }), false);
		assert.strictEqual(readSessionWorkspaceless({ [SESSION_META_WORKSPACELESS_KEY]: 'true' }), false);
	});

	suite('Session multi-root meta', () => {

		test('round-trips workspace provenance and preserves other slots', () => {
			const multiRoot = {
				workspaceFile: 'vscode-remote://ssh-remote+host/work/demo.code-workspace',
			};
			const tagged = withSessionMultiRootMetadata({ other: true }, multiRoot);

			assert.deepStrictEqual({
				multiRoot: readSessionMultiRootMetadata(tagged),
				persisted: parseSessionMultiRootMetadata(JSON.stringify(multiRoot)),
				other: tagged?.other,
			}, {
				multiRoot,
				persisted: multiRoot,
				other: true,
			});
		});

		test('rejects malformed workspace provenance', () => {
			assert.deepStrictEqual([
				readSessionMultiRootMetadata({ [SESSION_META_MULTI_ROOT_KEY]: { workspaceFile: 'relative.code-workspace' } }),
				parseSessionMultiRootMetadata('{'),
			], [undefined, undefined]);
		});

		test('keeps the workspace name and description, trimmed and cut to their caps, and omits malformed ones', () => {
			const workspaceFile = 'file:///work/shop.code-workspace';
			const read = (multiRoot: object) => readSessionMultiRootMetadata({ [SESSION_META_MULTI_ROOT_KEY]: multiRoot });
			const described = read({ workspaceFile, description: ' backend owns the API.\nfrontend calls it.\n', name: ' Shop ', other: true });

			assert.deepStrictEqual({
				described,
				tagged: readSessionMultiRootMetadata(withSessionMultiRootMetadata({ other: true }, described)),
				persisted: parseSessionMultiRootMetadata(JSON.stringify(described)),
				// The same text whatever order the client wrote the fields in
				persistedAs: JSON.stringify(described),
				wrongTypes: read({ workspaceFile, name: 42, description: ['backend owns the API.'] }),
				blank: read({ workspaceFile, name: '', description: ' \n\t ' }),
				nameOnly: read({ workspaceFile, name: 'Shop', description: null }),
				overCap: read({ workspaceFile, name: 'n'.repeat(MAX_SESSION_WORKSPACE_NAME_LENGTH + 50), description: 'd'.repeat(MAX_SESSION_WORKSPACE_DESCRIPTION_LENGTH + 500) }),
				// Cut before the space and before the emoji that the cap would otherwise leave half of
				cutAtBoundary: read({ workspaceFile, name: `${'n'.repeat(199)} shop`, description: `${'d'.repeat(999)}\u{1F600}` }),
				invalidWorkspaceFile: read({ workspaceFile: 'relative.code-workspace', name: 'Shop', description: 'backend owns the API.' }),
			}, {
				described: { workspaceFile, name: 'Shop', description: 'backend owns the API.\nfrontend calls it.' },
				tagged: { workspaceFile, name: 'Shop', description: 'backend owns the API.\nfrontend calls it.' },
				persisted: { workspaceFile, name: 'Shop', description: 'backend owns the API.\nfrontend calls it.' },
				persistedAs: '{"workspaceFile":"file:///work/shop.code-workspace","name":"Shop","description":"backend owns the API.\\nfrontend calls it."}',
				wrongTypes: { workspaceFile },
				blank: { workspaceFile },
				nameOnly: { workspaceFile, name: 'Shop' },
				overCap: { workspaceFile, name: 'n'.repeat(200), description: 'd'.repeat(1000) },
				cutAtBoundary: { workspaceFile, name: 'n'.repeat(199), description: 'd'.repeat(999) },
				invalidWorkspaceFile: undefined,
			});
		});
	});

	test('withSessionWorkspaceless round-trips the marker and preserves other slots', () => {
		const withOther = withSessionGitHubStateInput(undefined, { owner: 'octo' });
		const tagged = withSessionWorkspaceless(withOther, true);

		assert.strictEqual(readSessionWorkspaceless(tagged), true);
		// Co-existing well-known slots are preserved.
		assert.deepStrictEqual(tagged?.['github'], { owner: 'octo' });

		// Clearing removes only the workspace-less slot; an otherwise empty bag collapses to undefined.
		assert.strictEqual(withSessionWorkspaceless(tagged, false)?.[SESSION_META_WORKSPACELESS_KEY], undefined);
		assert.strictEqual(withSessionWorkspaceless({ [SESSION_META_WORKSPACELESS_KEY]: true }, false), undefined);
	});

	test('scratch folders: read validates, with adds and removes', () => {
		assert.deepStrictEqual(readSessionScratchFolders(undefined), []);
		assert.deepStrictEqual(readSessionScratchFolders({ [SessionScratchFoldersMetaKey]: 'x' }), []);
		assert.deepStrictEqual(readSessionScratchFolders({ [SessionScratchFoldersMetaKey]: ['file:///a', 3] }), []);
		assert.deepStrictEqual(readSessionScratchFolders({ [SessionScratchFoldersMetaKey]: ['file:///a', ''] }), []);
		const meta = withSessionScratchFolders({ other: 1 }, ['file:///a', 'file:///b']);
		assert.deepStrictEqual(meta, { other: 1, [SessionScratchFoldersMetaKey]: ['file:///a', 'file:///b'] });
		assert.deepStrictEqual(readSessionScratchFolders(meta), ['file:///a', 'file:///b']);
		assert.deepStrictEqual(withSessionScratchFolders(meta, []), { other: 1 });
		assert.strictEqual(withSessionScratchFolders(withSessionScratchFolders(undefined, ['file:///a']), []), undefined);
	});
});
