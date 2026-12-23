/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ILabelService } from '../../../../../../../platform/label/common/label.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ChatExternalPathConfirmationContribution, IExternalPathInfo } from '../../../../common/tools/builtinTools/chatExternalPathConfirmation.js';
import { ILanguageModelToolConfirmationRef } from '../../../../common/tools/languageModelToolsConfirmationService.js';

suite('ChatExternalPathConfirmationContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const sessionResource = URI.parse('vscode-chat-session:/session/1');
	const source = { type: 'internal' as const, label: 'test' };
	const mockLabelService = { getUriLabel: (uri: URI) => uri.fsPath } as ILabelService;

	function createRef(filePath: string | string[], isDirectory = false): ILanguageModelToolConfirmationRef {
		return {
			toolId: 'copilot_readFile',
			source,
			parameters: Array.isArray(filePath) ? { filePaths: filePath } : isDirectory ? { path: filePath } : { filePath },
			chatSessionResource: sessionResource,
		};
	}

	function createContribution(findGitRoot?: (pathUri: URI) => Promise<URI | undefined>, storageService?: IStorageService, pickFolder?: () => Promise<URI | undefined>): ChatExternalPathConfirmationContribution {
		const getPathInfo = (ref: ILanguageModelToolConfirmationRef): IExternalPathInfo | IExternalPathInfo[] | undefined => {
			const params = ref.parameters as { filePath?: string; path?: string; filePaths?: string[] };
			if (params?.filePaths) {
				return params.filePaths.map(path => ({ path, isDirectory: false }));
			}
			if (params?.filePath) {
				return { path: params.filePath, isDirectory: false };
			}
			if (params?.path) {
				return { path: params.path, isDirectory: true };
			}
			return undefined;
		};

		const contribution = new ChatExternalPathConfirmationContribution(
			getPathInfo,
			mockLabelService,
			findGitRoot,
			storageService,
			pickFolder,
		);
		disposables.add(contribution);
		return contribution;
	}

	test('getPreConfirmAction returns undefined with no allowlist entries', () => {
		const contribution = createContribution();
		const ref = createRef('/external/repo/src/file.ts');
		const result = contribution.getPreConfirmAction(ref);
		assert.strictEqual(result, undefined);
	});

	test('allow folder in session works', async () => {
		const contribution = createContribution();
		const ref = createRef('/external/repo/src/file.ts');

		const actions = contribution.getPreConfirmActions(ref);
		assert.ok(actions.length >= 1);
		const folderAction = actions[0];
		assert.ok(folderAction.label.includes('folder'));

		const shouldConfirm = await folderAction.select();
		assert.strictEqual(shouldConfirm, true);

		// Same folder should now be auto-approved
		const result = contribution.getPreConfirmAction(ref);
		assert.deepStrictEqual(result, { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });
	});

	suite('resolved read targets', () => {
		function createReadRef(requested: string, resolved: string, isDirectory = false): ILanguageModelToolConfirmationRef {
			return {
				...createRef(requested, isDirectory),
				toolId: isDirectory ? 'copilot_listDirectory' : 'copilot_readFile',
				externalReadTarget: { requested: URI.file(requested), resolved: URI.file(resolved), isDirectory },
			};
		}

		test('a folder grant uses the resolved target and stays in the session', async () => {
			const contribution = disposables.add(new ChatExternalPathConfirmationContribution(undefined, mockLabelService));
			await contribution.getPreConfirmActions(createReadRef('/example/approved/first.txt', '/example/approved/first.txt'))[0].select();

			const inside = createReadRef('/example/approved/alias.txt', '/example/approved/actual.txt');
			assert.deepStrictEqual({
				read: contribution.getPreConfirmAction(inside),
				list: contribution.getPreConfirmAction(createReadRef('/example/approved/nested', '/example/approved/nested', true)),
				otherSession: contribution.getPreConfirmAction({ ...inside, chatSessionResource: URI.parse('vscode-chat-session:/session/2') }),
				unresolved: contribution.getPreConfirmAction(createRef('/example/approved/first.txt')),
				resolvedElsewhere: contribution.getPreConfirmAction(createReadRef('/example/approved/alias.txt', '/example/approved-other/actual.txt')),
				differentCase: contribution.getPreConfirmAction(createReadRef('/example/approved/alias.txt', '/example/Approved/actual.txt')),
			}, {
				read: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
				list: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
				otherSession: undefined,
				unresolved: undefined,
				resolvedElsewhere: undefined,
				differentCase: undefined,
			});
		});

		test('does not offer reusable grants for unresolved or redirected folders', () => {
			const contribution = disposables.add(new ChatExternalPathConfirmationContribution(undefined, mockLabelService, async () => URI.file('/example')));
			assert.deepStrictEqual([
				contribution.getPreConfirmActions(createRef('/example/requested/file.txt')),
				contribution.getPreConfirmActions(createReadRef('/example/requested/file.txt', '/example/other/file.txt')),
				contribution.getPreConfirmActions(createReadRef('/example/requested', '/example/other', true)),
			], [[], [], []]);
		});

		test('a reusable folder grant names the resolved folder', async () => {
			const contribution = disposables.add(new ChatExternalPathConfirmationContribution(undefined, mockLabelService));
			const [grant] = contribution.getPreConfirmActions(createReadRef('/example/real/file.txt', '/example/real/file.txt'));
			await grant.select();
			assert.deepStrictEqual({
				detail: grant.detail,
				sameFolder: contribution.getPreConfirmAction(createReadRef('/example/real/other.txt', '/example/real/other.txt')),
			}, {
				detail: `Allow reading files from ${URI.file('/example/real').fsPath} without further confirmation in this chat session`,
				sameFolder: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
			});
		});
	});

	test('allow repo in session - first time resolves git root', async () => {
		const gitRootUri = URI.file('/external/repo');
		const contribution = createContribution(async () => gitRootUri);

		const ref = createRef('/external/repo/src/file.ts');

		const actions = contribution.getPreConfirmActions(ref);
		// Should have "allow folder" and "allow repo" actions
		assert.strictEqual(actions.length, 2);
		const repoAction = actions[1];
		assert.ok(repoAction.label.includes('repository'));

		const shouldConfirm = await repoAction.select();
		assert.strictEqual(shouldConfirm, true);

		// File in the same repo should now be auto-approved
		const ref2 = createRef('/external/repo/src/other.ts');
		const result = contribution.getPreConfirmAction(ref2);
		assert.deepStrictEqual(result, { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });
	});

	test('allow repo in session - cached git root', async () => {
		const gitRootUri = URI.file('/external/repo');
		const contribution = createContribution(async () => gitRootUri);

		const ref = createRef('/external/repo/src/file.ts');

		// First call - resolves git root
		const actions1 = contribution.getPreConfirmActions(ref);
		const repoAction1 = actions1[1];
		await repoAction1.select();

		// Second call with same path - should use cached git root
		const actions2 = contribution.getPreConfirmActions(ref);
		assert.strictEqual(actions2.length, 2);
		const repoAction2 = actions2[1];
		assert.ok(repoAction2.detail!.includes(gitRootUri.fsPath));

		const shouldConfirm = await repoAction2.select();
		assert.strictEqual(shouldConfirm, true);
	});

	test('allow repo in session - git root not found falls back to folder', async () => {
		const contribution = createContribution(async () => undefined);

		const ref = createRef('/not-in-repo/file.ts');

		const actions = contribution.getPreConfirmActions(ref);
		assert.strictEqual(actions.length, 2);
		const repoAction = actions[1];

		// Should still confirm (falls back to allowing the folder)
		const shouldConfirm = await repoAction.select();
		assert.strictEqual(shouldConfirm, true);

		// The containing folder should be auto-approved
		const result = contribution.getPreConfirmAction(ref);
		assert.deepStrictEqual(result, { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });
	});

	test('allow repo in session - hides option after git root not found', async () => {
		const contribution = createContribution(async () => undefined);

		const ref = createRef('/not-in-repo/file.ts');

		// First call - resolve returns undefined, caches null
		const actions1 = contribution.getPreConfirmActions(ref);
		assert.strictEqual(actions1.length, 2);
		await actions1[1].select();

		// Second call - should not show repo option (cached === null)
		const actions2 = contribution.getPreConfirmActions(ref);
		assert.strictEqual(actions2.length, 1);
	});

	test('allow repo in session - different files in same repo', async () => {
		const gitRootUri = URI.file('/external/repo');
		const contribution = createContribution(async () => gitRootUri);

		const ref1 = createRef('/external/repo/src/a.ts');
		const ref2 = createRef('/external/repo/lib/b.ts');
		const ref3 = createRef('/external/repo/deep/nested/c.ts');

		// Allow repo via first file
		const actions = contribution.getPreConfirmActions(ref1);
		await actions[1].select();

		// All files in the repo should be auto-approved
		assert.deepStrictEqual(contribution.getPreConfirmAction(ref1), { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });
		assert.deepStrictEqual(contribution.getPreConfirmAction(ref2), { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });
		assert.deepStrictEqual(contribution.getPreConfirmAction(ref3), { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });

		// File outside the repo should NOT be auto-approved
		const refOutside = createRef('/other/place/file.ts');
		assert.strictEqual(contribution.getPreConfirmAction(refOutside), undefined);
	});

	test('session allowlist is per-session', async () => {
		const gitRootUri = URI.file('/external/repo');
		const contribution = createContribution(async () => gitRootUri);

		const ref = createRef('/external/repo/src/file.ts');
		const actions = contribution.getPreConfirmActions(ref);
		await actions[1].select();

		// Same file, different session
		const refOtherSession: ILanguageModelToolConfirmationRef = {
			toolId: 'copilot_readFile',
			source,
			parameters: { filePath: '/external/repo/src/file.ts' },
			chatSessionResource: URI.parse('vscode-chat-session:/session/2'),
		};
		assert.strictEqual(contribution.getPreConfirmAction(refOtherSession), undefined);
	});

	test('reset clears all allowlists', async () => {
		const gitRootUri = URI.file('/external/repo');
		const contribution = createContribution(async () => gitRootUri);

		const ref = createRef('/external/repo/src/file.ts');
		const actions = contribution.getPreConfirmActions(ref);
		await actions[1].select();

		assert.deepStrictEqual(contribution.getPreConfirmAction(ref), { type: ToolConfirmKind.LmServicePerTool, scope: 'session' });

		contribution.reset();

		assert.strictEqual(contribution.getPreConfirmAction(ref), undefined);
	});

	test('stored workspace grants are automatic and do not override the working directory', async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const contribution = createContribution(undefined, storage, async () => URI.file('/allowed'));
		const addPath = contribution.getManageActions().find(action => action.onDidOpen);
		assert.ok(addPath?.onDidOpen);
		await addPath.onDidOpen();
		const restored = createContribution(undefined, storage);
		const ref = createRef('/allowed/file.ts');
		assert.deepStrictEqual([
			restored.getPreConfirmAction(ref),
			restored.getPreConfirmAction({ ...ref, workingDirectory: URI.file('/different') }),
			restored.getPreConfirmAction(createRef('/outside/file.ts')),
		], [{ type: ToolConfirmKind.LmServicePerTool, scope: 'workspace' }, undefined, undefined]);
	});

	test('combines working directory and session grants without approving additional files or sessions', async () => {
		const contribution = createContribution();
		await contribution.getPreConfirmActions(createRef('/external/file.ts'))[0].select();
		const ref = { ...createRef(['/my-project/file.ts', '/external/file.ts']), workingDirectory: URI.file('/my-project') };

		assert.deepStrictEqual([
			contribution.getPreConfirmAction(ref),
			contribution.getPreConfirmAction({ ...ref, parameters: { filePaths: ['/external/file.ts', '/my-project/file.ts'] } }),
			contribution.getPreConfirmAction({ ...ref, parameters: { filePaths: ['/my-project/file.ts', '/external/file.ts', '/unapproved/file.ts'] } }),
			contribution.getPreConfirmAction({ ...ref, chatSessionResource: URI.parse('vscode-chat-session:/session/2') }),
			contribution.getPreConfirmAction({ ...ref, parameters: { filePaths: [] } }),
		], [
			{ type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
			{ type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('combines stored workspace and session grants while preserving working directory precedence', async () => {
		const storage = disposables.add(new InMemoryStorageService());
		const contribution = createContribution(undefined, storage, async () => URI.file('/workspace-allowed'));
		const addPath = contribution.getManageActions().find(action => action.onDidOpen);
		assert.ok(addPath?.onDidOpen);
		await addPath.onDidOpen();
		await contribution.getPreConfirmActions(createRef('/session-allowed/file.ts'))[0].select();
		const ref = createRef(['/workspace-allowed/file.ts', '/session-allowed/file.ts']);

		assert.deepStrictEqual([
			contribution.getPreConfirmAction(ref),
			contribution.getPreConfirmAction(createRef(['/workspace-allowed/file.ts', '/unapproved/file.ts'])),
			contribution.getPreConfirmAction({ ...ref, workingDirectory: URI.file('/different') }),
		], [{ type: ToolConfirmKind.LmServicePerTool, scope: 'session' }, undefined, undefined]);
	});

	suite('workingDirectory', () => {

		function createRefWithWorkingDir(filePath: string, workingDirectory: URI): ILanguageModelToolConfirmationRef {
			return {
				toolId: 'copilot_readFile',
				source,
				parameters: { filePath },
				chatSessionResource: sessionResource,
				workingDirectory,
			};
		}

		test('file within workingDirectory is auto-approved', () => {
			const contribution = createContribution();
			const ref = createRefWithWorkingDir('/my-project/src/file.ts', URI.file('/my-project'));
			assert.deepStrictEqual(contribution.getPreConfirmAction(ref), { type: ToolConfirmKind.ConfirmationNotNeeded });
		});

		test('file outside workingDirectory is not auto-approved', () => {
			const contribution = createContribution();
			const ref = createRefWithWorkingDir('/other-project/file.ts', URI.file('/my-project'));
			assert.strictEqual(contribution.getPreConfirmAction(ref), undefined);
		});

		test('multiple files are auto-approved only when all are within workingDirectory', () => {
			const contribution = new ChatExternalPathConfirmationContribution(
				() => [
					{ path: '/my-project/src/one.ts', isDirectory: false },
					{ path: '/my-project/src/two.ts', isDirectory: false },
				],
				mockLabelService,
			);
			disposables.add(contribution);
			const ref = createRefWithWorkingDir('/unused', URI.file('/my-project'));

			assert.deepStrictEqual(contribution.getPreConfirmAction(ref), { type: ToolConfirmKind.ConfirmationNotNeeded });
		});

		test('multiple files require confirmation when any file is outside workingDirectory', () => {
			const contribution = new ChatExternalPathConfirmationContribution(
				() => [
					{ path: '/my-project/src/one.ts', isDirectory: false },
					{ path: '/other-project/two.ts', isDirectory: false },
				],
				mockLabelService,
			);
			disposables.add(contribution);
			const ref = createRefWithWorkingDir('/unused', URI.file('/my-project'));

			assert.strictEqual(contribution.getPreConfirmAction(ref), undefined);
		});

		test('allow folders in session approves every selected folder', async () => {
			const paths = [
				{ path: '/external/one/file.ts', isDirectory: false },
				{ path: '/external/two/file.ts', isDirectory: false },
			];
			const contribution = new ChatExternalPathConfirmationContribution(() => paths, mockLabelService);
			disposables.add(contribution);
			const ref = createRef('/unused');

			const actions = contribution.getPreConfirmActions(ref);
			await actions[0].select();

			assert.deepStrictEqual({
				label: actions[0].label,
				selectedFiles: contribution.getPreConfirmAction(ref),
			}, {
				label: 'Allow these folders in this session',
				selectedFiles: { type: ToolConfirmKind.LmServicePerTool, scope: 'session' },
			});
		});

		test('workingDirectory takes precedence over workspace allowlist', () => {
			// Even if workspace allowlist would approve it, workingDirectory is checked exclusively
			const contribution = createContribution();
			const ref = createRefWithWorkingDir('/my-project/file.ts', URI.file('/my-project'));
			const result = contribution.getPreConfirmAction(ref);
			assert.deepStrictEqual(result, { type: ToolConfirmKind.ConfirmationNotNeeded });
		});

		test('workspace-allowed file is not approved when workingDirectory excludes it', () => {
			// The file is NOT in the workingDirectory, so it should not be approved
			// even though the workspace allowlist is not checked when workingDirectory is set
			const contribution = createContribution();
			const ref = createRefWithWorkingDir('/workspace/file.ts', URI.file('/different-dir'));
			assert.strictEqual(contribution.getPreConfirmAction(ref), undefined);
		});
	});
});
