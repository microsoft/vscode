/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { TypeScriptServiceConfiguration } from '../configuration/configuration';
import { setImmediate } from '../utils/async';
import { Disposable } from '../utils/dispose';


const useWorkspaceNodeStorageKey = 'typescript.useWorkspaceNode';
const lastKnownWorkspaceNodeStorageKey = 'typescript.lastKnownWorkspaceNode';
type UseWorkspaceNodeState = undefined | boolean;
type LastKnownWorkspaceNodeState = undefined | string;

interface NodePickItem extends vscode.QuickPickItem {
	run(): Promise<void>;
}

export class NodeVersionManager extends Disposable {
	private _currentVersion: string | undefined;

	public constructor(
		private configuration: TypeScriptServiceConfiguration,
		private readonly workspaceState: vscode.Memento
	) {
		super();

		this._currentVersion = this.configuration.globalNodePath || undefined;
		if (vscode.workspace.isTrusted) {
			const workspaceVersion = this.configuration.localNodePath;
			if (workspaceVersion) {
				const useWorkspaceNode = this.canUseWorkspaceNode(workspaceVersion);
				if (useWorkspaceNode === undefined) {
					setImmediate(() => {
						this.promptAndSetWorkspaceNode();
					});
				}
				else if (useWorkspaceNode) {
					this._currentVersion = workspaceVersion;
				}
			}
		}
		else {
			this._disposables.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
				const workspaceVersion = this.configuration.localNodePath;
				if (workspaceVersion) {
					const useWorkspaceNode = this.canUseWorkspaceNode(workspaceVersion);
					if (useWorkspaceNode === undefined) {
						setImmediate(() => {
							this.promptAndSetWorkspaceNode();
						});
					}
					else if (useWorkspaceNode) {
						this.updateActiveVersion(workspaceVersion);
					}
				}
			}));
		}
	}

	private readonly _onDidPickNewVersion = this._register(new vscode.EventEmitter<void>());
	public readonly onDidPickNewVersion = this._onDidPickNewVersion.event;

	public get currentVersion(): string | undefined {
		return this._currentVersion;
	}

	public async updateConfiguration(nextConfiguration: TypeScriptServiceConfiguration) {
		const oldConfiguration = this.configuration;
		this.configuration = nextConfiguration;
		if (oldConfiguration.globalNodePath !== nextConfiguration.globalNodePath
			|| oldConfiguration.localNodePath !== nextConfiguration.localNodePath) {
			await this.computeNewVersion();
		}
	}

	private async computeNewVersion() {
		let version = this.configuration.globalNodePath || undefined;
		const workspaceVersion = this.configuration.localNodePath;
		if (vscode.workspace.isTrusted && workspaceVersion) {
			const useWorkspaceNode = this.canUseWorkspaceNode(workspaceVersion);
			if (useWorkspaceNode === undefined) {
				version = await this.promptUseWorkspaceNode() || version;
			}
			else if (useWorkspaceNode) {
				version = workspaceVersion;
			}
		}
		this.updateActiveVersion(version);
	}

	private async promptUseWorkspaceNode(): Promise<string | undefined> {
		const workspaceVersion = this.configuration.localNodePath;
		if (workspaceVersion === null) {
			throw new Error('Could not prompt to use workspace Node installation because no workspace Node installation is specified');
		}

		const allow = vscode.l10n.t("Yes");
		const disallow = vscode.l10n.t("No");
		const dismiss = vscode.l10n.t("Not now");

		const result = await vscode.window.showInformationMessage(vscode.l10n.t("This workspace wants to use the Node installation at '{0}' to run TS Server. Would you like to use it?", workspaceVersion),
			{ notificationId: 'typescript.workspaceNode' },
			allow,
			disallow,
			dismiss,
		);

		let version = undefined;
		switch (result) {
			case allow:
				await this.setUseWorkspaceNodeState(true, workspaceVersion);
				version = workspaceVersion;
				break;
			case disallow:
				await this.setUseWorkspaceNodeState(false, workspaceVersion);
				break;
			case dismiss:
				await this.setUseWorkspaceNodeState(undefined, workspaceVersion);
				break;
		}
		return version;
	}

	private async promptAndSetWorkspaceNode(): Promise<void> {
		const version = await this.promptUseWorkspaceNode();
		if (version !== undefined) {
			this.updateActiveVersion(version);
		}
	}

	public async promptUserForNodeVersion(): Promise<void> {
		const workspaceVersion = this.configuration.localNodePath;
		const globalVersion = this.configuration.globalNodePath;

		const items: NodePickItem[] = [];

		// 1. Built-in Node (default)
		const isBuiltInActive = !this.currentVersion;
		items.push({
			label: (isBuiltInActive ? '• ' : '') + vscode.l10n.t("Use Built-in Node"),
			description: vscode.l10n.t("Bundled with VS Code"),
			detail: vscode.l10n.t("Run TS Server using the default Node.js installation bundled with VS Code"),
			run: async () => {
				if (workspaceVersion) {
					await this.setUseWorkspaceNodeState(false, workspaceVersion);
				}
				this.updateActiveVersion(globalVersion || undefined);
			}
		});

		// 2. Workspace Node (if configured)
		if (workspaceVersion) {
			const isWorkspaceActive = this.currentVersion === workspaceVersion;
			items.push({
				label: (isWorkspaceActive ? '• ' : '') + vscode.l10n.t("Use Workspace Node"),
				description: workspaceVersion,
				detail: vscode.l10n.t("Defined by 'typescript.tsserver.nodePath' in workspace settings"),
				run: async () => {
					if (!vscode.workspace.isTrusted) {
						vscode.window.showWarningMessage(vscode.l10n.t("The workspace must be trusted to use the workspace Node installation."));
						return;
					}
					await this.setUseWorkspaceNodeState(true, workspaceVersion);
					this.updateActiveVersion(workspaceVersion);
				}
			});
		}

		// 3. User Setting Node (if configured and different from local)
		if (globalVersion && globalVersion !== workspaceVersion) {
			const isGlobalActive = this.currentVersion === globalVersion;
			items.push({
				label: (isGlobalActive ? '• ' : '') + vscode.l10n.t("Use User Setting Node"),
				description: globalVersion,
				detail: vscode.l10n.t("Defined by 'typescript.tsserver.nodePath' in user settings"),
				run: async () => {
					if (workspaceVersion) {
						await this.setUseWorkspaceNodeState(false, workspaceVersion);
					}
					this.updateActiveVersion(globalVersion);
				}
			});
		}

		// 4. Configure in settings action
		items.push(
			{
				kind: vscode.QuickPickItemKind.Separator,
				label: '',
				run: async () => { /* noop */ },
			},
			{
				label: vscode.l10n.t("Configure 'typescript.tsserver.nodePath' in Settings..."),
				run: async () => {
					await vscode.commands.executeCommand('workbench.action.openSettings', 'typescript.tsserver.nodePath');
				}
			}
		);

		const selected = await vscode.window.showQuickPick<NodePickItem>(items, {
			placeHolder: vscode.l10n.t("Select the Node.js version used for TS Server"),
		});

		return selected?.run();
	}

	private updateActiveVersion(pickedVersion: string | undefined): void {
		const oldVersion = this.currentVersion;
		this._currentVersion = pickedVersion;
		if (oldVersion !== pickedVersion) {
			this._onDidPickNewVersion.fire();
		}
	}

	private canUseWorkspaceNode(nodeVersion: string): boolean | undefined {
		const lastKnownWorkspaceNode = this.workspaceState.get<LastKnownWorkspaceNodeState>(lastKnownWorkspaceNodeStorageKey);
		if (lastKnownWorkspaceNode === nodeVersion) {
			return this.workspaceState.get<UseWorkspaceNodeState>(useWorkspaceNodeStorageKey);
		}
		return undefined;
	}

	private async setUseWorkspaceNodeState(allow: boolean | undefined, nodeVersion: string) {
		await this.workspaceState.update(lastKnownWorkspaceNodeStorageKey, nodeVersion);
		await this.workspaceState.update(useWorkspaceNodeStorageKey, allow);
	}
}
