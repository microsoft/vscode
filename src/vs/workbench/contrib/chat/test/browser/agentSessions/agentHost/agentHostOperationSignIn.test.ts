/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isCancellationError } from '../../../../../../../base/common/errors.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import type { AuthenticateParams, AuthenticateResult } from '../../../../../../../platform/agentHost/common/agent.js';
import { IAgentConnection } from '../../../../../../../platform/agentHost/common/agentService.js';
import type { ProtectedResourceMetadata } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAuthenticationService } from '../../../../../../services/authentication/common/authentication.js';
import { CHAT_SETUP_ACTION_ID } from '../../../../browser/actions/chatActions.js';
import { AgentHostOperationSignIn } from '../../../../browser/agentSessions/agentHost/agentHostOperationSignIn.js';
import { IRemoteAgentHostConnectionCustomizationService } from '../../../../browser/remoteAgentHost/remoteAgentHostConnectionCustomization.js';

suite('AgentHostOperationSignIn', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('closing the sign-in dialog stops signing in without opening a dialog for the remaining resources', async () => {
		const instantiation = store.add(new TestInstantiationService());
		const prompts: string[] = [];
		instantiation.stub(ICommandService, new class extends mock<ICommandService>() {
			// The setup command reports a closed dialog without a result.
			override async executeCommand<R>(commandId: string): Promise<R | undefined> {
				prompts.push(commandId);
				return undefined;
			}
		}());
		instantiation.stub(IAuthenticationService, new class extends mock<IAuthenticationService>() { }());
		instantiation.stub(IDefaultAccountService, new class extends mock<IDefaultAccountService>() {
			override readonly currentDefaultAccount = null;
		}());
		instantiation.stub(ILogService, new NullLogService());
		instantiation.stub(ITelemetryService, NullTelemetryService);
		instantiation.stub(IConfigurationService, new TestConfigurationService());
		instantiation.stub(IRemoteAgentHostConnectionCustomizationService, new class extends mock<IRemoteAgentHostConnectionCustomizationService>() { }());
		const forwarded: string[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override async authenticate(params: AuthenticateParams): Promise<AuthenticateResult> {
				forwarded.push(params.resource);
				return { authenticated: true };
			}
		}();
		const resource = (scope: string): ProtectedResourceMetadata => ({
			resource: `https://api.example.com/${scope}`,
			authorization_servers: ['https://example.com/login/oauth'],
			scopes_supported: [scope],
		});

		const signIn = instantiation.createInstance(AgentHostOperationSignIn, undefined);
		await assert.rejects(signIn.signIn(connection, [resource('repo'), resource('workflow')], () => true), isCancellationError);
		assert.deepStrictEqual({ prompts, forwarded }, { prompts: [CHAT_SETUP_ACTION_ID], forwarded: [] });
	});
});
