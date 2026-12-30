/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The CloudForge side panel (activity bar): Project Status, Terraform State and Cloud
// Connections views, plus the Project Status tab. Everything shown comes from redacted Rust
// summaries (`summarizeState`, `listCloudConnections`, `checkCloudSignIn`); keys typed here go
// straight to the service, which protects them for the Windows user and never returns them.

import { randomBytes } from 'node:crypto';
import {
	commands, Diagnostic, DiagnosticSeverity, env, EventEmitter, l10n, languages, Range, ProgressLocation, QuickPickItemKind, ThemeColor, ThemeIcon, TreeItem, TreeItemCollapsibleState, Uri, ViewColumn, window, workspace,
	type Disposable, type Event, type ExtensionContext, type TreeDataProvider, type WebviewPanel,
} from 'vscode';
import {
	aliasProviderBlock, bindingForAccount, buildCloudAccountsHtml, canOpenFinding, credentialProblems, CREDENTIAL_IGNORE_RULES, describeCredentialCheck, parseCredentialCheck, buildStatusHtml, CLI_INSTALL_URLS, cloudAccountPickItems, CLOUD_PROVIDERS, declaredAliases, describeConnection, describeSignInCheck,
	parseCloudAccountList, parseCloudAccountsMessage, parseCloudConnections, parseProjectSecrets, parseSignInCheck, parseStateSummary, parseStatusPageMessage,
	PROJECT_SECRET_TYPES, PROJECT_SECRET_VAR_NAME, PROVIDER_ALIAS, providerLabel, providersInUse, secretTypeLabel, SIGN_IN_COMMANDS, signInLabel, stateDrift, TERRAFORM_PROVIDER,
	type CloudAccount, type CloudAccountList, type CloudAccountsMessage, type CloudConnection, type CloudProvider, type CredentialCheck, type ProjectArchitectureStatus, type ProjectSecretMeta, type ProjectSecretType, type SignInCheck, type StateSummary,
} from './model';
import { shouldReloadStale, staleReloadKey, staleUserMessage } from '../canvas/staleRefresh';

type ServiceResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string } };

export interface SidePanelGraphNode {
	readonly id: string;
	readonly kind: string;
	readonly resourceType: string | null;
	readonly name: string;
}

export interface SidePanelGraph {
	readonly workspaceId: string;
	readonly architectureId: string;
	readonly sourceRevision: string;
	readonly nodes: readonly SidePanelGraphNode[];
	readonly diagnostics: readonly { readonly severity: string }[];
}

export interface SidePanelHost {
	callService<T>(method: string, params: Record<string, unknown>): Promise<ServiceResult<T>>;
	getGraph(): SidePanelGraph | undefined;
	readonly onDidChangeGraph: Event<unknown>;
	/** The open canvas's own checks for an architecture, counted with the service diagnostics as the canvas does. */
	canvasChecks?(architectureId: string): { readonly errors: number; readonly warnings: number } | undefined;
	readonly onDidChangeCanvasChecks?: Event<void>;
	architectureName(): string | undefined;
	projectName(): string | undefined;
	projectArchitectures(): readonly { readonly architectureId: string; readonly displayName: string }[];
	/** Workspace of the open project when no architecture graph is loaded yet. */
	projectWorkspaceId(): string | undefined;
	readonly onDidChangeProject: Event<void>;
	openNodeSource(graph: SidePanelGraph, nodeId: string): Promise<unknown>;
	/** Reloads the open architecture after the files moved. Does not replace canvas undo. */
	reloadArchitecture?(workspaceId: string, architectureId: string): Promise<void>;
	/** The cloud service icon for a Terraform resource type, when its catalogue has loaded. */
	resourceIcon?(resourceType: string): Uri | undefined;
	readonly onDidChangeResourceIcons?: Event<void>;
	/** Notifies the extension host when cloud connections or sign-in state change so session caches invalidate. */
	onCloudConnectionsChanged?(provider?: CloudProvider): void;
	/** Pushes a completed SignInCheck to the extension host so the Status Bar & Bottom Panel stay in sync. */
	onSignInChecked?(provider: CloudProvider, check: SignInCheck): void;
	/** Opens an opt-in Guarded Cloud CLI terminal verified by Rust `prepareCloudTerminal`. */
	openCloudTerminal?(provider: CloudProvider, intent: 'shell' | 'signIn', overrideCommand?: string): Promise<void>;
}

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function nodeAddress(node: SidePanelGraphNode): string | undefined {
	if (!node.resourceType) {
		return node.kind === 'module' ? `module.${node.name}` : undefined;
	}
	return node.kind === 'data' ? `data.${node.resourceType}.${node.name}` : `${node.resourceType}.${node.name}`;
}

function countSeverity(graph: SidePanelGraph | undefined, severity: 'error' | 'warning', host?: Pick<SidePanelHost, 'canvasChecks'>): number {
	if (!graph) {
		return 0;
	}
	const canvas = host?.canvasChecks?.(graph.architectureId);
	return graph.diagnostics.filter(item => item.severity.toLowerCase().startsWith(severity === 'error' ? 'error' : 'warn')).length
		+ (severity === 'error' ? canvas?.errors ?? 0 : canvas?.warnings ?? 0);
}

/** The loaded summaries for the active workspace and architecture. */
class SidePanelData implements Disposable {
	private readonly changeEmitter = new EventEmitter<void>();
	readonly onDidChange = this.changeEmitter.event;
	state: StateSummary | undefined;
	stateError: string | undefined;
	connections: CloudConnection[] | undefined;
	projectSecrets: ProjectSecretMeta[] | undefined;
	/** The last sign-in check per provider, kept for this window and this project only. */
	readonly signInChecks: Partial<Record<CloudProvider, SignInCheck>> = {};
	/** The last sign-in check per provider alias link, keyed `provider:alias`. */
	readonly aliasChecks: Record<string, SignInCheck> = {};
	/** Checks running now, keyed `provider` or `provider:alias`. */
	readonly checking = new Map<string, symbol>();
	private connectionRevision = 0;
	private loading: Promise<void> | undefined;
	private again = false;
	private loadedWorkspaceId: string | undefined;
	/** Revision already reloaded after a stale state summary. */
	private staleReloadKey: string | undefined;

	constructor(private readonly host: SidePanelHost) { }

	clearArchitectureState(): void {
		this.state = undefined;
		this.stateError = undefined;
	}

	workspaceId(): string | undefined {
		return this.host.getGraph()?.workspaceId ?? this.host.projectWorkspaceId();
	}

	refresh(): Promise<void> {
		if (this.loading) {
			this.again = true;
			return this.loading;
		}
		this.loading = this.load().finally(() => {
			this.loading = undefined;
			if (this.again) {
				this.again = false;
				void this.refresh();
			}
		});
		return this.loading;
	}

	/** `changed` is the provider (and alias) whose link or key was just changed: its last check no longer applies. */
	setConnections(value: unknown, changed?: CloudProvider, alias?: string): void {
		this.connectionRevision++;
		this.connections = parseCloudConnections(value);
		if (changed) { this.checking.delete(alias ? changed + ':' + alias : changed); }
		if (changed && alias) {
			delete this.aliasChecks[`${changed}:${alias}`];
		} else if (changed) {
			delete this.signInChecks[changed];
		}
		if (!alias) { this.host.onCloudConnectionsChanged?.(changed); }
		this.changeEmitter.fire();
	}

	/** Asks the service to run the provider CLI's read-only identity command and compare it with the link (or an alias's link). */
	async checkSignIn(provider: CloudProvider, alias = ''): Promise<{ readonly ok: true; readonly check: SignInCheck } | { readonly ok: false; readonly error: string }> {
		const workspaceId = this.workspaceId();
		if (!workspaceId) {
			return { ok: false, error: 'INVALID_STATE' };
		}
		const key = alias ? `${provider}:${alias}` : provider;
		const request = Symbol();
		this.checking.set(key, request);
		this.changeEmitter.fire();
		try {
			const result = await this.host.callService<unknown>('checkCloudSignIn', { workspaceId, provider, ...(alias ? { alias } : {}) });
			if (this.checking.get(key) !== request || this.workspaceId() !== workspaceId) {
				return { ok: false, error: 'INVALID_STATE' };
			}
			const check = result.ok ? parseSignInCheck(result.value, provider) : undefined;
			if (check) {
				if (alias) {
					this.aliasChecks[key] = check;
				} else {
					this.signInChecks[provider] = check;
					// Only a different account invalidates live lists. A successful check of the linked account must not.
					if (check.status === 'mismatch') { this.host.onCloudConnectionsChanged?.(provider); }
					this.host.onSignInChecked?.(provider, check);
				}
			}
			return check ? { ok: true, check } : { ok: false, error: result.ok ? 'UNREADABLE' : result.error.code };
		} finally {
			if (this.checking.get(key) === request) { this.checking.delete(key); }
			this.changeEmitter.fire();
		}
	}

	async refreshProjectSecrets(workspaceId: string): Promise<void> {
		if (this.workspaceId() !== workspaceId) { return; }
		const result = await this.host.callService<unknown>('listProjectSecrets', { workspaceId });
		if (this.workspaceId() !== workspaceId) { return; }
		this.projectSecrets = result.ok ? parseProjectSecrets(result.value) : undefined;
		this.changeEmitter.fire();
	}

