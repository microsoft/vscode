/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { agentSdkSetupStatusKey, type AgentSdkDownloadStatus } from '../../../../../platform/agentHost/common/agentSdkSetup.js';
import type { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { RootState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAgentSdkSetupService } from '../../browser/agentSdkSetupService.js';
import { ICodexAccountService } from '../../browser/codexAccountService.js';

suite('AgentSdkSetupService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createFixture() {
		const onDidChange = store.add(new Emitter<RootState>());
		const createState = (download: AgentSdkDownloadStatus, values: Record<string, unknown> = {}): RootState => ({
			agents: [],
			config: { schema: { type: 'object', properties: {} }, values: { ...values, [agentSdkSetupStatusKey('codex')]: { download } } },
		});
		const initialState = createState('downloadOnUse');
		const agentHost = new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = Event.None;
			override readonly rootState: IAgentSubscription<RootState> = {
				value: initialState,
				verifiedValue: initialState,
				onDidChange: onDidChange.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			};
			override dispatch(): void { /* The host responds through its root state. */ }
		}();
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IAgentSdkSetupService)?.[1];
		assert.ok(descriptor);
		const services = new ServiceCollection(
			[IAgentSdkSetupService, descriptor],
			[IAgentHostService, agentHost],
			[ITelemetryService, NullTelemetryService],
			[ILogService, new NullLogService()],
			[IOpenerService, NullOpenerService],
			[ICommandService, new class extends mock<ICommandService>() { }()],
			[ICodexAccountService, new class extends mock<ICodexAccountService>() { }()],
		);
		const instantiationService = store.add(new InstantiationService(services, true));
		const service = instantiationService.invokeFunction(accessor => accessor.get(IAgentSdkSetupService));
		return {
			service,
			update: (download: AgentSdkDownloadStatus, values?: Record<string, unknown>) => onDidChange.fire(createState(download, values)),
		};
	}

	test('keeps a download request pending through unrelated host updates', () => {
		const { service, update } = createFixture();
		service.requestDownload('codex');
		update('downloadOnUse', { unrelated: true });
		assert.strictEqual(service.isDownloadPending('codex'), true);

		update('downloading');
		assert.strictEqual(service.isDownloadPending('codex'), false);
		update('notDownloaded');
		assert.strictEqual(service.isDownloadPending('codex'), false);
	});

	test('clears a pending request when the host reports that the SDK is ready', () => {
		const { service, update } = createFixture();
		service.requestDownload('codex');
		update('ready');
		assert.strictEqual(service.isDownloadPending('codex'), false);
	});
});
