/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IAgentHostStartupPerformance, NullAgentHostStartupPerformance } from '../../../node/agentHostStartupPerformance.js';
import { Event } from '../../../../../base/common/event.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { CodexSessionConfigKey, collaborationModeKind, getCodexAutonomousSessionConfig, migrateCodexPermissionValues, narrowAdditionalDirectories, narrowApprovalPolicy, narrowBoolean, narrowCodexPermissionsPreset, narrowPersonality, narrowReasoningEffort, narrowReasoningSummary, narrowSandboxMode, narrowWebSearchMode, presetForResolvedPermissions, resolveCodexPermissions, resolveCodexPermissionsPreset, restrictCodexPermissions } from '../../../node/codex/codexSessionConfigKeys.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../telemetry/common/telemetryUtils.js';
import { ISessionDataService } from '../../../common/sessionDataService.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from '../../../node/agentHostFileEditCoordinator.js';
import { CodexAgent } from '../../../node/codex/codexAgent.js';
import { ICodexProxyService } from '../../../node/codex/codexProxyService.js';
import { IAgentConfigurationService } from '../../../node/agentConfigurationService.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../../node/shared/worktreeIsolation.js';
import { IAgentHostCustomizationEnablementService } from '../../../node/agentHostCustomizationEnablementService.js';
import { IAgentSdkDownloader } from '../../../node/agentSdkDownloader.js';
import { RecordingAgentSdkDownloader } from '../testAgentSdkDownloader.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../../common/agentHostCheckpointService.js';
import { ICopilotApiService } from '../../../node/shared/copilotApiService.js';
import { SessionConfigKey } from '../../../common/sessionConfigKeys.js';
import { IAgentHostOTelService } from '../../../common/otel/agentHostOTelService.js';
import { IAgentHostSessionTitleSignal } from '../../../node/agentHostSessionTitleSignal.js';
import { createNoopCustomizationEnablementService } from '../testCustomizationEnablementService.js';
import { IAgentHostGitHubEndpointService } from '../../../node/agentHostGitHubEndpointService.js';
import { IAgentHostProxyResolver } from '../../../node/agentHostProxyResolver.js';
import { createTestGitHubEndpointService } from '../testGitHubEndpointService.js';
import { createTestAgentHostProxyResolver } from '../agentServiceTestUtils.js';

function createAgent(disposables: Pick<DisposableStore, 'add'>): CodexAgent {
	const instantiationService = new TestInstantiationService();
	const logService = new NullLogService();
	instantiationService.stub(ISessionDataService, { _serviceBrand: undefined });
	instantiationService.stub(IAgentHostFileEditCoordinator, disposables.add(new AgentHostFileEditCoordinator()));
	instantiationService.stub(ICopilotApiService, { _serviceBrand: undefined });
	instantiationService.stub(ICodexProxyService, { _serviceBrand: undefined });
	instantiationService.stub(IAgentConfigurationService, {
		_serviceBrand: undefined,
		onDidRootConfigChange: Event.None,
		onDidChatConfigChange: Event.None,
		getRootValue: () => undefined,
	});
	instantiationService.stub(IAgentHostWorktreeIsolation, new NullAgentHostWorktreeIsolation());
	instantiationService.stub(IAgentHostStartupPerformance, NullAgentHostStartupPerformance);
	instantiationService.stub(IAgentHostCustomizationEnablementService, createNoopCustomizationEnablementService());
	instantiationService.stub(IAgentSdkDownloader, new RecordingAgentSdkDownloader());
	instantiationService.stub(IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE);
	instantiationService.stub(IAgentHostOTelService, { _serviceBrand: undefined, getNativeSdkTelemetryConfig: async () => undefined });
	instantiationService.stub(IAgentHostSessionTitleSignal, { _serviceBrand: undefined, onDidChangeSessionTitle: Event.None });
	instantiationService.stub(IAgentHostGitHubEndpointService, createTestGitHubEndpointService());
	instantiationService.stub(IAgentHostProxyResolver, createTestAgentHostProxyResolver());
	instantiationService.stub(IProductService, { _serviceBrand: undefined, version: '1.0.0-test' } as IProductService);
	instantiationService.stub(INativeEnvironmentService, { userHome: URI.file('/tmp') });
	instantiationService.stub(ILogService, logService);
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	return disposables.add(instantiationService.createInstance(CodexAgent));
}