	syncWorkspace(): void {
		const workspaceId = this.workspaceId();
		if (workspaceId !== this.loadedWorkspaceId) {
			this.loadedWorkspaceId = workspaceId;
			this.connectionRevision++;
			this.connections = undefined;
			this.projectSecrets = undefined;
			this.checking.clear();
			this.clearArchitectureState();
			for (const provider of CLOUD_PROVIDERS) {
				delete this.signInChecks[provider];
			}
			for (const key of Object.keys(this.aliasChecks)) {
				delete this.aliasChecks[key];
			}
			this.changeEmitter.fire();
		}
	}

	private async load(): Promise<void> {
		this.syncWorkspace();
		const graph = this.host.getGraph();
		const workspaceId = this.workspaceId();
		const revision = this.connectionRevision;
		this.state = undefined;
		this.stateError = undefined;
		// Fetch state summary, cloud connections, and project secret metadata concurrently to avoid a serial IPC waterfall.
		const [stateResult, connResult, secretsResult] = await Promise.all([
			graph
				? this.host.callService<unknown>('summarizeState', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
				})
				: Promise.resolve(undefined),
			workspaceId
				? this.host.callService<unknown>('listCloudConnections', { workspaceId })
				: Promise.resolve(undefined),
			workspaceId
				? this.host.callService<unknown>('listProjectSecrets', { workspaceId })
				: Promise.resolve(undefined),
		]);
		const current = this.host.getGraph();
		if (stateResult && graph && current?.workspaceId === graph.workspaceId && current.architectureId === graph.architectureId && current.sourceRevision === graph.sourceRevision) {
			if (stateResult.ok) {
				this.state = parseStateSummary(stateResult.value);
				this.stateError = this.state ? undefined : l10n.t('The state summary was not readable.');
			} else if (stateResult.error.code === 'STALE_SOURCE') {
				const reload = shouldReloadStale(this.staleReloadKey, graph.workspaceId, graph.architectureId, graph.sourceRevision);
				if (reload) {
					this.staleReloadKey = staleReloadKey(graph.workspaceId, graph.architectureId, graph.sourceRevision);
					await this.host.reloadArchitecture?.(graph.workspaceId, graph.architectureId);
				}
				this.stateError = l10n.t(staleUserMessage(reload));
			} else {
				this.stateError = l10n.t('The state summary is not available ({0}).', stateResult.error.code);
			}
		}
		if (this.workspaceId() === workspaceId && revision === this.connectionRevision) {
			this.connections = connResult?.ok ? parseCloudConnections(connResult.value) : undefined;
		}
		if (this.workspaceId() === workspaceId) {
			this.projectSecrets = secretsResult?.ok ? parseProjectSecrets(secretsResult.value) : undefined;
		}
		this.changeEmitter.fire();
	}

	dispose(): void {
		this.changeEmitter.dispose();
	}
}

interface PanelNode {
	readonly id: string;
	readonly item: TreeItem;
	readonly children?: () => PanelNode[];
}

function leaf(id: string, label: string, options: { description?: string; icon?: string; iconUri?: Uri | { readonly light: Uri; readonly dark: Uri }; color?: string; tooltip?: string; command?: TreeItem['command']; contextValue?: string; children?: () => PanelNode[] } = {}): PanelNode {
	const item = new TreeItem(label, TreeItemCollapsibleState.None);
	item.id = id;
	item.description = options.description;
	item.tooltip = options.tooltip ?? (options.description ? `${label} · ${options.description}` : label);
	if (options.iconUri) {
		item.iconPath = options.iconUri;
	} else if (options.icon) {
		item.iconPath = new ThemeIcon(options.icon, options.color ? new ThemeColor(options.color) : undefined);
	}
	item.command = options.command;
	item.contextValue = options.contextValue;
	if (options.children) {
		item.collapsibleState = TreeItemCollapsibleState.Expanded;
		return { id, item, children: options.children };
	}
	return { id, item };
}

function group(id: string, label: string, children: () => PanelNode[], options: { description?: string; icon?: string; expanded?: boolean } = {}): PanelNode {
	const item = new TreeItem(label, options.expanded === false ? TreeItemCollapsibleState.Collapsed : TreeItemCollapsibleState.Expanded);
	item.id = id;
	item.description = options.description;
	if (options.icon) {
		item.iconPath = new ThemeIcon(options.icon);
	}
	return { id, item, children };
}

class PanelTree implements TreeDataProvider<PanelNode>, Disposable {
	private readonly changeEmitter = new EventEmitter<PanelNode | undefined>();
	readonly onDidChangeTreeData = this.changeEmitter.event;
	private readonly subscription: Disposable;

	constructor(data: SidePanelData, private readonly roots: () => PanelNode[]) {
		this.subscription = data.onDidChange(() => this.changeEmitter.fire(undefined));
	}

	/** Redraws the rows without reloading anything (for example once resource icons have loaded). */
	redraw(): void {
		this.changeEmitter.fire(undefined);
	}

	getTreeItem(node: PanelNode): TreeItem {
		return node.item;
	}

	getChildren(node?: PanelNode): PanelNode[] {
		return node ? node.children?.() ?? [] : this.roots();
	}

	dispose(): void {
		this.subscription.dispose();
		this.changeEmitter.dispose();
	}
}


/** Commands a person can run in a terminal to sign in; they are typed but never run for them. */
function signInCommand(connection: CloudConnection | undefined, check: SignInCheck): string | undefined {
	if (!connection || check.status === 'ok' || check.status === 'cliMissing' || check.status === 'timedOut') {
		return undefined;
	}
	const binding = connection.binding ?? {};
	switch (connection.provider) {
		case 'azure':
			return check.status === 'mismatch' || check.status === 'noAccess' ? 'az account list --output table' : 'az login';
		case 'aws':
			return check.status === 'expired' ? `aws sso login --profile ${binding.profile ?? 'default'}` : `aws configure --profile ${binding.profile ?? 'default'}`;
		default:
			return check.status === 'mismatch' && binding.projectId ? `gcloud config set project ${binding.projectId}` : 'gcloud auth login';
	}
}

