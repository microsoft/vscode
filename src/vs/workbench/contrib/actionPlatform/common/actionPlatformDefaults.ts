/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AGENT_CLIS, AgentCliId, gitSupportsWorktrees, ICliDetection, IToolDetection } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { IRouteCandidate } from './contextEngine/router.js';

export const QUICK_SETUP_DONE_KEY = 'actionPlatform.quickSetup.done';

export const enum ActionPlatformTaskSettings {
	AppRefreshInterval = 'actionPlatform.app.refreshInterval',
	PipelinesLogMaxLines = 'actionPlatform.pipelines.logMaxLines',
	BaseBranch = 'actionPlatform.tasks.baseBranch',
	BranchPattern = 'actionPlatform.tasks.branchPattern',
	BranchPatternNoIssue = 'actionPlatform.tasks.branchPatternNoIssue',
	CreateIssue = 'actionPlatform.tasks.createIssue',
	WorktreeFolder = 'actionPlatform.tasks.worktreeFolder',
	MaxRetries = 'actionPlatform.tasks.maxRetries',
	CiPollInterval = 'actionPlatform.tasks.ciPollInterval',
	QualityChecks = 'actionPlatform.tasks.qualityChecks',
	Autonomous = 'actionPlatform.tasks.autonomous',
	AutoReview = 'actionPlatform.tasks.autoReview',
	AutoDeploy = 'actionPlatform.tasks.autoDeploy',
	DeployScope = 'actionPlatform.tasks.deployScope',
	TokenBudget = 'actionPlatform.tasks.tokenBudget',
	DefaultProvider = 'actionPlatform.agents.defaultProvider',
	Models = 'actionPlatform.agents.models',
	MaxParallel = 'actionPlatform.agents.maxParallel',
	PermissionPolicy = 'actionPlatform.agents.permissionPolicy',
	TimeoutMinutes = 'actionPlatform.agents.timeoutMinutes',
	BriefingTokenBudget = 'actionPlatform.agents.briefingTokenBudget',
	OutputMaxLines = 'actionPlatform.agents.outputMaxLines',
	FollowMode = 'actionPlatform.agents.followMode',
	AddWorktreesToWorkspace = 'actionPlatform.agents.addWorktreesToWorkspace',
	FollowMaxPreviewTabs = 'actionPlatform.agents.followMaxPreviewTabs',
	WatcherExcludes = 'actionPlatform.agents.watcherExcludes',
	ExecutionGuard = 'actionPlatform.agents.executionGuard',
	AutoRoute = 'actionPlatform.agents.autoRoute',
	OutputRetentionLines = 'actionPlatform.output.retentionLines',
	OutputRetentionDays = 'actionPlatform.output.retentionDays',
}

export type PermissionPolicy = 'recommended' | 'strict' | 'allowAll';

export interface ITaskDefaults {
	readonly provider: AgentCliId | undefined;
	readonly models: Readonly<Partial<Record<AgentCliId, string>>>;
	readonly maxParallel: number;
	readonly baseBranch: string;
	readonly branchPattern: string;
	readonly branchPatternNoIssue: string;
	readonly createIssue: boolean;
	readonly worktreeFolder: string;
	readonly maxRetries: number;
	readonly ciPollInterval: number;
	readonly qualityChecks: boolean;
	readonly autonomous: boolean;
	readonly autoReview: boolean;
	readonly autoDeploy: boolean;
	readonly deployScope: string;
	readonly tokenBudget: number;
	readonly permissionPolicy: PermissionPolicy;
	readonly timeoutMinutes: number;
	readonly briefingTokenBudget: number;
	readonly outputMaxLines: number;
	readonly followMode: boolean;
	readonly addWorktreesToWorkspace: boolean;
	readonly executionGuard: boolean;
	readonly autoRoute: boolean;
}