suite('codexSessionConfigKeys', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('selects provider-native autonomous session config and respects policy', () => {
		assert.deepStrictEqual({
			selected: getCodexAutonomousSessionConfig(false),
			restricted: getCodexAutonomousSessionConfig(true),
		}, {
			selected: { [CodexSessionConfigKey.PermissionsPreset]: 'auto-review' },
			restricted: undefined,
		});
	});

	test('narrows valid values and rejects invalid values', () => {
		assert.deepStrictEqual({
			approvalPolicy: [narrowApprovalPolicy('never'), narrowApprovalPolicy('on-request'), narrowApprovalPolicy('nope')],
			sandboxMode: [narrowSandboxMode('read-only'), narrowSandboxMode('workspace-write'), narrowSandboxMode('folder')],
			permissionsPreset: [narrowCodexPermissionsPreset('default'), narrowCodexPermissionsPreset('full-access'), narrowCodexPermissionsPreset('yolo')],
			additionalDirectories: [narrowAdditionalDirectories(['/tmp/a', '', 1, '/tmp/b']), narrowAdditionalDirectories('nope')],
			boolean: [narrowBoolean(true), narrowBoolean(false), narrowBoolean('true')],
			webSearchMode: [narrowWebSearchMode('disabled'), narrowWebSearchMode('cached'), narrowWebSearchMode('online')],
			reasoningEffort: [narrowReasoningEffort('minimal'), narrowReasoningEffort('medium'), narrowReasoningEffort('max'), narrowReasoningEffort('ultra'), narrowReasoningEffort('extreme')],
			personality: [narrowPersonality('friendly'), narrowPersonality('pragmatic'), narrowPersonality('grumpy')],
			reasoningSummary: [narrowReasoningSummary('auto'), narrowReasoningSummary('detailed'), narrowReasoningSummary('verbose')],
			collaborationMode: [collaborationModeKind('plan'), collaborationModeKind('interactive'), collaborationModeKind(undefined)],
		}, {
			approvalPolicy: ['never', 'on-request', undefined],
			sandboxMode: ['read-only', 'workspace-write', undefined],
			permissionsPreset: ['default', 'full-access', undefined],
			additionalDirectories: [['/tmp/a', '/tmp/b'], undefined],
			boolean: [true, false, undefined],
			webSearchMode: ['disabled', 'cached', undefined],
			reasoningEffort: ['minimal', 'medium', 'max', 'ultra', undefined],
			personality: ['friendly', 'pragmatic', undefined],
			reasoningSummary: ['auto', 'detailed', undefined],
			collaborationMode: ['plan', 'default', 'default'],
		});
	});

	test('expands permissions presets and falls back to legacy axes', () => {
		const legacyDefaults = { approvalPolicy: 'on-request' as const, sandboxMode: 'workspace-write' as const };
		assert.deepStrictEqual({
			presets: {
				default: resolveCodexPermissionsPreset('default'),
				autoReview: resolveCodexPermissionsPreset('auto-review'),
				fullAccess: resolveCodexPermissionsPreset('full-access'),
			},
			// A stored preset is the source of truth and expands to all three axes.
			fromPreset: resolveCodexPermissions({ [CodexSessionConfigKey.PermissionsPreset]: 'full-access' }, legacyDefaults),
			// Without a preset, legacy per-axis keys are honored with a `user` reviewer.
			fromLegacyKeys: resolveCodexPermissions({ [CodexSessionConfigKey.SandboxMode]: 'read-only', [CodexSessionConfigKey.ApprovalPolicy]: 'never' }, legacyDefaults),
			// Empty config falls back entirely to the provided defaults.
			fromDefaults: resolveCodexPermissions(undefined, legacyDefaults),
		}, {
			presets: {
				default: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalsReviewer: 'user' },
				autoReview: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalsReviewer: 'auto_review' },
				fullAccess: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalsReviewer: 'user' },
			},
			fromPreset: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalsReviewer: 'user' },
			fromLegacyKeys: { approvalPolicy: 'never', sandboxMode: 'read-only', approvalsReviewer: 'user' },
			fromDefaults: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalsReviewer: 'user' },
		});
	});

	test('managed auto-approval restriction downgrades elevated permissions and preserves stricter ones', () => {
		const restrict = (resolved: ReturnType<typeof resolveCodexPermissionsPreset>) => restrictCodexPermissions(resolved, true);
		assert.deepStrictEqual({
			unrestricted: restrictCodexPermissions(resolveCodexPermissionsPreset('full-access'), false),
			fullAccess: restrict(resolveCodexPermissionsPreset('full-access')),
			autoReview: restrict(resolveCodexPermissionsPreset('auto-review')),
			readOnlyNever: restrict({ approvalPolicy: 'never', sandboxMode: 'read-only', approvalsReviewer: 'user' }),
			untrusted: restrict({ approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access', approvalsReviewer: 'auto_review' }),
		}, {
			unrestricted: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalsReviewer: 'user' },
			fullAccess: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalsReviewer: 'user' },
			autoReview: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalsReviewer: 'user' },
			readOnlyNever: { approvalPolicy: 'never', sandboxMode: 'read-only', approvalsReviewer: 'user' },
			untrusted: { approvalPolicy: 'untrusted', sandboxMode: 'workspace-write', approvalsReviewer: 'user' },
		});
	});

	test('resolveChatConfig exposes a single permissions-preset chip', async () => {
		const agent = createAgent(disposables);

		const defaulted = await agent.resolveChatConfig({ config: {} });
		const fullAccess = await agent.resolveChatConfig({ config: { [CodexSessionConfigKey.PermissionsPreset]: 'full-access' } });

		assert.deepStrictEqual({
			// The visible schema is reduced to Mode + one permissions preset + Permissions,
			// plus platform-owned transient config hidden from the picker.
			schemaProperties: Object.keys(defaulted.schema.properties).sort(),
			// Codex drops "Autopilot" (no native equivalent — it would duplicate
			// "Interactive"), so the Mode picker offers only interactive + plan.
			modeEnum: defaulted.schema.properties[SessionConfigKey.Mode].enum,
			defaultedValues: {
				mode: defaulted.values[SessionConfigKey.Mode],
				preset: defaulted.values[CodexSessionConfigKey.PermissionsPreset],
			},
			// The preset is session-mutable and echoed back unchanged.
			fullAccessPreset: fullAccess.values[CodexSessionConfigKey.PermissionsPreset],
		}, {
			schemaProperties: [SessionConfigKey.Mode, CodexSessionConfigKey.PermissionsPreset, SessionConfigKey.Permissions, SessionConfigKey.SensitiveEditLocations].sort(),
			modeEnum: ['interactive', 'plan'],
			defaultedValues: { mode: 'interactive', preset: 'default' },
			fullAccessPreset: 'full-access',
		});
	});

	test('a chat may set its own mode, permissions preset and tool permissions', async () => {
		const agent = createAgent(disposables);
		const { schema } = await agent.resolveChatConfig({ config: {} });
		assert.deepStrictEqual(Object.keys(schema.properties).filter(key => schema.properties[key].chatMutable).sort(), [SessionConfigKey.Mode, CodexSessionConfigKey.PermissionsPreset, SessionConfigKey.Permissions].sort());
	});

	test('resolveChatConfig describes workspace-scoped default permissions', async () => {
		const agent = createAgent(disposables);
		const { schema } = await agent.resolveChatConfig({ config: {} });
		const permissions = schema.properties[CodexSessionConfigKey.PermissionsPreset];

		assert.deepStrictEqual(permissions.enum?.map((value, index) => ({
			value,
			description: permissions.enumDescriptions?.[index],
		})), [
			{ value: 'default', description: 'Codex can read and edit workspace files and run routine local commands under the platform sandbox. It asks before using the internet or requesting broader access.' },
			{ value: 'auto-review', description: 'Same sandboxed access as Default, but approval requests are routed through the auto-reviewer instead of prompting you.' },
			{ value: 'full-access', description: 'Codex can edit files outside the workspace and use the internet without asking. Use only when you want full machine access.' },
		]);
	});

	test('inverts presets and migrates legacy axes without escalating', () => {
		const defaults = { approvalPolicy: 'on-request' as const, sandboxMode: 'workspace-write' as const };
		assert.deepStrictEqual({
			// Every preset round-trips through expand → invert; a `read-only`
			// sandbox is not representable by any preset.
			invert: {
				default: presetForResolvedPermissions(resolveCodexPermissionsPreset('default')),
				autoReview: presetForResolvedPermissions(resolveCodexPermissionsPreset('auto-review')),
				fullAccess: presetForResolvedPermissions(resolveCodexPermissionsPreset('full-access')),
				readOnly: presetForResolvedPermissions({ approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalsReviewer: 'user' }),
			},
			// An explicit preset is kept verbatim.
			explicit: migrateCodexPermissionValues({ [CodexSessionConfigKey.PermissionsPreset]: 'auto-review' }, defaults),
			// Legacy axes equal to a preset are migrated to it (raw axes dropped).
			migrated: migrateCodexPermissionValues({ [CodexSessionConfigKey.SandboxMode]: 'workspace-write', [CodexSessionConfigKey.ApprovalPolicy]: 'on-request' }, defaults),
			// A legacy `never` + `workspace-write` combo has no exact preset but is
			// snapped onto `default` so the chip and the resolved (on-request) axes
			// stay in sync instead of running without ever prompting.
			snappedDefault: migrateCodexPermissionValues({ [CodexSessionConfigKey.SandboxMode]: 'workspace-write', [CodexSessionConfigKey.ApprovalPolicy]: 'never' }, defaults),
			// A legacy off-preset `danger-full-access` combo is snapped onto
			// `full-access` so the chip honestly reflects the full machine access.
			snappedFullAccess: migrateCodexPermissionValues({ [CodexSessionConfigKey.SandboxMode]: 'danger-full-access', [CodexSessionConfigKey.ApprovalPolicy]: 'on-request' }, defaults),
			// Legacy `read-only` axes are preserved verbatim with NO preset — the
			// escalation the reviewer flagged.
			preserved: migrateCodexPermissionValues({ [CodexSessionConfigKey.SandboxMode]: 'read-only' }, defaults),
			// Empty config resolves to the default preset.
			empty: migrateCodexPermissionValues(undefined, defaults),
		}, {
			invert: { default: 'default', autoReview: 'auto-review', fullAccess: 'full-access', readOnly: undefined },
			explicit: { [CodexSessionConfigKey.PermissionsPreset]: 'auto-review' },
			migrated: { [CodexSessionConfigKey.PermissionsPreset]: 'default' },
			snappedDefault: { [CodexSessionConfigKey.PermissionsPreset]: 'default' },
			snappedFullAccess: { [CodexSessionConfigKey.PermissionsPreset]: 'full-access' },
			preserved: { [CodexSessionConfigKey.ApprovalPolicy]: 'on-request', [CodexSessionConfigKey.SandboxMode]: 'read-only' },
			empty: { [CodexSessionConfigKey.PermissionsPreset]: 'default' },
		});
	});

	test('resolveChatConfig preserves legacy read-only permissions on restore', async () => {
		const agent = createAgent(disposables);
		const legacyDefaults = { approvalPolicy: 'on-request' as const, sandboxMode: 'workspace-write' as const };

		// A pre-preset session persisted only the individual axes (read-only)
		// plus an unrelated non-permission setting.
		const legacy = await agent.resolveChatConfig({
			config: {
				[CodexSessionConfigKey.SandboxMode]: 'read-only',
				[CodexSessionConfigKey.ApprovalPolicy]: 'on-request',
				[CodexSessionConfigKey.ModelReasoningEffort]: 'high',
			},
		});
		// A legacy session whose axes map exactly onto a preset is migrated to it.
		const migratable = await agent.resolveChatConfig({
			config: {
				[CodexSessionConfigKey.SandboxMode]: 'danger-full-access',
				[CodexSessionConfigKey.ApprovalPolicy]: 'never',
			},
		});

		assert.deepStrictEqual({
			// read-only has no equivalent preset: axes preserved, NO preset
			// inserted, and the effective permissions stay read-only.
			legacyPreset: legacy.values[CodexSessionConfigKey.PermissionsPreset],
			legacySandbox: legacy.values[CodexSessionConfigKey.SandboxMode],
			legacyEffective: resolveCodexPermissions(legacy.values, legacyDefaults),
			// Non-permission settings survive the restore round-trip.
			legacyEffort: legacy.values[CodexSessionConfigKey.ModelReasoningEffort],
			// danger-full-access + never == the full-access preset: migrated, raw
			// axes dropped.
			migratablePreset: migratable.values[CodexSessionConfigKey.PermissionsPreset],
			migratableSandbox: migratable.values[CodexSessionConfigKey.SandboxMode],
		}, {
			legacyPreset: undefined,
			legacySandbox: 'read-only',
			legacyEffective: { approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalsReviewer: 'user' },
			legacyEffort: 'high',
			migratablePreset: 'full-access',
			migratableSandbox: undefined,
		});
	});
});
