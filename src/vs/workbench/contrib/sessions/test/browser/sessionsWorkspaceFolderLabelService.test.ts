/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { observableValue } from '../../../../../base/common/observable.js';
import { basename, extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, WorkbenchMode, WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsWorkspaceFolderLabelService } from '../../browser/sessionsWorkspaceFolderLabelService.js';
import { focusedSessionHostServiceOf, TestShown } from './sessionHostTestUtils.js';

function windowOf(mode: WorkbenchMode): IWorkspaceContextService {
	return new class extends mock<IWorkspaceContextService>() { override getWorkbenchMode() { return mode; } };
}

suite('Sessions - Workspace Folder Label Service', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses repository identity for plain and verbose worktree labels', () => {
		const repository = URI.file('/repos/vscode-tools');
		const workingDirectory = URI.file('/worktrees/add-sandeep-to-readme-26eb9789');
		const session = new class extends mock<ISession>() {
			override readonly workspace = observableValue(this, {
				uri: repository,
				label: 'vscode-tools',
				icon: { id: 'folder' },
				folders: [{
					root: repository,
					workingDirectory,
					name: 'microsoft/vscode-tools',
					description: undefined,
					gitRepository: {
						uri: repository,
						workTreeUri: workingDirectory,
						branchName: 'add-sandeep-to-readme-26eb9789',
						baseBranchName: undefined,
						gitHubInfo: observableValue(this, undefined),
					}
				}],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			});
		};
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = observableValue<TestShown | undefined>(this, {
				session: new class extends mock<ISession>() {
					override readonly workspace = session.workspace;
				},
				chat: new class extends mock<IChat>() {
					override readonly workspace = session.workspace;
				},
			});
		};
		const uriIdentityService = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUri;
		};
		const labelService = new class extends mock<ILabelService>() {
			override getUriBasenameLabel(resource: URI): string {
				return basename(resource);
			}
		};
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessions(): ISession[] {
				return [session];
			}
		};
		const service = new SessionsWorkspaceFolderLabelService(focusedSessionHostServiceOf(sessionsService.activeSession), sessionsManagementService, uriIdentityService, labelService, windowOf(WorkbenchMode.Agents));
		const workspaceFolder = new WorkspaceFolder({ uri: workingDirectory, name: 'vscode-tools (add-sandeep-to-readme-26eb9789)', index: 0 });

		assert.deepStrictEqual({
			plain: service.getWorkspaceFolderLabel(workspaceFolder),
			verbose: service.getWorkspaceFolderLabel(workspaceFolder, true),
		}, {
			plain: 'microsoft/vscode-tools',
			verbose: 'microsoft/vscode-tools (add-sandeep-to-readme-26eb9789)',
		});
	});

	test('falls back to a managed session when the active session does not own the folder', () => {
		const repository = URI.file('/repos/vscode-tools');
		const workingDirectory = URI.file('/worktrees/feature');
		const session = new class extends mock<ISession>() {
			override readonly workspace = observableValue(this, {
				uri: repository,
				label: 'vscode-tools',
				icon: { id: 'folder' },
				folders: [{ root: repository, workingDirectory, name: 'vscode-tools', description: undefined }],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			});
		};
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly activeSession = observableValue<TestShown | undefined>(this, undefined);
		};
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessions(): ISession[] {
				return [session];
			}
		};
		const uriIdentityService = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUri;
		};
		const labelService = new class extends mock<ILabelService>() {
			override getUriBasenameLabel(resource: URI): string {
				return basename(resource);
			}
		};
		const service = new SessionsWorkspaceFolderLabelService(focusedSessionHostServiceOf(sessionsService.activeSession), sessionsManagementService, uriIdentityService, labelService, windowOf(WorkbenchMode.Agents));

		assert.strictEqual(service.getWorkspaceFolderLabel(new WorkspaceFolder({ uri: workingDirectory, name: 'feature', index: 0 })), 'vscode-tools');
	});

	test('labels folders only in the Agents mode', () => {
		const repository = URI.file('/repos/vscode-tools');
		const workingDirectory = URI.file('/worktrees/feature');
		const session = new class extends mock<ISession>() {
			override readonly workspace = observableValue(this, {
				uri: repository,
				label: 'vscode-tools',
				icon: { id: 'folder' },
				folders: [{ root: repository, workingDirectory, name: 'vscode-tools', description: undefined }],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			});
		};
		const activeSession = observableValue<TestShown | undefined>('activeSession', undefined);
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override getSessions(): ISession[] {
				return [session];
			}
		};
		const uriIdentityService = new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUri;
		};
		const labelService = new class extends mock<ILabelService>() {
			override getUriBasenameLabel(resource: URI): string {
				return basename(resource);
			}
		};
		const labelIn = (mode: WorkbenchMode) => new SessionsWorkspaceFolderLabelService(focusedSessionHostServiceOf(activeSession), sessionsManagementService, uriIdentityService, labelService, windowOf(mode))
			.getWorkspaceFolderLabel(new WorkspaceFolder({ uri: workingDirectory, name: 'feature', index: 0 }));

		assert.deepStrictEqual({ editor: labelIn(WorkbenchMode.Editor), agents: labelIn(WorkbenchMode.Agents) }, { editor: undefined, agents: 'vscode-tools' });
	});
	test('labels a folder in its root by its directory and a worktree by its repository', () => {
		const folders: Record<string, { root: URI; workingDirectory: URI }> = {
			plain: { root: URI.file('/work/vscode2'), workingDirectory: URI.file('/work/vscode2') },
			worktree: { root: URI.file('/work/vscode'), workingDirectory: URI.file('/work/vscode.worktrees/fix-the-bug') },
			// The host reports a session in a subfolder of its repository like a worktree
			subfolder: { root: URI.file('/work/vscode'), workingDirectory: URI.file('/work/vscode/packages/foo') },
			trailingSlash: { root: URI.file('/work/vscode2/'), workingDirectory: URI.file('/work/vscode2') },
			fileSystemRoot: { root: URI.file('/'), workingDirectory: URI.file('/') },
			driveRoot: { root: URI.parse('file:///c%3A/'), workingDirectory: URI.parse('file:///c%3A/') },
		};
		const sessions = Object.values(folders).map(folder => new class extends mock<ISession>() {
			override readonly workspace = observableValue(this, {
				uri: folder.root,
				label: 'vscode',
				icon: { id: 'folder' },
				folders: [{ ...folder, name: 'vscode', description: undefined, gitRepository: { uri: folder.root, workTreeUri: folder.workingDirectory, branchName: 'fix-the-bug', baseBranchName: undefined, gitHubInfo: observableValue(this, undefined) } }],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			});
		});
		const service = new SessionsWorkspaceFolderLabelService(
			focusedSessionHostServiceOf(observableValue<TestShown | undefined>('activeSession', undefined)),
			new class extends mock<ISessionsManagementService>() { override getSessions(): ISession[] { return sessions; } },
			new class extends mock<IUriIdentityService>() { override readonly extUri = extUri; },
			new class extends mock<ILabelService>() { override getUriBasenameLabel(resource: URI): string { return basename(resource); } },
			windowOf(WorkbenchMode.Agents));

		const labels: Record<string, [string | undefined, string | undefined]> = {};
		for (const [name, folder] of Object.entries(folders)) {
			const workspaceFolder = new WorkspaceFolder({ uri: folder.workingDirectory, name: 'mounted', index: 0 });
			labels[name] = [service.getWorkspaceFolderLabel(workspaceFolder), service.getWorkspaceFolderLabel(workspaceFolder, true)];
		}

		assert.deepStrictEqual(labels, {
			plain: ['vscode2', 'vscode2'],
			worktree: ['vscode', 'vscode (fix-the-bug)'],
			subfolder: ['foo', 'foo'],
			trailingSlash: ['vscode2', 'vscode2'],
			fileSystemRoot: ['/', '/'],
			driveRoot: ['c:', 'c:'],
		});
	});
});