export const RECOMMENDED_SETTINGS: Readonly<Record<ActionPlatformTaskSettings, unknown>> = {
	[ActionPlatformTaskSettings.AppRefreshInterval]: 15,
	[ActionPlatformTaskSettings.PipelinesLogMaxLines]: 20000,
	[ActionPlatformTaskSettings.BaseBranch]: 'develop',
	[ActionPlatformTaskSettings.BranchPattern]: 'feature/{issue}-{slug}',
	[ActionPlatformTaskSettings.BranchPatternNoIssue]: 'feature/{slug}',
	[ActionPlatformTaskSettings.CreateIssue]: true,
	[ActionPlatformTaskSettings.WorktreeFolder]: '.worktrees',
	[ActionPlatformTaskSettings.MaxRetries]: 6,
	[ActionPlatformTaskSettings.CiPollInterval]: 20,
	[ActionPlatformTaskSettings.QualityChecks]: true,
	[ActionPlatformTaskSettings.Autonomous]: false,
	[ActionPlatformTaskSettings.AutoReview]: true,
	[ActionPlatformTaskSettings.AutoDeploy]: false,
	[ActionPlatformTaskSettings.DeployScope]: '',
	[ActionPlatformTaskSettings.TokenBudget]: 0,
	[ActionPlatformTaskSettings.DefaultProvider]: '',
	[ActionPlatformTaskSettings.Models]: {},
	[ActionPlatformTaskSettings.MaxParallel]: 3,
	[ActionPlatformTaskSettings.PermissionPolicy]: 'recommended',
	[ActionPlatformTaskSettings.TimeoutMinutes]: 60,
	[ActionPlatformTaskSettings.BriefingTokenBudget]: 12000,
	[ActionPlatformTaskSettings.OutputMaxLines]: 10000,
	[ActionPlatformTaskSettings.FollowMode]: false,
	[ActionPlatformTaskSettings.AddWorktreesToWorkspace]: true,
	[ActionPlatformTaskSettings.FollowMaxPreviewTabs]: 3,
	[ActionPlatformTaskSettings.WatcherExcludes]: ['node_modules', '.git', 'dist', 'build', 'out'],
	[ActionPlatformTaskSettings.ExecutionGuard]: true,
	[ActionPlatformTaskSettings.AutoRoute]: false,
	[ActionPlatformTaskSettings.OutputRetentionLines]: 5000,
	[ActionPlatformTaskSettings.OutputRetentionDays]: 14,
};

export function isOwnedSetting(key: string): boolean {
	return key.startsWith('actionPlatform.agents.') || key.startsWith('actionPlatform.tasks.');
}

export function resetToRecommended(): ReadonlyArray<readonly [string, unknown]> {
	return Object.entries(RECOMMENDED_SETTINGS).filter(([key]) => isOwnedSetting(key));
}

export function firstDetected(clis: readonly ICliDetection[]): AgentCliId | undefined {
	return AGENT_CLIS.find(id => clis.some(cli => cli.id === id && cli.installed));
}

const ROUTE_TABLE: readonly Omit<IRouteCandidate, 'available'>[] = [
	{ provider: 'claude', model: 'haiku', tier: 'low', costPerMillionTokens: 1 },
	{ provider: 'claude', model: 'sonnet', tier: 'medium', costPerMillionTokens: 3 },
	{ provider: 'claude', model: 'opus', tier: 'high', costPerMillionTokens: 15 },
	{ provider: 'codex', model: '', tier: 'high', costPerMillionTokens: 10 },
	{ provider: 'gemini', model: '', tier: 'medium', costPerMillionTokens: 2.5 },
	{ provider: 'copilot', model: '', tier: 'medium', costPerMillionTokens: 3 },
];

/**
 * Router candidates for the detected CLIs, with rough list prices per million tokens. An empty model keeps the CLI default.
 */
export function routeCandidates(clis: readonly ICliDetection[]): IRouteCandidate[] {
	return ROUTE_TABLE.map(entry => ({ ...entry, available: clis.some(cli => cli.id === entry.provider && cli.installed) }));
}

export type SettingsReader = (key: ActionPlatformTaskSettings) => unknown;

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(Math.round(value), min), max) : fallback;
}

