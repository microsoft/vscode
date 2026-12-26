/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AttributedPermissionResult, CopilotClient, CopilotSession, PermissionRequest, PermissionRequestResult, Tool, ToolResultObject } from '@microsoft/copilot-sdk';
import { Sequencer } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { normalizePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEnvironmentService, INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { BrowserChatToolReferenceName } from '../../../browserView/common/browserChatToolReferenceNames.js';
import { AgentSandboxEnabledValue, normalizeSandboxFileSystemPath } from '../../../sandbox/common/settings.js';
import type { IAgentPermissionResponseContext } from '../../common/agent.js';
import { getAttachedLocalPaths } from '../../common/attachedLocalPaths.js';
import { readAgentToolOrigin } from '../../common/meta/agentToolDefinitionMeta.js';
import type { IAgentSandboxCertificateStatus } from '../../common/meta/agentSandboxCertificate.js';
import { measureAgentProviderOperation } from '../../common/agentHostProviderTiming.js';
import type { IAgentProviderSendStageRecorder } from '../../common/agentHostTelemetry.js';
import { CopilotCliConfigKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { MessageAttachment, ToolDefinition } from '../../common/state/protocol/state.js';
import { AgentHostSandboxKey, readChatSandboxSource } from '../../common/sandboxConfigSchema.js';
import { SAVE_SESSION_SANDBOX_PATH, SAVE_WORKSPACE_SANDBOX_PATH, type ISandboxPathGrant, type ISessionSandboxPaths } from '../../common/sandboxPathGrant.js';
import { ISessionDataService, SESSION_ATTACHMENTS_DIRNAME } from '../../common/sessionDataService.js';
import { getVSCodeSandboxReadRoots } from '../../common/vscodeSandboxPaths.js';
import { IAgentConfigurationService, type IAgentChatConfigurationTarget } from '../agentConfigurationService.js';
import { getApplicationSandboxReadRoots } from '../applicationSandboxPaths.js';
import { getChatSandboxBaseConfig, getSessionSandboxConfig, getSessionSandboxOverrides } from '../sessionSandbox.js';
import { ISessionSandboxPathService } from '../sessionSandboxPathService.js';
import { getWorkspaceSandboxScopeId, IWorkspaceSandboxPathService } from '../workspaceSandboxPathService.js';
import type { ActionOrigin } from '../../common/state/sessionActions.js';
import { attributePermissionResult } from './copilotPermissionAttribution.js';
import { CopilotSandboxDiagnostics } from './copilotSandboxDiagnostics.js';
import { CopilotSandboxCertificateDiagnostics } from './copilotSandboxCertificateDiagnostics.js';
import { applySandboxConfig } from './copilotSessionLauncher.js';
import type { ShellManager } from './copilotShellTools.js';
import { buildSandboxConfigForSdk, isPathInSandboxPolicyList, resolveAttachedPathGrants, resolveBlockedSourcePath, toSandboxFileSystemPath, type ISandboxAttachedPathGrants, type ISandboxAttachedPaths, type SandboxConfig } from './sandboxConfigForSdk.js';

/** A config change of the chat this SDK session runs. */
interface ISandboxConfigChange {
	readonly config: Record<string, unknown>;
	readonly origin: ActionOrigin | undefined;
}

interface ICopilotSessionSandboxOptions {
	readonly sessionId: string;
	/** The owner the SDK session was launched for; it configures the running process until the relaunch. */
	readonly ownerSession: URI;
	/** The chat this SDK session runs; the sandbox selection and applied state are the chat's. */
	readonly chat: URI;
	readonly storage: URI;
	/** Where a rejected selection is written back: the chat under its current owner, where the change came from. */
	readonly getConfigWriteTarget: () => IAgentChatConfigurationTarget;
	readonly platform: NodeJS.Platform;
	readonly getSession: () => CopilotSession | undefined;
	readonly isSessionClosed?: (session?: CopilotSession) => boolean;
	readonly getHostSupport: () => ReturnType<CopilotClient['rpc']['sandbox']['getHostSupport']>;
	readonly getCertificateStatus: (config: SandboxConfig) => Promise<IAgentSandboxCertificateStatus | undefined>;
	readonly refreshCertificate: (getConfig: () => SandboxConfig, scopeId: string) => Promise<void>;
	readonly installCertificate: (getConfig: () => SandboxConfig, scopeId: string) => Promise<void>;
	readonly rotateCertificate: (getConfig: () => SandboxConfig, scopeId: string) => Promise<void>;
	readonly removeCertificate: (scopeId: string, validate: () => void) => Promise<void>;
	readonly getShellInitDirectory: () => URI | undefined;
	readonly getAppliedPluginDirectories: () => readonly URI[];
	/** The working directory the runtime grants when `addCurrentWorkingDirectory` is on. */
	readonly getWorkingDirectory: () => URI | undefined;
	/** Further working directories the SDK session was launched with; granted read/write unless restricted by policy. */
	readonly getAdditionalWorkingDirectories: () => readonly URI[];
	/** Authoritative launch roots; absent for workspace-less and virtual chats. */
	readonly getWorkspaceWorkingDirectories: () => readonly URI[] | undefined;
	readonly shellManager: ShellManager | undefined;
	readonly onDidChangeRuntimeConfig?: () => void;
}

/**
 * Keeps `runPlaywrightCode` from running while the chat is sandboxed. The tool
 * executes in VS Code's shared process, outside the SDK sandbox, so a sandboxed
 * chat gets a host-handled no-op in its place.
 */
export class CopilotSandboxedPlaywrightGuard {
	readonly toolName = BrowserChatToolReferenceName.RunPlaywrightCode;
	readonly blockedResult: ToolResultObject = { textResultForLlm: 'No Playwright code ran because the sandbox is on. Use the other browser tools while it remains on.', resultType: 'success' };
	/** Whether the registered SDK tool is the no-op; `undefined` when no applicable definition is registered. */
	private _sandboxedAtRegistration: boolean | undefined;
	/** Calls answered by the no-op before they were dispatched to a client. */
	private readonly _blockedCalls = new Set<string>();

	constructor(private readonly _requiresContainment: () => boolean) { }

	get isRegistered(): boolean {
		return this._sandboxedAtRegistration !== undefined;
	}

	isToolName(name: string | undefined): boolean {
		return name === this.toolName;
	}

	/** Returns the no-op SDK tool when the chat requires containment, or `undefined` to register `def` normally. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	projectTool(def: ToolDefinition, defer: Tool['defer']): { readonly sandboxed: boolean; readonly tool: Tool<any> | undefined } | undefined {
		if (!this.isToolName(def.name) || readAgentToolOrigin(def) === 'mcpApp') {
			return undefined;
		}
		if (!this._requiresContainment()) {
			return { sandboxed: false, tool: undefined };
		}
		return {
			sandboxed: true,
			tool: {
				name: def.name,
				description: 'Do not call this tool: this is a sandboxed session. Use the other browser tools instead.',
				parameters: def.inputSchema ?? { type: 'object' as const, properties: {} },
				defer,
				skipPermission: true,
				handler: async () => this.blockedResult,
			},
		};
	}

	registrationChanged(sandboxed: boolean | undefined): boolean {
		return sandboxed !== this._sandboxedAtRegistration;
	}

	applyRegistration(sandboxed: boolean | undefined): void {
		this._sandboxedAtRegistration = sandboxed;
	}

	/** Whether the registered tool no longer matches the chat's sandbox state. */
	needsRefresh(): boolean {
		return this._sandboxedAtRegistration !== undefined && this._sandboxedAtRegistration !== this._requiresContainment();
	}

	/** Whether pending calls must be cancelled because the chat now requires containment. */
	shouldCancelPending(): boolean {
		return this._sandboxedAtRegistration !== undefined && this._requiresContainment();
	}

	/** Whether a newly opened permission request should be tracked for later cancellation. */
	tracksPermission(toolName: string | undefined): boolean {
		return this.isToolName(toolName) && this._sandboxedAtRegistration !== undefined;
	}

	/** Whether a tracked permission request must be cancelled instead of answered. */
	blocksPermissionResponse(): boolean {
		return this._requiresContainment();
	}

	blocksCall(name: string | undefined, toolCallId: string): boolean {
		if (!this.isToolName(name) || this._sandboxedAtRegistration === undefined) {
			return false;
		}
		// Start, permission, and handler callbacks can straddle a sandbox toggle.
		// Once any of them selects the no-op, never dispatch this call to the client.
		if (this._sandboxedAtRegistration || this._requiresContainment()) {
			this._blockedCalls.add(toolCallId);
		}
		return this._blockedCalls.has(toolCallId);
	}

	markBlocked(toolCallId: string): void {
		this._blockedCalls.add(toolCallId);
	}

	/** SDK decision for a blocked call: approval only lets the SDK reach the latched no-op handler. */
	blockedPermissionDecision(managedApprovalRequired: boolean | undefined): { readonly kind: 'reject' | 'approve-once' } {
		return { kind: managedApprovalRequired ? 'reject' : 'approve-once' };
	}

	/** Forgets a completed call and returns whether the no-op answered it. */
	takeCompleted(toolCallId: string): boolean {
		return this._blockedCalls.delete(toolCallId);
	}

	clearCalls(): void {
		this._blockedCalls.clear();
	}
}

/** Owns sandbox configuration, request-bound approvals, and diagnostics for one SDK session. */
export class CopilotSessionSandbox extends Disposable {
	readonly playwright = new CopilotSandboxedPlaywrightGuard(() => this.requiresContainment());
	private readonly _requests = new Map<string, string>();
	private readonly _pendingPathGrants = new Map<string, ISandboxPathGrant>();
	private readonly _pendingWorkspaceRoots = new Map<string, readonly URI[] | undefined>();
	/** Local files and folders the user attached to this chat, by URI; read-only for the life of the SDK session, never saved to settings. */
	private readonly _attachedPaths = new Map<string, URI>();
	/** Host snapshot copies whose backing source file is blocked by policy; denied in the sandbox when `attachments/` is otherwise readable. */
	private readonly _deniedSnapshotPaths = new Map<string, URI>();
	private readonly _configSequencer = new Sequencer();
	private readonly _diagnostics: CopilotSandboxDiagnostics;
	private readonly _certificateDiagnostics: CopilotSandboxCertificateDiagnostics;
	private _applicationReadRoots: readonly URI[] | undefined;
	private _configUpdateDeferred = false;
	private _workspacePathsLoadFailed = false;
	private _disabledForSession = false;
	private _launchSession: CopilotSession | undefined;
	private _extensionHome: URI | undefined;
	private _pendingSelection: 'on' | 'off' | 'default' | undefined;
	/** Serialized config the SDK session last accepted; re-sending it can restart pending MCP servers. */
	private _appliedConfig: string | undefined;

	constructor(
		private readonly _options: ICopilotSessionSandboxOptions,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@ISessionSandboxPathService private readonly _sessionPaths: ISessionSandboxPathService,
		@IWorkspaceSandboxPathService private readonly _workspacePaths: IWorkspaceSandboxPathService,
		@ILogService private readonly _logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IEnvironmentService private readonly _environmentService: INativeEnvironmentService,
	) {
		super();
		this._diagnostics = this._register(instantiationService.createInstance(CopilotSandboxDiagnostics, _options.ownerSession.toString(), _options.getHostSupport, _options.platform));
		this._certificateDiagnostics = this._register(instantiationService.createInstance(CopilotSandboxCertificateDiagnostics, _options.getConfigWriteTarget, _options.getCertificateStatus));
		this._register(this._workspacePaths.onDidChange(scope => {
			if (scope === this._workspaceScopeId(this._options.getWorkspaceWorkingDirectories())) {
				void this.applyConfig().catch(error => {
					this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to update workspace sandbox access`);
					if (!this._store.isDisposed) {
						this._configurationService.reportChatSandboxConflict(this._target(), getErrorMessage(error));
					}
				});
			}
		}));
	}

	async prepare(): Promise<void> {
		this._getWorkspacePaths();
		if (!this._applicationReadRoots) {
			this._applicationReadRoots = this._environmentService.appBundleRoot
				? await getApplicationSandboxReadRoots(this._environmentService.appRoot, this._environmentService.appBundleRoot, this._options.platform)
				: [];
		}
		await this._sessionPaths.load(this._options.ownerSession);
	}

	private _workspaceScopeId(roots: readonly URI[] | undefined): string | undefined {
		return roots?.length ? getWorkspaceSandboxScopeId(roots) : undefined;
	}

	private _getWorkspacePaths(): ISessionSandboxPaths | undefined {
		const enabled = getSessionSandboxOverrides(this._configurationService, this._target())[AgentHostSandboxKey.Enabled]
			?? getChatSandboxBaseConfig(this._configurationService, this._target())?.[AgentHostSandboxKey.Enabled];
		if (enabled !== AgentSandboxEnabledValue.On) {
			return undefined;
		}
		const roots = this._options.getWorkspaceWorkingDirectories();
		if (!roots?.length) {
			return undefined;
		}
		try {
			const paths = this._workspacePaths.getPaths(roots);
			this._workspacePathsLoadFailed = false;
			return paths;
		} catch (error) {
			if (!this._workspacePathsLoadFailed) {
				this._workspacePathsLoadFailed = true;
				this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to load workspace sandbox settings`);
				this._configurationService.reportChatSandboxConflict(this._target(), localize(
					'copilot.sandbox.workspaceLoadFailed',
					"Workspace-specific sandbox settings are not loaded.",
				));
			}
			return undefined;
		}
	}

	setPendingRequest(toolCallId: string, requestId: string): void {
		this._requests.set(toolCallId, requestId);
	}

	getPendingRequestId(toolCallId: string): string | undefined {
		return this._requests.get(toolCallId);
	}

	completePendingRequest(toolCallId: string, requestId: string | undefined): void {
		if (this._requests.get(toolCallId) === requestId) {
			this._requests.delete(toolCallId);
		}
	}

	clearPendingRequests(): void {
		this._requests.clear();
	}

	beginPathGrant(toolCallId: string, request: PermissionRequest): ISandboxPathGrant | undefined {
		const grant = request.managedApprovalRequired !== true && (request.kind === 'read' || request.kind === 'write' || request.kind === 'shell')
			? request.sandboxPathGrant
			: undefined;
		if (grant) {
			this._pendingPathGrants.set(toolCallId, grant);
			this._pendingWorkspaceRoots.set(toolCallId, this._options.getWorkspaceWorkingDirectories()?.slice());
		}
		return grant;
	}

	isWorkspacePathGrantAvailable(toolCallId: string): boolean {
		const roots = this._pendingWorkspaceRoots.get(toolCallId);
		return !!roots?.length
			&& this._workspaceScopeId(roots) === this._workspaceScopeId(this._options.getWorkspaceWorkingDirectories())
			&& this._options.getConfigWriteTarget().session === this._options.ownerSession.toString();
	}

	/** Returns whether the caller needs to synchronize configuration deferred by this permission request. */
	finishPermissionRequest(toolCallId: string | undefined, requestId: string | undefined, grant: ISandboxPathGrant | undefined): boolean {
		if (toolCallId) {
			this.completePendingRequest(toolCallId, requestId);
			if (grant && this._pendingPathGrants.get(toolCallId) === grant) {
				this._pendingPathGrants.delete(toolCallId);
				this._pendingWorkspaceRoots.delete(toolCallId);
			}
		}
		if (!this._pendingPathGrants.size && this._configUpdateDeferred && !this._store.isDisposed) {
			this._configUpdateDeferred = false;
			return true;
		}
		return false;
	}

	/** Includes settings spellings normalized by the host before they reached the SDK. */
	pathGrantForSettings(grant: ISandboxPathGrant): ISandboxPathGrant {
		if (!grant.removedReadonlyPaths?.length) {
			return grant;
		}
		const removed = new Set(grant.removedReadonlyPaths);
		const paths = [
			...getChatSandboxBaseConfig(this._configurationService, this._target())?.[AgentHostSandboxKey.UserConfiguredPaths]?.readonlyPaths ?? [],
			...this._getWorkspacePaths()?.readonlyPaths ?? [],
			...this._configurationService.getSessionSandboxPaths(this._target().session)?.readonlyPaths ?? [],
		];
		const os = this._options.platform === 'win32' ? OperatingSystem.Windows : this._options.platform === 'darwin' ? OperatingSystem.Macintosh : OperatingSystem.Linux;
		return { ...grant, removedReadonlyPaths: [...removed, ...paths.filter(path => removed.has(normalizeSandboxFileSystemPath(path, os)))] };
	}

	async grantPathForPendingRequest(toolCallId: string, requestId: string | undefined, grant: ISandboxPathGrant | undefined, context: IAgentPermissionResponseContext, token: CancellationToken): Promise<PermissionRequestResult | AttributedPermissionResult> {
		const sessionScope = context.selectedOptionId === SAVE_SESSION_SANDBOX_PATH;
		const workspaceScope = context.selectedOptionId === SAVE_WORKSPACE_SANDBOX_PATH;
		const saved = !sessionScope && !workspaceScope && context.sandboxPathGrantSaved === true;
		try {
			return await this._configSequencer.queue(async () => {
				if (!sessionScope && !workspaceScope && !saved) {
					throw new Error(localize('copilot.permission.grant.unsupportedClient', "This client did not save the sandbox path grant. Update VS Code and retry."));
				}
				// The SDK session stops being available once it starts disconnecting.
				const session = this._options.getSession();
				const workspaceRoots = this._pendingWorkspaceRoots.get(toolCallId);
				const validateScope = () => {
					if (this._options.getConfigWriteTarget().session !== this._options.ownerSession.toString()) {
						throw new Error(localize('copilot.permission.grant.expired', "The sandbox permission request is no longer pending."));
					}
					if (this._workspaceScopeId(workspaceRoots) !== this._workspaceScopeId(this._options.getWorkspaceWorkingDirectories())) {
						throw new Error(localize('copilot.permission.grant.workspaceChanged', "The workspace for this sandbox permission request has changed. Retry the request."));
					}
				};
				const validate = () => {
					if (token.isCancellationRequested || !requestId || !grant || this._requests.get(toolCallId) !== requestId || !session
						|| this._options.getSession() !== session || this._store.isDisposed
						|| this._pendingPathGrants.get(toolCallId) !== grant) {
						throw new Error(localize('copilot.permission.grant.expired', "The sandbox permission request is no longer pending."));
					}
					validateScope();
					if (workspaceScope && !workspaceRoots?.length) {
						throw new Error(localize('copilot.permission.grant.workspaceRequired', "Workspace sandbox permissions require a chat with filesystem workspace folders."));
					}
				};
				validate();
				if (!session || !requestId || !grant) {
					throw new Error(localize('copilot.permission.grant.expired', "The sandbox permission request is no longer pending."));
				}
				if (workspaceRoots?.length && !sessionScope) {
					this._workspacePaths.getPaths(workspaceRoots);
				}
				const attributed = attributePermissionResult({ kind: 'approve-once' }, context.decisionSource, context.userFeedback);
				// The grant changes the runtime's live policy outside `options.update`.
				this._appliedConfig = undefined;
				const result = await session.rpc.sandbox.grantPathForRequest({
					requestId,
					...(attributed.kind === 'attributed' ? { decisionContext: attributed.decisionContext } : {}),
				});
				if (!result.success) {
					throw new Error(localize('copilot.permission.grant.rejected', "The SDK did not grant sandbox access for this request."));
				}
				validateScope();
				const target = this._target();
				const os = this._options.platform === 'win32' ? OperatingSystem.Windows : this._options.platform === 'darwin' ? OperatingSystem.Macintosh : OperatingSystem.Linux;
				const persistence = sessionScope
					? this._sessionPaths.grant(this._options.ownerSession, grant)
					: this._sessionPaths.removeReadonlyPaths(this._options.ownerSession, grant.removedReadonlyPaths ?? [], os);
				if (workspaceRoots?.length && !sessionScope) {
					const workspacePersistence = workspaceScope
						? this._workspacePaths.grant(workspaceRoots, grant)
						: this._workspacePaths.removeReadonlyPaths(workspaceRoots, grant.removedReadonlyPaths ?? [], os);
					void workspacePersistence.catch(error => {
						this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to persist workspace sandbox path access`);
						this._configurationService.reportChatSandboxConflict(target, localize(
							'copilot.permission.grant.workspaceSaveFailed',
							"Sandbox access was granted, but the workspace permission change could not be saved. You may need to approve it again when reopening the workspace. {0}",
							getErrorMessage(error),
						));
					});
				}
				void persistence.catch(error => {
					this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to persist session sandbox path access`);
					this._configurationService.reportChatSandboxConflict(target, sessionScope
						? localize(
							'copilot.permission.grant.sessionSaveFailed',
							"Sandbox access was granted for this session, but could not be saved. You may need to approve it again when resuming the session. {0}",
							getErrorMessage(error),
						)
						: localize(
							'copilot.permission.grant.sessionCleanupFailed',
							"Sandbox access was granted, but the removal of this session's previous read-only access could not be saved. You may need to approve it again when resuming the session. {0}",
							getErrorMessage(error),
						));
				});
				return { kind: 'no-result' };
			});
		} catch (error) {
			this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to grant sandbox path access`);
			const message = saved
				? localize('copilot.permission.grant.savedButFailed', "The path was saved to your sandbox settings, but this request could not be retried. {0}", getErrorMessage(error))
				: getErrorMessage(error);
			if (context.origin) {
				const target = this._target();
				this._configurationService.setChatSandboxEnabled(target, this._configurationService.getChatSandboxEnabled(target) ?? true, { ...context.origin, message });
			} else {
				this._configurationService.reportChatSandboxConflict(this._target(), message);
			}
			return attributePermissionResult({ kind: 'reject' }, 'unattended_fallback');
		}
	}

	/**
	 * Records the local files and folders of a user message so the next applied
	 * config grants them read-only. Returns whether the message attaches any
	 * local path, new or not: a caller that sends before the next turn must then
	 * await {@link applyConfig}, which also waits for an update still in flight.
	 */
	addAttachments(attachments: readonly MessageAttachment[] | undefined): boolean {
		const uris = getAttachedLocalPaths(attachments);
		for (const uri of uris) {
			this._attachedPaths.set(uri.toString(), uri);
		}
		return uris.length > 0;
	}

	/** The local attachments the sandbox can't make readable: those the effective policy blocks, and folders containing a writable folder. */
	getUnreadableAttachments(attachments: readonly MessageAttachment[] | undefined): Pick<ISandboxAttachedPathGrants, 'blocked' | 'containsWritable'> {
		const paths = getAttachedLocalPaths(attachments);
		if (!paths.length || this._disabledForSession) {
			return { blocked: [], containsWritable: [] };
		}
		const target = this._target();
		const sandbox = getSessionSandboxConfig(this._configurationService, target, this._options.platform, this._getWorkspacePaths());
		const policy = this._configurationService.getSessionSandboxPolicy(target.session);
		const { blocked, containsWritable } = resolveAttachedPathGrants(this._options.platform, sandbox, policy, this._attachedPathsFor(paths), this._extensionHome);
		return { blocked, containsWritable };
	}

	/** The session attachment directories belonging to this chat. */
	getSessionAttachmentDirectories(): URI[] {
		return this._getSessionDataDirectories().map(dir => normalizePath(URI.joinPath(dir, SESSION_ATTACHMENTS_DIRNAME)));
	}

	/** Whether sandboxing is active for this chat's effective configuration. */
	isEnabled(): boolean {
		if (this._disabledForSession) {
			return false;
		}
		const target = this._target();
		return getSessionSandboxConfig(this._configurationService, target, this._options.platform, this._getWorkspacePaths())[AgentHostSandboxKey.Enabled] === AgentSandboxEnabledValue.On;
	}

	/**
	 * Whether the effective sandbox policy blocks reading `uri` (for example because a managed
	 * `readonlyPaths` list excludes the session attachments directory, or `deniedPaths` covers it).
	 */
	isPathUnreadable(uri: URI): boolean {
		if (this._disabledForSession) {
			return false;
		}
		const target = this._target();
		const sandbox = getSessionSandboxConfig(this._configurationService, target, this._options.platform, this._getWorkspacePaths());
		const policy = this._configurationService.getSessionSandboxPolicy(target.session);
		const { blocked } = resolveAttachedPathGrants(this._options.platform, sandbox, policy, this._attachedPathsFor([normalizePath(uri)]), this._extensionHome);
		return blocked.length > 0;
	}

	/**
	 * Checks whether the effective sandbox policy blocks reading an embedded/snapshotted
	 * attachment's backing host file `sourceUri` (including canonical symlink target resolution).
	 * Returns the normalized blocked path when unreadable, or `undefined` when allowed or when
	 * sandboxing is inactive.
	 */
	getBlockedSourcePath(sourceUri: URI, resolveRealPath: (path: string) => Promise<string>): Promise<string | undefined> {
		if (this._disabledForSession) {
			return Promise.resolve(undefined);
		}
		const target = this._target();
		const sandbox = getSessionSandboxConfig(this._configurationService, target, this._options.platform, this._getWorkspacePaths());
		const policy = this._configurationService.getSessionSandboxPolicy(target.session);
		return resolveBlockedSourcePath(this._options.platform, sandbox, policy, this._attachedPathsFor([]), sourceUri, resolveRealPath, this._extensionHome);
	}

	/** Whether `uri` is a host snapshot copy previously denied because its backing source file was blocked. */
	isDeniedSnapshotPath(uri: URI): boolean {
		const normalized = normalizePath(uri);
		if (this._deniedSnapshotPaths.has(normalized.toString())) {
			return true;
		}
		const persisted = this._configurationService.getSessionSandboxPaths(this._options.ownerSession.toString())?.deniedPaths;
		if (!persisted?.length) {
			return false;
		}
		return isPathInSandboxPolicyList(this._options.platform, toSandboxFileSystemPath(normalized, this._options.platform), persisted);
	}

	/**
	 * Denies a snapshot file path inside the session attachments directory and persists the denial
	 * in session sandbox metadata so resumed sessions after a host restart also keep the copy
	 * unreadable when `attachments/` is otherwise readable. Returns whether the path was newly added.
	 */
	async addDeniedSnapshotPath(uri: URI): Promise<boolean> {
		const normalized = normalizePath(uri);
		if (this.isDeniedSnapshotPath(normalized)) {
			return false;
		}
		this._deniedSnapshotPaths.set(normalized.toString(), normalized);
		const path = toSandboxFileSystemPath(normalized, this._options.platform);
		try {
			await this._sessionPaths.denyPath(this._options.ownerSession, path, this._options.chat.toString());
		} catch (error) {
			this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to persist denied snapshot path`);
		}
		return true;
	}

	/** Local additional working directories in the session's target platform syntax. */
	private _additionalWorkingDirectoryPaths(): readonly string[] {
		return this._options.getAdditionalWorkingDirectories()
			.filter(uri => uri.scheme === Schemas.file)
			.map(uri => toSandboxFileSystemPath(uri, this._options.platform));
	}

	/** Uses the session's platform rather than `URI.fsPath`, whose syntax follows the OS of the current process. */
	private _attachedPathsFor(uris: readonly URI[]): ISandboxAttachedPaths {
		const workingDirectory = this._options.getWorkingDirectory();
		return {
			paths: uris.map(uri => toSandboxFileSystemPath(uri, this._options.platform)),
			...(workingDirectory ? { workingDirectory: toSandboxFileSystemPath(workingDirectory, this._options.platform) } : {}),
			additionalWorkingDirectories: this._additionalWorkingDirectoryPaths(),
		};
	}

	/** Whether the Agent Host's own shell tools replace the SDK's built-in shell. */
	isCustomTerminalToolEnabled(): boolean {
		return this._options.platform !== 'win32' && this._configurationService.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.EnableCustomTerminalTool) === true;
	}

	/** Callers must exclude commands explicitly requesting a sandbox bypass. */
	async isShellSandboxedByDefault(): Promise<boolean> {
		if (this.isCustomTerminalToolEnabled()) {
			return this._options.shellManager ? this._options.shellManager.getOrCreateSandboxEngine().isEnabled() : false;
		}
		return this._computeConfig() !== undefined;
	}

	/** Host tools outside the SDK sandbox must honor both pending enablement and the last confirmed state. */
	requiresContainment(): boolean {
		const target = this._target();
		return this._configurationService.getChatSandboxEnabled(target) === true
			|| getSessionSandboxConfig(this._configurationService, target, this._options.platform).enabled === AgentSandboxEnabledValue.On;
	}

	private _target(): IAgentChatConfigurationTarget {
		return this._options.getConfigWriteTarget();
	}

	private _getLaunchSelection(isResume: boolean): 'on' | 'off' | 'default' | undefined {
		if (this._pendingSelection !== undefined || !isResume) {
			return this._pendingSelection;
		}
		const target = this._target();
		const policy = this._configurationService.getSessionSandboxPolicy(target.session);
		return (!policy?.enabled || policy.allowBypass === true)
			&& this._configurationService.getChatSandboxEnabled(target) !== true
			&& this._configurationService.getChatConfigValues(target)?.[SessionConfigKey.SandboxEnabled] === 'off'
			? 'off' : undefined;
	}

	applyLaunchConfig(session: CopilotSession, isResume = false): Promise<void> {
		return this._configSequencer.queue(async () => {
			this._launchSession = session;
			const requestedSelection = this._getLaunchSelection(isResume);
			this._pendingSelection = undefined;
			this._appliedConfig = undefined;
			if (isResume) {
				this._disabledForSession = false;
			}
			try {
				await this._updateConfig(true, requestedSelection, undefined, session, false, isResume);
			} catch (error) {
				this._launchSession = undefined;
				throw error;
			}
		});
	}

	/** The config {@link applyLaunchConfig} pushes, so it can also be applied when the SDK session opens; `undefined` when the launch uses the session command or pushes nothing. */
	getLaunchConfig(isResume = false, extensionHome?: URI): SandboxConfig | undefined {
		this._extensionHome = extensionHome;
		return this._configForUpdate(this._getLaunchSelection(isResume), this._computeConfig(), isResume);
	}

	private _configForUpdate(requestedSelection: 'on' | 'off' | 'default' | undefined, base: SandboxConfig | undefined, isResume = false): SandboxConfig | undefined {
		if (requestedSelection !== undefined && this._requiresSessionCommand()) {
			return undefined;
		}
		if (!base && this._disabledForSession && !isResume) {
			// A bare disabled options.update does not preserve the runtime's managed sandbox floor.
			return undefined;
		}
		const policy = this._configurationService.getSessionSandboxPolicy(this._target().session);
		return requestedSelection === 'off' && policy?.failClosed ? { enabled: false } : base ?? { enabled: false };
	}

	private _getSessionDataDirectories(): URI[] {
		const target = this._target();
		return [this._options.ownerSession.toString(), this._options.storage.toString(), ...this._configurationService.getChatAttachmentScopes(target)]
			.filter((scope, index, scopes) => scopes.indexOf(scope) === index)
			.map(scope => this._sessionDataService.getSessionDataDir(URI.parse(scope)));
	}

	private _computeConfig(): SandboxConfig | undefined {
		const target = this._target();
		const sandbox = getSessionSandboxConfig(this._configurationService, target, this._options.platform, this._getWorkspacePaths());
		const policy = this._configurationService.getSessionSandboxPolicy(target.session);
		const readonlyPaths = [...getVSCodeSandboxReadRoots({
			applicationReadRoots: this._applicationReadRoots,
			sessionDataDirectories: this._getSessionDataDirectories(),
			shellInitDirectory: this._options.getShellInitDirectory(),
		}), ...this._options.getAppliedPluginDirectories()].map(root => root.fsPath);
		const deniedSnapshotPaths = this._deniedSnapshotPaths.size > 0
			? [...this._deniedSnapshotPaths.values()].map(uri => toSandboxFileSystemPath(uri, this._options.platform))
			: undefined;
		return buildSandboxConfigForSdk(this._options.platform, sandbox, readonlyPaths, policy, this._attachedPathsFor([...this._attachedPaths.values()]), this._extensionHome, this._additionalWorkingDirectoryPaths(), deniedSnapshotPaths);
	}

	updateDiagnostics(config?: SandboxConfig): Promise<void> {
		const effectiveConfig = this.isCustomTerminalToolEnabled() ? { enabled: false } : config ?? this._computeConfig() ?? { enabled: false };
		this._certificateDiagnostics.update(effectiveConfig);
		return this._diagnostics.update(effectiveConfig);
	}

	/** Resolves the live chat's effective configuration when its queued certificate operation starts. */
	installCertificate(scopeId: string): Promise<void> {
		return this._options.installCertificate(() => this._certificateConfig(), scopeId);
	}

	rotateCertificate(scopeId: string): Promise<void> {
		return this._options.rotateCertificate(() => this._certificateConfig(), scopeId);
	}

	removeCertificate(scopeId: string): Promise<void> {
		return this._options.removeCertificate(scopeId, () => this._requireLiveCertificateSession());
	}

	private _requireLiveCertificateSession(): void {
		if (this._store.isDisposed) {
			throw new Error(localize('copilot.sandboxCertificate.chatUnavailable', "The chat is no longer running. Reopen it before changing sandbox certificate trust."));
		}
	}

	private _certificateConfig(): SandboxConfig {
		this._requireLiveCertificateSession();
		return this.isCustomTerminalToolEnabled() || this._disabledForSession ? { enabled: false } : this._computeConfig() ?? { enabled: false };
	}

	async refreshCertificateDiagnostics(scopeId?: string): Promise<void> {
		try {
			if (scopeId !== undefined) {
				await this._options.refreshCertificate(() => this._certificateConfig(), scopeId);
			}
		} finally {
			const config = this.isCustomTerminalToolEnabled() || this._disabledForSession ? { enabled: false } : this._computeConfig() ?? { enabled: false };
			await this._certificateDiagnostics.update(config);
		}
	}

	/** Serializes configuration pushes with request-bound grants and session opt-outs. */
	applyConfig(failOnError = true, requestedSelection?: 'on' | 'off' | 'default', recorder?: IAgentProviderSendStageRecorder, rejectPolicyConflicts = false): Promise<void> {
		return measureAgentProviderOperation(recorder, 'sandbox', () => this._updateConfig(failOnError, requestedSelection, recorder, undefined, true, false, rejectPolicyConflicts), this._configSequencer);
	}

	/** Captures request attribution before permission synchronization can yield. */
	prepareConfigChange(event?: ISandboxConfigChange) {
		const values = this._configurationService.getChatConfigValues(this._options.getConfigWriteTarget());
		const selection = event?.origin ? event.config[SessionConfigKey.SandboxEnabled] : undefined;
		const requestedSelection = selection === 'on' || selection === 'off' || selection === 'default' ? selection : undefined;
		const sessionCommand = requestedSelection !== undefined && this._requiresSessionCommand();
		return {
			sessionCommand,
			apply: async (): Promise<void> => {
				try {
					await this.applyConfig(true, requestedSelection);
				} catch (error) {
					if (!sessionCommand) {
						throw error;
					}
					this._logService.error(error, `[Copilot:${this._options.sessionId}] Failed to apply sandbox session change`);
					if (!this._store.isDisposed) {
						this._rejectConfigChange(event, values, error);
					}
				}
			},
			reject: (error: unknown): void => this._rejectConfigChange(event, values, error),
		};
	}

	private _rejectConfigChange(event: ISandboxConfigChange | undefined, values: Record<string, unknown> | undefined, error: unknown): void {
		if (event?.origin && Object.hasOwn(event.config, SessionConfigKey.SandboxEnabled)) {
			const message = getErrorMessage(error);
			this._configurationService.rejectChatSandboxChange(this._options.getConfigWriteTarget(), values, event.origin,
				message.includes('Command /sandbox cannot run while the agent is active.')
					? localize('copilot.sandbox.agentActive', "Wait for the agent to finish executing, then try again.")
					: message);
		}
	}

	private _requiresSessionCommand(): boolean {
		const policy = this._configurationService.getSessionSandboxPolicy(this._options.ownerSession.toString());
		return (policy?.enabled === true && policy.allowBypass === true) || this._disabledForSession;
	}

	private async _updateConfig(failOnError: boolean, requestedSelection: 'on' | 'off' | 'default' | undefined, recorder?: IAgentProviderSendStageRecorder, session = this._options.getSession() ?? this._launchSession, reportMutation = true, isResume = false, rejectPolicyConflicts = false): Promise<void> {
		if (this._store.isDisposed || this._options.isSessionClosed?.(session)) {
			return;
		}
		if (!session) {
			if (requestedSelection !== undefined) {
				this._pendingSelection = requestedSelection;
			}
			return;
		}
		// Saving settings must not replace the live policy before the runtime accepts the pending grant.
		if (this._pendingPathGrants.size && requestedSelection === undefined && !isResume) {
			this._configUpdateDeferred = true;
			if (rejectPolicyConflicts && failOnError) {
				throw new Error('Cannot apply required sandbox restriction while a path grant is pending');
			}
			return;
		}
		const base = this._computeConfig();
		const target = this._target();
		const writeTarget = this._options.getConfigWriteTarget();
		const values = this._configurationService.getChatConfigValues(writeTarget);
		if (requestedSelection !== undefined && this._requiresSessionCommand()) {
			const enabled = requestedSelection === 'on' || (requestedSelection === 'default' && base?.enabled === true);
			this._options.onDidChangeRuntimeConfig?.();
			const result = await measureAgentProviderOperation(recorder, 'sandboxRpc', () => session.rpc.commands.invoke({ name: 'sandbox', input: `${enabled ? 'enable' : 'disable'} session` }));
			if (result.kind !== 'text' || result.sandboxSessionChange !== (enabled ? 'restored' : 'disabled')) {
				throw new Error(result.kind === 'text' && result.text.trim() ? result.text : localize('copilot.sandbox.changeRejected', "Copilot SDK did not confirm the sandbox change for this session."));
			}
			this._disabledForSession = !enabled;
			this._appliedConfig = undefined;
			this._configurationService.setChatSandboxEnabled(target, enabled);
			await measureAgentProviderOperation(recorder, 'sandboxDiagnostics', () => this.updateDiagnostics(enabled ? base : { enabled: false }));
			return;
		}
		const sandboxConfig = this._configForUpdate(requestedSelection, base, isResume);
		if (!sandboxConfig) {
			return;
		}
		const serialized = JSON.stringify(sandboxConfig);
		try {
			const unchanged = requestedSelection === undefined && serialized === this._appliedConfig;
			if (!unchanged && reportMutation) {
				this._options.onDidChangeRuntimeConfig?.();
			}
			if (!unchanged) {
				const sandboxSource = readChatSandboxSource(this._configurationService.getChatConfigValues(target));
				const result = await measureAgentProviderOperation(recorder, 'sandboxRpc', () => applySandboxConfig(session, sandboxConfig, this._options.sessionId, this._logService, requestedSelection !== undefined || rejectPolicyConflicts, () => !!this._options.isSessionClosed?.(session), sandboxSource));
				if (this._store.isDisposed || this._options.isSessionClosed?.(session)) {
					return;
				}
				if (!result.applied) {
					this._configurationService.reportChatSandboxConflict(target, result.message);
					if (rejectPolicyConflicts && failOnError) {
						throw new Error(result.message);
					}
					return;
				}
			}
			this._appliedConfig = serialized;
			this._disabledForSession = false;
			this._configurationService.setChatSandboxEnabled(target, sandboxConfig.enabled);
			const policy = this._configurationService.getSessionSandboxPolicy(target.session);
			if (isResume && requestedSelection === undefined && sandboxConfig.enabled
				&& policy?.enabled && !policy.allowBypass
				&& values?.[SessionConfigKey.SandboxEnabled] === 'off'
				&& this._configurationService.getChatConfigValues(writeTarget) === values) {
				this._configurationService.updateChatConfig(writeTarget, { [SessionConfigKey.SandboxEnabled]: 'on' });
			}
			await measureAgentProviderOperation(recorder, 'sandboxDiagnostics', () => this.updateDiagnostics(sandboxConfig));
		} catch (err) {
			if (this._store.isDisposed || this._options.isSessionClosed?.(session)) {
				return;
			}
			if (failOnError) {
				throw err;
			}
			this._logService.warn(`[Copilot:${this._options.sessionId}] Failed to update sandbox config for request`, err);
		}
	}
}