export function activateSidePanel(context: ExtensionContext, host: SidePanelHost): void {
	const data = new SidePanelData(host);
	let statusPanel: WebviewPanel | undefined;
	let accountsPanel: WebviewPanel | undefined;
	let diagnosticsWorkspace: string | undefined;
	const lastDiagnostics = new Map<string, NonNullable<ProjectArchitectureStatus['diagnostics']>>();
	const projectArchitectures = (): ProjectArchitectureStatus[] => {
		const workspaceId = host.projectWorkspaceId();
		if (diagnosticsWorkspace !== workspaceId) {
			diagnosticsWorkspace = workspaceId;
			lastDiagnostics.clear();
		}
		const graph = host.getGraph();
		if (graph && graph.workspaceId === workspaceId) {
			lastDiagnostics.set(graph.architectureId, { errors: countSeverity(graph, 'error', host), warnings: countSeverity(graph, 'warning', host) });
		}
		return host.projectArchitectures().map(item => ({
			architectureId: item.architectureId,
			name: item.displayName,
			active: graph?.workspaceId === workspaceId && graph?.architectureId === item.architectureId,
			diagnostics: lastDiagnostics.get(item.architectureId),
		}));
	};
	// Provider marks (Devicon, MIT; see studio/NOTICES.md). AWS has a white wordmark for dark themes.
	const logoRoot = Uri.joinPath(context.extensionUri, 'resources', 'cloud');
	const logoFile = (file: string) => Uri.joinPath(logoRoot, file);
	const providerLogo = (provider: CloudProvider) => provider === 'aws'
		? { light: logoFile('aws.svg'), dark: logoFile('aws-dark.svg') }
		: { light: logoFile(provider + '.svg'), dark: logoFile(provider + '.svg') };
	/** What the Cloud Accounts page shows: kept while the window is open. */
	let accountsWorkspace = data.workspaceId();
	let accountsViewId = 0;
	const accounts = {
		provider: 'azure' as CloudProvider,
		target: '',
		lists: {} as Partial<Record<CloudProvider, CloudAccountList | 'loading'>>,
		declared: undefined as Record<CloudProvider, string[]> | undefined,
		pending: { azure: [], aws: [], google: [] } as Record<CloudProvider, string[]>,
		/** The open architecture's credential check, keyed so a result for another architecture is dropped. */
		credentials: undefined as CredentialCheck | 'checking' | 'failed' | undefined,
		credentialsFor: '',
	};

	const statusRoots = (): PanelNode[] => {
		const graph = host.getGraph();
		const nodes: PanelNode[] = [
			leaf('status.open', l10n.t('Open Project Status'), { icon: 'dashboard', command: { command: 'cloudforge.openProjectStatus', title: l10n.t('Open Project Status') } }),
		];
		const project = host.projectName();
		if (project) {
			const architectures = projectArchitectures();
			nodes.push(group('status.project', project, () => architectures.map(row => {
				const errors = row.diagnostics?.errors ?? 0;
				const warnings = row.diagnostics?.warnings ?? 0;
				const icon = errors > 0 ? 'circle-filled' : warnings > 0 ? 'warning' : row.active ? 'record' : 'type-hierarchy';
				const color = errors > 0 ? 'problemsErrorIcon.foreground' : warnings > 0 ? 'problemsWarningIcon.foreground' : row.active ? 'charts.purple' : undefined;
				const description = row.active
					? (errors > 0 || warnings > 0
						? l10n.t('Active · {0} errors · {1} warnings', errors, warnings)
						: l10n.t('Active'))
					: row.diagnostics
						? l10n.t('Last read · {0} errors · {1} warnings', errors, warnings)
						: l10n.t('Diagnostics pending');
				return leaf(`status.project.${row.architectureId}`, row.name, {
					icon,
					color,
					description,
					command: { command: 'cloudforge.openArchitectureCanvas', title: l10n.t('Open Architecture Canvas'), arguments: [row.architectureId] },
				});
			}), { description: l10n.t('{0} architectures', architectures.length), icon: 'folder-library' }));
		}
		if (!graph) {
			nodes.push(leaf('status.none', l10n.t('No architecture open'), { icon: 'circle-slash', command: { command: 'cloudforge.openWorkspace', title: l10n.t('Open Workspace') } }));
			return nodes;
		}
		const errors = countSeverity(graph, 'error', host);
		const warnings = countSeverity(graph, 'warning', host);
		nodes.push(
			leaf('status.architecture', l10n.t('Active architecture'), { description: host.architectureName(), icon: 'type-hierarchy', command: { command: 'cloudforge.openCanvas', title: l10n.t('Open Canvas') } }),
			leaf('status.resources', l10n.t('Active resources'), { description: String(graph.nodes.filter(node => node.kind === 'resource').length), icon: 'symbol-class' }),
			leaf('status.checks', l10n.t('Active graph diagnostics'), {
				description: l10n.t('{0} errors · {1} warnings', errors, warnings),
				icon: errors ? 'error' : warnings ? 'warning' : 'pass',
				color: errors ? 'problemsErrorIcon.foreground' : warnings ? 'problemsWarningIcon.foreground' : 'testing.iconPassed',
				command: { command: 'workbench.actions.view.problems', title: l10n.t('Show Problems') },
			}),
		);
		return nodes;
	};

	const stateRoots = (): PanelNode[] => {
		const graph = host.getGraph();
		const state = data.state;
		if (!graph) {
			return [leaf('state.none', l10n.t('Open an architecture to read its state'), { icon: 'info' })];
		}
		if (!state) {
			return [leaf('state.error', data.stateError ?? l10n.t('Reading state…'), { icon: data.stateError ? 'warning' : 'loading~spin' })];
		}
		const byAddress = new Map(graph.nodes.map(node => [nodeAddress(node), node]));
		const roots: PanelNode[] = [
			leaf('state.backend', l10n.t('Backend'), {
				description: `${state.backend.type}${state.backend.declared ? '' : l10n.t(' (default)')}${state.backend.conflict ? l10n.t(' · more than one block') : ''}`,
				icon: 'server-environment',
				tooltip: state.backend.settings.length ? l10n.t('Settings (names only): {0}', state.backend.settings.join(', ')) : undefined,
			}),
		];
		if (state.initializedBackend && !state.initializedBackend.matchesConfiguration) {
			roots.push(leaf('state.init', l10n.t('Initialized backend differs'), { description: state.initializedBackend.type ?? 'local', icon: 'warning', color: 'problemsWarningIcon.foreground', tooltip: l10n.t('The backend changed since terraform init. Run init before plan.') }));
		}
		if (state.workspaces.length) {
			roots.push(group('state.workspaces', l10n.t('Workspaces'), () => state.workspaces.map(name => leaf(`state.workspace.${name}`, name, { icon: 'layers' })), { description: String(state.workspaces.length), expanded: false }));
		}
		const local = state.localState;
		if (!local.present) {
			roots.push(leaf('state.local', l10n.t('No local state file'), { icon: 'info', tooltip: l10n.t('Remote state is not read. CloudForge shows only state stored in this architecture folder.') }));
			return roots;
		}
		if (!local.readable) {
			roots.push(leaf('state.local', l10n.t('terraform.tfstate could not be read'), { icon: 'warning' }));
			return roots;
		}
		const drift = stateDrift(state, graph.nodes.map(nodeAddress).filter((address): address is string => !!address));
		roots.push(
			leaf('state.serial', l10n.t('Local state'), { description: `serial ${local.serial ?? '?'}${local.terraformVersion ? ` · Terraform ${local.terraformVersion}` : ''}`, icon: 'database' }),
			group('state.resources', l10n.t('Resources in state'), () => local.resources.map(resource => {
				const node = byAddress.get(resource.address);
				return leaf(`state.resource.${resource.address}`, resource.address, {
					description: resource.instances === 1 ? resource.provider : `${resource.instances} instances · ${resource.provider}`,
					icon: resource.mode === 'data' ? 'symbol-interface' : 'symbol-class',
					iconUri: host.resourceIcon?.(resource.type),
					command: node ? { command: 'cloudforge.revealStateResource', title: l10n.t('Open Source'), arguments: [node.id] } : undefined,
				});
			}), { description: String(local.resources.length) + (local.truncated ? '+' : '') }),
		);
		if (local.outputs.length) {
			roots.push(group('state.outputs', l10n.t('Outputs'), () => local.outputs.map(output => leaf(`state.output.${output.name}`, output.name, { icon: output.sensitive ? 'lock' : 'symbol-constant', description: output.sensitive ? l10n.t('sensitive') : undefined })), { description: String(local.outputs.length), expanded: false }));
		}
		if (drift.onlyInState.length || drift.notInState.length) {
			roots.push(group('state.drift', l10n.t('Differences from configuration'), () => [
				...drift.onlyInState.map(address => leaf(`state.drift.only.${address}`, address, { description: l10n.t('in state, removed from files'), icon: 'diff-removed' })),
				...drift.notInState.map(address => leaf(`state.drift.new.${address}`, address, { description: l10n.t('in files, not yet applied'), icon: 'diff-added' })),
			], { description: String(drift.onlyInState.length + drift.notInState.length) }));
		}
		return roots;
	};

	const connectionRoots = (): PanelNode[] => {
		if (!data.workspaceId()) {
			return [leaf('connections.none', l10n.t('Open a project to link cloud accounts'), { icon: 'info' })];
		}
		if (!data.connections) {
			return [leaf('connections.loading', l10n.t('Loading…'), { icon: 'loading~spin' })];
		}
		const used = providersInUse(host.getGraph()?.nodes.map(node => node.resourceType) ?? []);
		const purpose = leaf('connections.purpose', l10n.t('Link accounts to plan against your cloud'), {
			icon: 'info',
			tooltip: l10n.t('Linking tells CloudForge which subscription, profile or project this project deploys to, so a plan can run against your real account after a sign-in check. Sign-in stays with the Azure, AWS and Google CLIs. You do not need a link to design, save or validate Terraform.'),
			command: { command: 'cloudforge.openCloudAccounts', title: l10n.t('Open Cloud Accounts') },
		});
		const check = accounts.credentials;
		const graph = host.getGraph();
		const safety = graph && check && accounts.credentialsFor === `${graph.workspaceId}/${graph.architectureId}`
			? [leaf('connections.credentials', l10n.t('Credential check'), {
				description: check === 'checking' ? l10n.t('checking…') : check === 'failed' ? l10n.t('could not read the files') : describeCredentialCheck(check),
				icon: check === 'checking' ? 'loading~spin' : check === 'failed' || check.counts.high || check.counts.warning ? 'shield' : 'verified',
				color: check !== 'checking' && check !== 'failed' ? (check.counts.high ? 'problemsErrorIcon.foreground' : check.counts.warning ? 'problemsWarningIcon.foreground' : 'testing.iconPassed') : undefined,
				tooltip: l10n.t('Looks for secrets typed into the Terraform and .tfvars files, key files in the project folder, secret variables not marked sensitive, local state and files Git would commit. Shows where, never the value.'),
				command: { command: 'cloudforge.openCloudAccounts', title: l10n.t('Open Cloud Accounts'), arguments: ['credentials'] },
			})]
			: [];
		return [purpose, ...safety, ...data.connections.map(connection => {
			const check = connection.linked ? data.signInChecks[connection.provider] : undefined;
			const checking = data.checking.has(connection.provider);
			const state = checking ? l10n.t('checking sign-in…') : check ? signInLabel(check.status) : !connection.linked && used.includes(connection.provider) ? l10n.t('used here') : '';
			const aliasRows = () => connection.aliases.map(link => {
				const key = `${connection.provider}:${link.alias}`;
				const aliasCheck = data.aliasChecks[key];
				return leaf(`connections.${key}`, `${TERRAFORM_PROVIDER[connection.provider]}.${link.alias}`, {
					description: [describeConnection({ ...connection, linked: true, keyStored: false, binding: link.binding }), data.checking.has(key) ? l10n.t('checking sign-in…') : aliasCheck ? signInLabel(aliasCheck.status) : ''].filter(Boolean).join(' · '),
					icon: data.checking.has(key) ? 'loading~spin' : aliasCheck ? (aliasCheck.status === 'ok' ? 'pass' : 'warning') : 'symbol-reference',
					color: aliasCheck && aliasCheck.status !== 'ok' ? 'problemsWarningIcon.foreground' : aliasCheck ? 'testing.iconPassed' : undefined,
					tooltip: l10n.t('Provider alias {0}.{1}: its provider block reads its account from variables CloudForge fills when it runs a plan.', TERRAFORM_PROVIDER[connection.provider], link.alias),
					command: { command: 'cloudforge.openCloudAccounts', title: l10n.t('Open Cloud Accounts'), arguments: [connection.provider] },
				});
			});
			return leaf(`connections.${connection.provider}`, providerLabel(connection.provider), {
				description: [describeConnection(connection), state].filter(Boolean).join(' · '),
				iconUri: providerLogo(connection.provider),
				children: connection.aliases.length ? aliasRows : undefined,
				tooltip: [
					l10n.t('Sign-in: {0}{1}', connection.signIn, connection.cliFound ? '' : l10n.t(' (not found in its standard install location)')),
					connection.linked ? describeConnection(connection) : l10n.t('Not linked to this project'),
					connection.cliFound ? '' : l10n.t('Install the {0} CLI: {1}', providerLabel(connection.provider), CLI_INSTALL_URLS[connection.provider]),
					connection.keyStored ? l10n.t('A key is stored for this Windows user.') : '',
					check ? `${describeSignInCheck(check)}${check.status === 'ok' ? '' : `\n${check.detail}`}` : connection.linked ? l10n.t('Use Check Cloud Sign-In to compare your CLI sign-in with this link.') : '',
				].filter(Boolean).join('\n'),
				contextValue: `cloudforge.connection.${connection.provider}.${connection.linked ? 'linked' : 'unlinked'}${connection.keyStored ? '.key' : ''}`,
				command: { command: 'cloudforge.openCloudAccounts', title: l10n.t('Open Cloud Accounts'), arguments: [connection.provider] },
			});
		})];
	};

	/** One activity-bar entry per provider. The row opens that provider on the Cloud Accounts page. */
	const accountShortcut = (provider: CloudProvider): PanelNode[] => {
		const open = { command: 'cloudforge.openCloudAccounts', title: l10n.t('Open Cloud Accounts'), arguments: [provider] };
		if (!data.workspaceId()) {
			return [leaf(`account.${provider}.none`, l10n.t('Open a project to link {0}', providerLabel(provider)), { icon: 'info', command: open })];
		}
		if (!data.connections) {
			return [leaf(`account.${provider}.loading`, l10n.t('Loading…'), { icon: 'loading~spin' })];
		}
		const connection = data.connections.find(item => item.provider === provider);
		if (!connection) {
			return [leaf(`account.${provider}.missing`, l10n.t('{0} is not available', providerLabel(provider)), { icon: 'warning', command: open })];
		}
		const check = connection.linked ? data.signInChecks[provider] : undefined;
		const checking = data.checking.has(provider);
		const state = checking ? l10n.t('checking sign-in…') : check ? signInLabel(check.status) : '';
		return [leaf(`connections.${provider}`, providerLabel(provider), {
			description: [describeConnection(connection), state].filter(Boolean).join(' · '),
			iconUri: providerLogo(provider),
			tooltip: connection.linked
				? l10n.t('{0} is linked to this project. Open Cloud Accounts to change the link.', providerLabel(provider))
				: l10n.t('Link {0} so plans can run against your account.', providerLabel(provider)),
			contextValue: `cloudforge.connection.${provider}.${connection.linked ? 'linked' : 'unlinked'}${connection.keyStored ? '.key' : ''}`,
			command: open,
		})];
	};

	const statusTree = new PanelTree(data, statusRoots);
	const stateTree = new PanelTree(data, stateRoots);
	const connectionTree = new PanelTree(data, connectionRoots);

	const renderStatusPanel = () => {
		if (!statusPanel) {
			return;
		}
		const graph = host.getGraph();
		statusPanel.webview.html = buildStatusHtml({
			projectName: host.projectName(),
			architectures: host.projectWorkspaceId() ? projectArchitectures() : undefined,
			architectureName: graph ? host.architectureName() : undefined,
			sourceRevision: graph?.sourceRevision,
			resourceCount: graph?.nodes.filter(node => node.kind === 'resource').length ?? 0,
			errorCount: countSeverity(graph, 'error', host),
			warningCount: countSeverity(graph, 'warning', host),
			declaredAddresses: graph?.nodes.map(nodeAddress).filter((address): address is string => !!address) ?? [],
			providersInUse: providersInUse(graph?.nodes.map(node => node.resourceType) ?? []),
			state: data.state,
			stateError: data.stateError,
			connections: data.connections,
			signInChecks: data.signInChecks,
			checking: CLOUD_PROVIDERS.filter(provider => data.checking.has(provider)),
		}, randomBytes(16).toString('base64'), statusPanel.webview.cspSource);
	};

	const pickProvider = async (value: unknown): Promise<CloudProvider | undefined> => {
		const fromNode = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : value;
		const direct = typeof fromNode === 'string' ? CLOUD_PROVIDERS.find(provider => fromNode === provider || fromNode === `connections.${provider}`) : undefined;
		if (direct) {
			return direct;
		}
		const picked = await window.showQuickPick(CLOUD_PROVIDERS.map(provider => ({ label: providerLabel(provider), provider })), { title: l10n.t('Cloud provider') });
		return picked?.provider;
	};

	const ask = (title: string, prompt: string, options: { value?: string; password?: boolean; optional?: boolean; validate?: (value: string) => boolean; invalid?: string } = {}) =>
		window.showInputBox({
			title, prompt, value: options.value, password: options.password, ignoreFocusOut: true,
			validateInput: value => {
				const trimmed = value.trim();
				if (!trimmed) {
					return options.optional ? undefined : l10n.t('Required.');
				}
				return options.validate && !options.validate(trimmed) ? options.invalid ?? l10n.t('Not valid.') : undefined;
			},
		}).then(value => value?.trim());

	/**
	 * Offers what the signed-in CLI can use (Azure subscriptions, AWS profiles, Google projects) as a
	 * pick list. Returns the account, 'manual' to type the details, or undefined when cancelled.
	 */
	const pickAccount = async (workspaceId: string, provider: CloudProvider, title: string, current: Readonly<Record<string, string>>, signedInOnly = false): Promise<CloudAccount | 'manual' | undefined> => {
		const listed = await window.withProgress(
			{ location: ProgressLocation.Window, title: l10n.t('Asking {0} for your accounts…', providerLabel(provider)) },
			() => host.callService<unknown>('listCloudAccounts', { workspaceId, provider }));
		if (data.workspaceId() !== workspaceId) { return undefined; }
		const list = listed.ok ? parseCloudAccountList(listed.value, provider) : undefined;
		if (!list || list.accounts.length === 0) {
			if (signedInOnly) {
				void window.showInformationMessage(list?.status === 'cliMissing'
					? l10n.t('Install Azure CLI and sign in with az login to choose a subscription.')
					: l10n.t('No subscriptions found. Sign in with az login and try again.'));
				return undefined;
			}
			const tool = data.connections?.find(item => item.provider === provider)?.signIn ?? providerLabel(provider);
			const reason = !list || list.status === 'failed' || list.status === 'timedOut'
				? l10n.t('{0} could not list your accounts, so enter the details by hand.', tool)
				: list.status === 'cliMissing'
					? l10n.t('{0} is not installed, so enter the details by hand.', tool)
					: l10n.t('{0} has no signed-in accounts to pick from. Sign in with it to pick next time, or enter the details by hand.', tool);
			void window.showInformationMessage(reason);
			return 'manual';
		}
		type Row = { label: string; description?: string; kind?: QuickPickItemKind; account?: CloudAccount; manual?: boolean };
		const rows: Row[] = [...cloudAccountPickItems(list, current)];
		if (!signedInOnly) {
			rows.push(
				{ label: '', kind: QuickPickItemKind.Separator },
				{ label: l10n.t('$(edit) Enter details manually…'), manual: true }
			);
		}
		const picked = await window.showQuickPick(rows, {
			title,
			placeHolder: provider === 'azure' ? l10n.t('Pick the subscription this project deploys to') : provider === 'aws' ? l10n.t('Pick the AWS CLI profile') : l10n.t('Pick the Google Cloud project'),
			matchOnDescription: true,
			ignoreFocusOut: true,
		});
		return !picked ? undefined : picked.manual ? 'manual' : picked.account;
	};

	/** Links an account to the project's default configuration, or with `alias` to that provider alias (`azurerm.west`). */
	const linkConnection = async (value?: unknown, alias = '', signedInOnly = false) => {
		const workspaceId = data.workspaceId();
		if (!workspaceId) {
			void window.showInformationMessage(l10n.t('Open a CloudForge project before linking a cloud account.'));
			return;
		}
		const provider = await pickProvider(value);
		if (!provider || (alias && !PROVIDER_ALIAS.test(alias))) {
			return;
		}
		const row = data.connections?.find(connection => connection.provider === provider);
		const existing = (alias ? row?.aliases.find(link => link.alias === alias)?.binding : row?.binding) ?? {};
		const title = alias
			? l10n.t('Link {0} to {1}.{2}', providerLabel(provider), TERRAFORM_PROVIDER[provider], alias)
			: l10n.t('Link {0} to this project', providerLabel(provider));
		let binding: Record<string, string> | undefined;
		const account = await pickAccount(workspaceId, provider, title, existing, signedInOnly && provider === 'azure');
		if (!account) {
			return;
		}
		const picked = account === 'manual' ? undefined : account;
		if (provider === 'azure') {
			if (picked?.provider === 'azure') {
				binding = bindingForAccount(picked);
			} else {
				const cloud = await window.showQuickPick(['AzureCloud', 'AzureUSGovernment', 'AzureChinaCloud'], { title, placeHolder: l10n.t('Azure cloud (sign in first with az login)') });
				const tenantId = cloud && await ask(title, l10n.t('Tenant ID (from az account show)'), { validate: id => GUID.test(id), invalid: l10n.t('Enter a GUID.') });
				const subscriptionId = tenantId && await ask(title, l10n.t('Subscription ID'), { validate: id => GUID.test(id), invalid: l10n.t('Enter a GUID.') });
				if (!cloud || !tenantId || !subscriptionId) {
					return;
				}
				// An alias reads its account through provider block variables; a stored key never reaches it.
				const clientId = alias ? '' : await ask(title, l10n.t('Service principal client ID (optional; leave empty to use your Azure CLI sign-in)'), { optional: true, validate: id => GUID.test(id), invalid: l10n.t('Enter a GUID.') });
				if (clientId === undefined) {
					return;
				}
				const label = await ask(title, l10n.t('Label (optional, for example Production)'), { value: existing.label, optional: true });
				if (label === undefined) {
					return;
				}
				binding = { cloud, tenantId, subscriptionId, ...(clientId ? { clientId } : {}), ...(label ? { label } : {}) };
			}
		} else if (provider === 'aws') {
			if (picked?.provider === 'aws') {
				binding = { profile: picked.profile, ...(existing.region ? { region: existing.region } : {}), ...(existing.label ? { label: existing.label } : {}) };
			} else {
				const profile = await ask(title, l10n.t('AWS CLI profile (from aws configure or aws configure sso)'), { value: existing.profile ?? 'default', validate: name => /^[A-Za-z0-9_.-]{1,64}$/.test(name) });
				const region = profile && await ask(title, l10n.t('Default region (optional, for example eu-west-2)'), { value: existing.region, optional: true, validate: name => /^[a-z0-9-]{2,32}$/.test(name) });
				if (!profile || region === undefined) {
					return;
				}
				const label = await ask(title, l10n.t('Label (optional)'), { value: existing.label, optional: true });
				if (label === undefined) {
					return;
				}
				binding = { profile, ...(region ? { region } : {}), ...(label ? { label } : {}) };
			}
		} else {
			if (picked?.provider === 'google') {
				const label = (existing.label || picked.name?.slice(0, 128) || '').trim();
				binding = { projectId: picked.projectId, ...(existing.configuration ? { configuration: existing.configuration } : {}), ...(existing.region ? { region: existing.region } : {}), ...(label ? { label } : {}) };
			} else {
				const projectId = await ask(title, l10n.t('Google Cloud project ID (sign in first with gcloud auth application-default login)'), { value: existing.projectId, validate: id => /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id), invalid: l10n.t('Use the project ID, not its name.') });
				const configuration = projectId && await ask(title, l10n.t('gcloud configuration (optional)'), { value: existing.configuration, optional: true, validate: name => /^[A-Za-z0-9_-]{1,64}$/.test(name) });
				const region = configuration !== undefined && projectId ? await ask(title, l10n.t('Default region (optional, for example europe-west2)'), { value: existing.region, optional: true, validate: name => /^[a-z0-9-]{2,32}$/.test(name) }) : undefined;
				if (!projectId || configuration === undefined || region === undefined) {
					return;
				}
				const label = await ask(title, l10n.t('Label (optional)'), { value: existing.label, optional: true });
				if (label === undefined) {
					return;
				}
				binding = { projectId, ...(configuration ? { configuration } : {}), ...(region ? { region } : {}), ...(label ? { label } : {}) };
			}
		}
		if (workspaceId !== data.workspaceId()) { return; }
		const result = await host.callService<unknown>('setCloudConnection', { workspaceId, provider, binding, ...(alias ? { alias } : {}) });
		if (workspaceId !== data.workspaceId()) { return; }
		if (!result.ok) {
			void window.showErrorMessage(l10n.t('CloudForge could not link {0} ({1}).', providerLabel(provider), result.error.code));
			return;
		}
		data.setConnections(result.value, provider, alias);
		accounts.pending[provider] = accounts.pending[provider].filter(name => name !== alias);
		if (signedInOnly && picked?.provider === 'azure') {
			void window.showInformationMessage(l10n.t('This project now uses Azure subscription {0}.', picked.name));
			return;
		}
		if (alias || accountsPanel?.visible) {
			// The Cloud Accounts page shows the result; check the sign-in straight away (read-only).
			void data.checkSignIn(provider, alias);
			return;
		}
		const choice = await window.showInformationMessage(
			l10n.t('{0} is linked to this project. Sign-in stays with {1}.', providerLabel(provider), data.connections?.find(item => item.provider === provider)?.signIn ?? providerLabel(provider)),
			l10n.t('Check Sign-In'));
		if (choice) {
			await checkSignIn(provider);
		}
	};

	const storeKey = async (value?: unknown) => {
		const workspaceId = data.workspaceId();
		const provider = workspaceId ? await pickProvider(value) : undefined;
		if (!workspaceId || !provider) {
			return;
		}
		if (provider === 'google') {
			void window.showInformationMessage(l10n.t('Google Cloud uses gcloud sign-in (gcloud auth application-default login). This panel does not import Google keys.'));
			return;
		}
		const title = l10n.t('Store a {0} key in Windows Credential Manager', providerLabel(provider));
		let key: Record<string, string> | undefined;
		if (provider === 'azure') {
			const clientSecret = await ask(title, l10n.t('Service principal client secret. It is stored once and never shown again.'), { password: true, validate: secret => secret.length >= 8 && secret.length <= 256 });
			key = clientSecret ? { clientSecret } : undefined;
		} else {
			const accessKeyId = await ask(title, l10n.t('AWS access key ID'), { validate: id => /^(AKIA|ASIA)[A-Z0-9]{12,124}$/.test(id) });
			const secretAccessKey = accessKeyId && await ask(title, l10n.t('AWS secret access key. It is stored once and never shown again.'), { password: true, validate: secret => secret.length >= 16 && secret.length <= 128 });
			key = accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined;
		}
		if (!key) {
			return;
		}
		if (workspaceId !== data.workspaceId()) { return; }
		const result = await host.callService<unknown>('storeCloudKey', { workspaceId, provider, key });
		if (workspaceId !== data.workspaceId()) { return; }
		key = undefined;
		if (!result.ok) {
			void window.showErrorMessage(result.error.code === 'INVALID_STATE'
				? l10n.t('Link {0} to this project before storing a key.', providerLabel(provider))
				: l10n.t('The key was not stored ({0}).', result.error.code));
			return;
		}
		data.setConnections(result.value, provider);
		void window.showInformationMessage(l10n.t('The {0} key is stored in Windows Credential Manager for this project.', providerLabel(provider)));
	};

	const removeConnection = async (value?: unknown, keyOnly = false) => {
		const workspaceId = data.workspaceId();
		const provider = workspaceId ? await pickProvider(value) : undefined;
		if (!workspaceId || !provider) {
			return;
		}
		const confirm = keyOnly ? l10n.t('Delete Key') : l10n.t('Unlink');
		const choice = await window.showWarningMessage(
			keyOnly
				? l10n.t('Delete this project’s local {0} key? The account link stays. This does not revoke the cloud key.', providerLabel(provider))
				: l10n.t('Unlink the default {0} account and delete its local key? Aliases, cloud resources and CLI sign-in stay unchanged.', providerLabel(provider)),
			{ modal: true }, confirm);
		if (choice !== confirm) {
			return;
		}
		if (workspaceId !== data.workspaceId()) { return; }
		const result = await host.callService<unknown>('removeCloudConnection', { workspaceId, provider, ...(keyOnly ? { keyOnly: true } : {}) });
		if (workspaceId !== data.workspaceId()) { return; }
		if (!result.ok) {
			void window.showErrorMessage(l10n.t('CloudForge could not update the connection ({0}).', result.error.code));
			return;
		}
		data.setConnections(result.value, provider);
	};

	const checkSignIn = async (value?: unknown) => {
		if (!data.workspaceId()) {
			void window.showInformationMessage(l10n.t('Open a CloudForge project before checking a cloud sign-in.'));
			return;
		}
		const provider = await pickProvider(value);
		if (!provider || data.checking.has(provider)) {
			return;
		}
		const connection = data.connections?.find(item => item.provider === provider);
		if (connection && !connection.linked) {
			const link = l10n.t('Link {0}', providerLabel(provider));
			if (await window.showInformationMessage(l10n.t('Link {0} to this project first, so CloudForge knows which account to expect.', providerLabel(provider)), link) === link) {
				await linkConnection(provider);
			}
			return;
		}
		const result = await data.checkSignIn(provider);
		if (!result.ok) {
			void window.showErrorMessage(result.error === 'INVALID_STATE'
				? l10n.t('Link {0} to this project before checking its sign-in.', providerLabel(provider))
				: l10n.t('CloudForge could not check the {0} sign-in ({1}).', providerLabel(provider), result.error));
			return;
		}
		const check = result.check;
		const summary = `${providerLabel(provider)}: ${describeSignInCheck(check)}`;
		if (check.status === 'ok') {
			void window.showInformationMessage(summary);
			return;
		}
		const command = signInCommand(connection, check);
		const typeIt = l10n.t('Type Command in Terminal');
		const again = l10n.t('Check Again');
		const choice = await window.showWarningMessage(`${summary}. ${check.detail}`, ...(command ? [typeIt] : []), again);
		if (choice === again) {
			await checkSignIn(provider);
		} else if (choice === typeIt && command) {
			if (!workspace.isTrusted) {
				void window.showInformationMessage(l10n.t('Run this in a terminal: {0}', command));
				return;
			}
			if (!workspace.getConfiguration('cloudforge').get<boolean>('cloudTerminal.enabled', true)) {
				void window.showInformationMessage(l10n.t('CloudForge Guarded Cloud Terminals are disabled by cloudforge.cloudTerminal.enabled. Run in your own terminal: {0}', command));
				return;
			}
			if (host.openCloudTerminal) {
				await host.openCloudTerminal(provider, 'signIn', command);
				return;
			}
			// Fallback only when host terminal launcher is not wired.
			const terminal = window.terminals.find(item => item.name === 'CloudForge sign-in') ?? window.createTerminal({ name: 'CloudForge sign-in' });
			terminal.show();
			terminal.sendText(command, false);
		}
	};

	const openStatus = () => {
		if (statusPanel) {
			statusPanel.reveal();
			renderStatusPanel();
			return;
		}
		statusPanel = window.createWebviewPanel('cloudforge.projectStatus', l10n.t('Project Status'), ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [] });
		statusPanel.iconPath = new ThemeIcon('dashboard');
		statusPanel.onDidDispose(() => { statusPanel = undefined; });
		statusPanel.webview.onDidReceiveMessage(raw => {
			const message = parseStatusPageMessage(raw);
			switch (message?.type) {
				case 'openCanvas': void commands.executeCommand('cloudforge.openCanvas'); break;
				case 'openArchitecture':
					if (host.projectArchitectures().some(item => item.architectureId === message.architectureId)) {
						void commands.executeCommand('cloudforge.openArchitectureCanvas', message.architectureId);
					}
					break;
				case 'validate': void commands.executeCommand('cloudforge.validateArchitecture'); break;
				case 'refresh': void data.refresh(); break;
				case 'linkConnection': void linkConnection(message.provider); break;
				case 'storeKey': void storeKey(message.provider); break;
				case 'checkSignIn': void checkSignIn(message.provider); break;
				case 'installCli': void env.openExternal(Uri.parse(CLI_INSTALL_URLS[message.provider])); break;
				case 'openCloudAccounts': void openAccounts(message.provider); break;
			}
		});
		renderStatusPanel();
		void data.refresh();
	};

	// ---- Cloud Accounts page -------------------------------------------------------------------

	const renderAccounts = () => {
		if (!accountsPanel) {
			return;
		}
		const webview = accountsPanel.webview;
		const uri = (file: string) => webview.asWebviewUri(logoFile(file)).toString();
		const checks: Record<string, SignInCheck> = { ...data.aliasChecks };
		for (const provider of CLOUD_PROVIDERS) {
			const check = data.signInChecks[provider];
			if (check) {
				checks[provider] = check;
			}
		}
		webview.html = buildCloudAccountsHtml({
			provider: accounts.provider,
			projectName: host.projectName(),
			projectOpen: !!data.workspaceId(),
			connections: data.connections,
			usedProviders: providersInUse(host.getGraph()?.nodes.map(node => node.resourceType) ?? []),
			declaredAliases: accounts.declared,
			pendingAliases: accounts.pending,
			accounts: accounts.lists[accounts.provider],
			target: accounts.target,
			checks,
			checking: [...data.checking.keys()],
			logos: { azure: uri('azure.svg'), aws: uri('aws.svg'), awsDark: uri('aws-dark.svg'), google: uri('google.svg') },
			credentials: currentCredentials(),
			architectureName: host.architectureName(),
			projectSecrets: data.projectSecrets,
		}, randomBytes(16).toString('base64'), webview.cspSource, ++accountsViewId);
	};

	const credentialKey = () => {
		const graph = host.getGraph();
		return graph ? `${graph.workspaceId}/${graph.architectureId}` : '';
	};
	const currentCredentials = () => accounts.credentialsFor && accounts.credentialsFor === credentialKey() ? accounts.credentials : undefined;

	/**
	 * The check's findings in the Problems panel, on the architecture's own files. The core maps
	 * file names to the architecture's folder for the current revision; a stale or failed check
	 * clears the entries instead of leaving old ones behind.
	 */
	const credentialDiagnostics = languages.createDiagnosticCollection('cloudforge-credentials');
	context.subscriptions.push(credentialDiagnostics);
	let diagnosticsRun = 0;
	const publishCredentialDiagnostics = async () => {
		const run = ++diagnosticsRun;
		const graph = host.getGraph();
		const check = currentCredentials();
		if (!graph || !check || check === 'checking' || check === 'failed' || !check.findings.length || !workspace.getConfiguration('cloudforge').get<boolean>('credentialCheck.problems', true)) {
			credentialDiagnostics.clear();
			return;
		}
		const byFile = credentialProblems(check);
		const result = await commands.executeCommand<unknown>('_cloudforge.sourceFileUris', graph.workspaceId, graph.architectureId, graph.sourceRevision, [...byFile.keys()]);
		if (run !== diagnosticsRun) {
			return;
		}
		credentialDiagnostics.clear();
		const value = typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true ? (result as { value?: unknown }).value : undefined;
		if (typeof value !== 'object' || value === null) {
			return;
		}
		for (const [file, problems] of byFile) {
			const target = (value as Record<string, unknown>)[file];
			if (typeof target !== 'string' || !target.startsWith('file:')) {
				continue;
			}
			credentialDiagnostics.set(Uri.parse(target), problems.map(problem => {
				const diagnostic = new Diagnostic(new Range(problem.line, 0, problem.line, Number.MAX_SAFE_INTEGER), problem.message, problem.severity === 'warning' ? DiagnosticSeverity.Warning : DiagnosticSeverity.Information);
				diagnostic.source = l10n.t('CloudForge credential check');
				diagnostic.code = problem.code;
				return diagnostic;
			}));
		}
	};

	/** Runs the service's read-only credential check of the open architecture. */
	let credentialRun = 0;
	const loadCredentialCheck = async () => {
		const graph = host.getGraph();
		const key = credentialKey();
		const run = ++credentialRun;
		if (!graph) {
			accounts.credentials = undefined;
			accounts.credentialsFor = '';
			connectionTree.redraw();
			void publishCredentialDiagnostics();
			return;
		}
		if (accounts.credentialsFor !== key || accounts.credentials === 'failed') {
			accounts.credentials = 'checking';
			accounts.credentialsFor = key;
			connectionTree.redraw();
			renderAccounts();
		}
		const result = await host.callService<unknown>('checkCredentialSafety', { workspaceId: graph.workspaceId, architectureId: graph.architectureId });
		if (run !== credentialRun || credentialKey() !== key) {
			return;
		}
		accounts.credentials = (result.ok ? parseCredentialCheck(result.value) : undefined) ?? 'failed';
		accounts.credentialsFor = key;
		connectionTree.redraw();
		renderAccounts();
		void publishCredentialDiagnostics();
	};
	let credentialTimer: ReturnType<typeof setTimeout> | undefined;
	const scheduleCredentialCheck = () => {
		clearTimeout(credentialTimer);
		credentialTimer = setTimeout(() => void loadCredentialCheck(), 400);
	};

	const openFinding = async (index: number) => {
		const check = currentCredentials();
		const graph = host.getGraph();
		const finding = check && check !== 'checking' && check !== 'failed' ? check.findings[index] : undefined;
		if (!graph || !finding || !canOpenFinding(finding)) {
			return;
		}
		const result = await commands.executeCommand<unknown>('_cloudforge.openSourceLocation', graph.workspaceId, graph.architectureId, graph.sourceRevision, finding.file, finding.line);
		if (typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false) {
			void window.showWarningMessage(l10n.t('CloudForge could not open {0}. Check again, then try once more.', finding.file));
		}
	};

	/** The provider aliases (`azurerm.west`) the open architecture's provider blocks declare. */
	const loadDeclaredAliases = async () => {
		const graph = host.getGraph();
		if (!graph) {
			accounts.declared = undefined;
			return;
		}
		const result = await host.callService<unknown>('readResourceValues', { workspaceId: graph.workspaceId, architectureId: graph.architectureId });
		const current = host.getGraph();
		if (current?.workspaceId !== graph.workspaceId || current.architectureId !== graph.architectureId || current.sourceRevision !== graph.sourceRevision) { return; }
		const scaffold = result.ok && typeof result.value === 'object' && result.value !== null ? (result.value as { scaffold?: { providerConfigs?: unknown } }).scaffold : undefined;
		const configs = Array.isArray(scaffold?.providerConfigs) ? scaffold.providerConfigs.filter((item): item is string => typeof item === 'string').slice(0, 256) : undefined;
		accounts.declared = configs ? declaredAliases(configs) : undefined;
	};

	const loadAccountList = async (provider: CloudProvider) => {
		const workspaceId = data.workspaceId();
		if (!workspaceId || accounts.lists[provider] === 'loading') {
			return;
		}
		const lists = accounts.lists;
		lists[provider] = 'loading';
		renderAccounts();
		const result = await host.callService<unknown>('listCloudAccounts', { workspaceId, provider });
		if (lists !== accounts.lists || workspaceId !== data.workspaceId()) { return; }
		lists[provider] = (result.ok ? parseCloudAccountList(result.value, provider) : undefined) ?? { provider, status: 'failed', detail: '', accounts: [], truncated: false };
		renderAccounts();
	};

	const typeInTerminal = async (provider: CloudProvider, command: string) => {
		if (!workspace.isTrusted) {
			void window.showInformationMessage(l10n.t('Run this in a terminal: {0}', command));
			return;
		}
		if (!workspace.getConfiguration('cloudforge').get<boolean>('cloudTerminal.enabled', true)) {
			void window.showInformationMessage(l10n.t('CloudForge Guarded Cloud Terminals are disabled by cloudforge.cloudTerminal.enabled. Run in your own terminal: {0}', command));
			return;
		}
		if (host.openCloudTerminal) {
			await host.openCloudTerminal(provider, 'signIn', command);
			return;
		}
		const terminal = window.terminals.find(item => item.name === 'CloudForge sign-in') ?? window.createTerminal({ name: 'CloudForge sign-in' });
		terminal.show();
		terminal.sendText(command, false);
	};

	const onAccountsMessage = async (message: CloudAccountsMessage) => {
		const workspaceId = data.workspaceId();
		switch (message.type) {
			case 'refresh':
				accounts.lists = {};
				await Promise.all([data.refresh(), loadDeclaredAliases(), loadCredentialCheck()]);
				renderAccounts();
				return;
			case 'checkCredentials':
				await loadCredentialCheck();
				return;
			case 'openFinding':
				await openFinding(message.index);
				return;
			case 'copyIgnoreRules':
				await env.clipboard.writeText(CREDENTIAL_IGNORE_RULES);
				void window.showInformationMessage(l10n.t('Copied the recommended .gitignore rules. Paste them into the .gitignore at the root of your project or repository.'));
				return;
			case 'selectProvider':
				accounts.provider = message.provider;
				accounts.target = '';
				renderAccounts();
				return;
			case 'loadAccounts':
				await loadAccountList(message.provider);
				return;
			case 'chooseFor':
				accounts.provider = message.provider;
				accounts.target = message.alias;
				renderAccounts();
				if (accounts.lists[message.provider] === undefined) {
					await loadAccountList(message.provider);
				}
				return;
			case 'addAlias': {
				const provider = message.provider;
				const known = new Set([...(accounts.declared?.[provider] ?? []), ...(data.connections?.find(row => row.provider === provider)?.aliases.map(link => link.alias) ?? []), ...accounts.pending[provider]]);
				const alias = await window.showInputBox({
					title: l10n.t('Add a {0} provider alias', TERRAFORM_PROVIDER[provider]),
					prompt: l10n.t('The alias name in provider "{0}" {{ alias = "…" }}, for example west or dr. Resources use it as provider = {0}.<alias>.', TERRAFORM_PROVIDER[provider]),
					ignoreFocusOut: true,
					validateInput: value => !PROVIDER_ALIAS.test(value.trim()) ? l10n.t('Start with a letter; use letters, digits, _ or -.') : known.has(value.trim()) ? l10n.t('That alias is already listed.') : undefined,
				});
				if (!alias || workspaceId !== data.workspaceId()) {
					return;
				}
				accounts.pending[provider] = [...accounts.pending[provider], alias.trim()];
				accounts.provider = provider;
				accounts.target = alias.trim();
				renderAccounts();
				if (accounts.lists[provider] === undefined) {
					await loadAccountList(provider);
				}
				return;
			}
			case 'link': {
				const list = accounts.lists[message.provider];
				const account = list && list !== 'loading' ? list.accounts[message.index] : undefined;
				if (!workspaceId || !account) {
					return;
				}
				const row = data.connections?.find(item => item.provider === message.provider);
				const current = (message.alias ? row?.aliases.find(link => link.alias === message.alias)?.binding : row?.binding) ?? {};
				const binding = bindingForAccount(account, current);
				if (workspaceId !== data.workspaceId()) { return; }
				const result = await host.callService<unknown>('setCloudConnection', { workspaceId, provider: message.provider, binding, ...(message.alias ? { alias: message.alias } : {}) });
				if (workspaceId !== data.workspaceId()) { return; }
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not link {0} ({1}).', providerLabel(message.provider), result.error.code));
					return;
				}
				accounts.pending[message.provider] = accounts.pending[message.provider].filter(name => name !== message.alias);
				data.setConnections(result.value, message.provider, message.alias);
				void data.checkSignIn(message.provider, message.alias);
				return;
			}
			case 'linkManually':
				await linkConnection(message.provider, accounts.provider === message.provider ? accounts.target : '');
				return;
			case 'unlink': {
				if (!message.alias) {
					await removeConnection(message.provider);
					return;
				}
				const name = `${TERRAFORM_PROVIDER[message.provider]}.${message.alias}`;
				const confirm = l10n.t('Unlink');
				if (!workspaceId || await window.showWarningMessage(l10n.t('Unlink {0}? This removes only the alias link. The default key, CLI sign-in and project files stay unchanged.', name), { modal: true }, confirm) !== confirm) {
					return;
				}
				if (workspaceId !== data.workspaceId()) { return; }
				const result = await host.callService<unknown>('removeCloudConnection', { workspaceId, provider: message.provider, alias: message.alias });
				if (workspaceId !== data.workspaceId()) { return; }
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not update the connection ({0}).', result.error.code));
					return;
				}
				data.setConnections(result.value, message.provider, message.alias);
				return;
			}
			case 'checkSignIn': {
				const result = await data.checkSignIn(message.provider, message.alias);
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not check the {0} sign-in ({1}).', providerLabel(message.provider), result.error));
				}
				return;
			}
			case 'copyBlock':
				await env.clipboard.writeText(aliasProviderBlock(message.provider, message.alias));
				void window.showInformationMessage(l10n.t('Copied the provider block for {0}.{1}. Paste it into providers.tf; resources use it with provider = {0}.{1}.', TERRAFORM_PROVIDER[message.provider], message.alias));
				return;
			case 'signIn': {
				let command: string = SIGN_IN_COMMANDS[message.command];
				const profile = data.connections?.find(item => item.provider === 'aws')?.binding?.profile;
				if (message.command === 'awsSsoLogin' && profile && /^[A-Za-z0-9_.-]{1,64}$/.test(profile)) {
					command += ` --profile ${profile}`;
				}
				await typeInTerminal(message.provider, command);
				return;
			}
			case 'openTerminal': {
				if (host.openCloudTerminal) {
					await host.openCloudTerminal(message.provider, 'shell');
				}
				return;
			}
			case 'installCli':
				await env.openExternal(Uri.parse(CLI_INSTALL_URLS[message.provider]));
				return;
			case 'storeKey':
				await storeKey(message.provider);
				return;
			case 'deleteKey':
				await removeConnection(message.provider, true);
				return;
			case 'addProjectSecret': {
				if (!workspaceId) { return; }
				const title = l10n.t('Add Project Secret (Encrypted Local Store)');
				const varName = await ask(
					title,
					l10n.t('Terraform variable name (injected as TF_VAR_<name>, e.g. db_password)'),
					{
						validate: name => PROJECT_SECRET_VAR_NAME.test(name) && !name.startsWith('TF_VAR_'),
						invalid: l10n.t('Start with a letter or _; use letters, digits, _ or - (max 64 chars); do not include the TF_VAR_ prefix.'),
					},
				);
				if (!varName || workspaceId !== data.workspaceId()) { return; }
				const label = await ask(
					title,
					l10n.t('Display label (non-secret description shown in Cloud Accounts, e.g. Primary DB password)'),
					{
						value: varName,
						validate: text => text.length >= 1 && text.length <= 120 && !/[\u0000-\u001f\u007f]/.test(text),
						invalid: l10n.t('Enter 1 to 120 characters with no control characters.'),
					},
				);
				if (!label || workspaceId !== data.workspaceId()) { return; }
				const pickedType = await window.showQuickPick(
					PROJECT_SECRET_TYPES.map(secretType => ({ label: secretTypeLabel(secretType), secretType })),
					{ title, placeHolder: l10n.t('Choose secret type'), ignoreFocusOut: true },
				);
				if (!pickedType || workspaceId !== data.workspaceId()) { return; }
				let secretValue = await window.showInputBox({
					title,
					prompt: l10n.t('Secret value for var.{0}. Encrypted with Windows DPAPI and never shown again.', varName),
					password: true,
					ignoreFocusOut: true,
					validateInput: v => v.length < 1
						? l10n.t('Required.')
						: v.length > 16384 || Buffer.byteLength(v, 'utf8') > 16384
							? l10n.t('Secret value exceeds 16,384 bytes.')
							: undefined,
				});
				if (!secretValue || workspaceId !== data.workspaceId()) { return; }
				const result = await host.callService<unknown>('saveProjectSecret', {
					workspaceId,
					varName,
					label,
					secretType: pickedType.secretType as ProjectSecretType,
					value: secretValue,
				});
				secretValue = undefined;
				if (workspaceId !== data.workspaceId()) { return; }
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not save the secret ({0}).', result.error.code));
					return;
				}
				await data.refreshProjectSecrets(workspaceId);
				void window.showInformationMessage(l10n.t('Saved encrypted secret for var.{0}.', varName));
				return;
			}
			case 'replaceProjectSecret': {
				if (!workspaceId) { return; }
				const existing = data.projectSecrets?.find(item => item.secretId === message.secretId);
				if (!existing) { return; }
				let secretValue = await window.showInputBox({
					title: l10n.t('Replace secret for var.{0}', existing.varName),
					prompt: l10n.t('New secret value for {0} (var.{1}). Encrypted with Windows DPAPI and never shown again.', existing.label, existing.varName),
					password: true,
					ignoreFocusOut: true,
					validateInput: v => v.length < 1
						? l10n.t('Required.')
						: v.length > 16384 || Buffer.byteLength(v, 'utf8') > 16384
							? l10n.t('Secret value exceeds 16,384 bytes.')
							: undefined,
				});
				if (!secretValue || workspaceId !== data.workspaceId()) { return; }
				const result = await host.callService<unknown>('saveProjectSecret', {
					workspaceId,
					varName: existing.varName,
					label: existing.label,
					secretType: existing.secretType,
					value: secretValue,
				});
				secretValue = undefined;
				if (workspaceId !== data.workspaceId()) { return; }
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not replace the secret ({0}).', result.error.code));
					return;
				}
				await data.refreshProjectSecrets(workspaceId);
				void window.showInformationMessage(l10n.t('Updated encrypted secret for var.{0}.', existing.varName));
				return;
			}
			case 'deleteProjectSecret': {
				if (!workspaceId) { return; }
				const existing = data.projectSecrets?.find(item => item.secretId === message.secretId);
				if (!existing) { return; }
				const confirm = l10n.t('Delete Secret');
				const choice = await window.showWarningMessage(
					l10n.t('Delete stored secret for var.{0} ({1})? Future Terraform plans and applies will no longer receive TF_VAR_{0} from CloudForge. Your .tf files are unchanged.', existing.varName, existing.label),
					{ modal: true },
					confirm,
				);
				if (choice !== confirm || workspaceId !== data.workspaceId()) { return; }
				const result = await host.callService<unknown>('deleteProjectSecret', { workspaceId, secretId: existing.secretId });
				if (workspaceId !== data.workspaceId()) { return; }
				if (!result.ok) {
					void window.showErrorMessage(l10n.t('CloudForge could not delete the secret ({0}).', result.error.code));
					return;
				}
				await data.refreshProjectSecrets(workspaceId);
				void window.showInformationMessage(l10n.t('Deleted stored secret for var.{0}.', existing.varName));
				return;
			}
		}
	};

	const openAccounts = async (value?: unknown) => {
		const provider = CLOUD_PROVIDERS.find(item => item === value || (typeof value === 'object' && value !== null && (value as { id?: unknown }).id === `connections.${item}`));
		if (provider && provider !== accounts.provider) {
			accounts.provider = provider;
			accounts.target = '';
		}
		if (accountsPanel) {
			accountsPanel.reveal();
			renderAccounts();
		} else {
			accountsPanel = window.createWebviewPanel('cloudforge.cloudAccounts', l10n.t('Cloud Accounts'), ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [logoRoot] });
			accountsPanel.iconPath = new ThemeIcon('cloud');
			accountsPanel.onDidDispose(() => { accountsPanel = undefined; });
			accountsPanel.webview.onDidReceiveMessage(raw => {
				if (!raw || raw.viewId !== accountsViewId || accountsWorkspace !== data.workspaceId()) { return; }
				const message = parseCloudAccountsMessage(raw);
				if (message) {
					void onAccountsMessage(message);
				}
			});
			renderAccounts();
		}
		await loadDeclaredAliases();
		renderAccounts();
		if (!data.connections) {
			await data.refresh();
		}
		const activeProvider = accounts.provider;
		const activeConnection = data.connections?.find(item => item.provider === activeProvider);
		if (activeConnection && !activeConnection.linked && activeConnection.cliFound && accounts.lists[activeProvider] === undefined) {
			void loadAccountList(activeProvider);
		}
		void loadCredentialCheck();
	};

	// Activity-bar marks for Azure, AWS and Google. A click after startup opens that provider's account page.
	// The first moments are ignored so restoring the last sidebar does not open the page on its own.
	const accountShortcutReadyAt = Date.now() + 2000;
	const accountViews = CLOUD_PROVIDERS.map(provider => {
		const tree = new PanelTree(data, () => accountShortcut(provider));
		const view = window.createTreeView(`cloudforge.account.${provider}`, { treeDataProvider: tree });
		const visibility = view.onDidChangeVisibility(event => {
			if (event.visible && Date.now() >= accountShortcutReadyAt) {
				void openAccounts(provider);
			}
		});
		return { tree, view, visibility };
	});

	let timer: ReturnType<typeof setTimeout> | undefined;
	const scheduleRefresh = () => {
		const workspaceId = data.workspaceId();
		if (accountsWorkspace !== workspaceId) {
			accountsWorkspace = workspaceId;
			accounts.lists = {};
			accounts.target = '';
			accounts.declared = undefined;
			accounts.pending = { azure: [], aws: [], google: [] };
			accounts.credentials = undefined;
			accounts.credentialsFor = '';
			data.syncWorkspace();
		}
		clearTimeout(timer);
		timer = setTimeout(() => void data.refresh(), 150);
	};

	context.subscriptions.push(
		data, statusTree, stateTree, connectionTree,
		...accountViews.flatMap(entry => [entry.tree, entry.view, entry.visibility]),
		window.registerTreeDataProvider('cloudforge.status', statusTree),
		window.registerTreeDataProvider('cloudforge.state', stateTree),
		window.registerTreeDataProvider('cloudforge.connections', connectionTree),
		data.onDidChange(renderStatusPanel),
		data.onDidChange(renderAccounts),
		host.onDidChangeGraph(() => {
			projectArchitectures();
			data.clearArchitectureState();
			statusTree.redraw();
			stateTree.redraw();
			renderStatusPanel();
			scheduleRefresh();
		}),
		...(host.onDidChangeCanvasChecks ? [host.onDidChangeCanvasChecks(() => {
			projectArchitectures();
			statusTree.redraw();
			renderStatusPanel();
		})] : []),
		host.onDidChangeGraph(() => { if (accountsPanel) { void loadDeclaredAliases().then(renderAccounts); } }),
		host.onDidChangeGraph(scheduleCredentialCheck),
		// .tfvars, .gitignore and key files are not part of the graph; a save of one checks again.
		workspace.onDidSaveTextDocument(document => { if (/\.(tfvars|tfvars\.json|gitignore|env)$|(^|[\\/])\.env(\.[^\\/]*)?$/i.test(document.uri.path)) { scheduleCredentialCheck(); } }),
		{ dispose: () => clearTimeout(credentialTimer) },
		host.onDidChangeProject(scheduleRefresh),
		...(host.onDidChangeResourceIcons ? [host.onDidChangeResourceIcons(() => stateTree.redraw())] : []),
		{ dispose: () => clearTimeout(timer) },
		{ dispose: () => statusPanel?.dispose() },
		{ dispose: () => accountsPanel?.dispose() },
		commands.registerCommand('cloudforge.openProjectStatus', openStatus),
		commands.registerCommand('cloudforge.openCloudAccounts', openAccounts),
		commands.registerCommand('cloudforge.refreshSidePanel', () => data.refresh()),
		commands.registerCommand('cloudforge.linkCloudConnection', linkConnection),
		commands.registerCommand('cloudforge.storeCloudKey', storeKey),
		commands.registerCommand('cloudforge.deleteCloudKey', (value?: unknown) => removeConnection(value, true)),
		commands.registerCommand('cloudforge.removeCloudConnection', (value?: unknown) => removeConnection(value)),
		commands.registerCommand('cloudforge.checkCloudSignIn', (value?: unknown) => checkSignIn(value)),
		commands.registerCommand('cloudforge.revealStateResource', (nodeId?: unknown) => {
			const graph = host.getGraph();
			return graph && typeof nodeId === 'string' && graph.nodes.some(node => node.id === nodeId) ? host.openNodeSource(graph, nodeId) : undefined;
		}),
	);
	scheduleRefresh();
	scheduleCredentialCheck();
}