function asString(value: unknown, fallback: string): string {
	return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export function resolveDefaults(read: SettingsReader, clis: readonly ICliDetection[]): ITaskDefaults {
	const configured = read(ActionPlatformTaskSettings.DefaultProvider);
	const installed = (id: unknown) => clis.some(cli => cli.id === id && cli.installed);
	const provider = typeof configured === 'string' && (AGENT_CLIS as readonly string[]).includes(configured) && (installed(configured) || !clis.length)
		? configured as AgentCliId
		: firstDetected(clis);
	const rawModels = read(ActionPlatformTaskSettings.Models);
	const models: Partial<Record<AgentCliId, string>> = {};

	if (rawModels && typeof rawModels === 'object') {
		for (const id of AGENT_CLIS) {
			const value = (rawModels as Record<string, unknown>)[id];

			if (typeof value === 'string' && value.trim()) {
				models[id] = value.trim();
			}
		}
	}

	const policy = read(ActionPlatformTaskSettings.PermissionPolicy);
	const autonomous = read(ActionPlatformTaskSettings.Autonomous) === true;

	return {
		provider,
		models,
		maxParallel: asNumber(read(ActionPlatformTaskSettings.MaxParallel), 3, 1, 16),
		baseBranch: asString(read(ActionPlatformTaskSettings.BaseBranch), 'develop'),
		branchPattern: asString(read(ActionPlatformTaskSettings.BranchPattern), 'feature/{issue}-{slug}'),
		branchPatternNoIssue: asString(read(ActionPlatformTaskSettings.BranchPatternNoIssue), 'feature/{slug}'),
		createIssue: read(ActionPlatformTaskSettings.CreateIssue) !== false,
		worktreeFolder: asString(read(ActionPlatformTaskSettings.WorktreeFolder), '.worktrees'),
		maxRetries: asNumber(read(ActionPlatformTaskSettings.MaxRetries), 6, 0, 20),
		ciPollInterval: asNumber(read(ActionPlatformTaskSettings.CiPollInterval), 20, 5, 600),
		qualityChecks: autonomous || read(ActionPlatformTaskSettings.QualityChecks) !== false,
		autonomous,
		autoReview: autonomous || read(ActionPlatformTaskSettings.AutoReview) !== false,
		autoDeploy: autonomous || read(ActionPlatformTaskSettings.AutoDeploy) === true,
		deployScope: asString(read(ActionPlatformTaskSettings.DeployScope), ''),
		tokenBudget: asNumber(read(ActionPlatformTaskSettings.TokenBudget), 0, 0, 1_000_000_000),
		permissionPolicy: autonomous ? 'allowAll' : policy === 'strict' || policy === 'allowAll' ? policy : 'recommended',
		timeoutMinutes: asNumber(read(ActionPlatformTaskSettings.TimeoutMinutes), 60, 1, 24 * 60),
		briefingTokenBudget: asNumber(read(ActionPlatformTaskSettings.BriefingTokenBudget), 12000, 500, 200000),
		outputMaxLines: asNumber(read(ActionPlatformTaskSettings.OutputMaxLines), 10000, 100, 1000000),
		followMode: read(ActionPlatformTaskSettings.FollowMode) === true,
		addWorktreesToWorkspace: read(ActionPlatformTaskSettings.AddWorktreesToWorkspace) !== false,
		executionGuard: read(ActionPlatformTaskSettings.ExecutionGuard) !== false,
		autoRoute: read(ActionPlatformTaskSettings.AutoRoute) === true,
	};
}

export const enum SetupCheckId {
	SignedIn = 'signedIn',
	Workspace = 'workspace',
	Agents = 'agents',
	Mcp = 'mcp',
	Git = 'git',
}

export type SetupCheckStatus = 'pass' | 'warn' | 'fail';

export interface ISetupCheck {
	readonly id: SetupCheckId;
	readonly status: SetupCheckStatus;
	readonly detail: string;
}

export interface ISetupFacts {
	readonly signedIn: boolean;
	readonly scopes: readonly string[];
	readonly root: string | undefined;
	readonly clonedApps: number;
	readonly tools: IToolDetection | undefined;
}

export interface ISetupTexts {
	notSignedIn(): string;
	signedIn(scopes: string): string;
	readOnly(): string;
	noRoot(): string;
	noApps(root: string): string;
	apps(count: number, root: string): string;
	noAgents(): string;
	agents(list: string): string;
	noMcp(): string;
	mcp(version: string, providers: string): string;
	noGit(): string;
	oldGit(version: string): string;
	git(version: string): string;
}

export function setupChecks(facts: ISetupFacts, texts: ISetupTexts): ISetupCheck[] {
	const installed = (facts.tools?.clis ?? []).filter(cli => cli.installed);
	const writable = facts.scopes.includes('write');
	const gitVersion = facts.tools?.git;

	return [
		{
			id: SetupCheckId.SignedIn,
			status: !facts.signedIn ? 'fail' : writable ? 'pass' : 'warn',
			detail: !facts.signedIn ? texts.notSignedIn() : writable ? texts.signedIn(facts.scopes.join(', ')) : texts.readOnly()
		},
		{
			id: SetupCheckId.Workspace,
			status: !facts.root ? 'fail' : facts.clonedApps ? 'pass' : 'warn',
			detail: !facts.root ? texts.noRoot() : facts.clonedApps ? texts.apps(facts.clonedApps, facts.root) : texts.noApps(facts.root)
		},
		{
			id: SetupCheckId.Agents,
			status: installed.length ? 'pass' : 'fail',
			detail: installed.length ? texts.agents(installed.map(cli => `${cli.id} ${cli.version ?? ''}`.trim()).join(', ')) : texts.noAgents()
		},
		{
			id: SetupCheckId.Mcp,
			status: facts.tools?.actionPlatform && installed.length ? 'pass' : 'warn',
			detail: facts.tools?.actionPlatform ? texts.mcp(facts.tools.actionPlatform, installed.map(cli => cli.id).join(', ')) : texts.noMcp()
		},
		{
			id: SetupCheckId.Git,
			status: !gitVersion ? 'fail' : gitSupportsWorktrees(gitVersion) ? 'pass' : 'fail',
			detail: !gitVersion ? texts.noGit() : gitSupportsWorktrees(gitVersion) ? texts.git(gitVersion) : texts.oldGit(gitVersion)
		},
	];
}
