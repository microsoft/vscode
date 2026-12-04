/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { observableValue } from '../../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import type { ErrorInfo } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AgentHostModelCatalogErrorNotification } from '../../../browser/agentSessions/agentHost/agentHostModelCatalogErrorNotification.js';
import { type IChatInputNotification, IChatInputNotificationService } from '../../../browser/widget/input/chatInputNotificationService.js';

suite('AgentHostModelCatalogErrorNotification', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the host error in the agent\'s sessions until it clears', () => {
		const calls: (Pick<IChatInputNotification, 'id' | 'message' | 'description' | 'sessionTypes'> | string)[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatInputNotificationService, {
			setNotification: (notification: IChatInputNotification) => calls.push({ id: notification.id, message: notification.message, description: notification.description, sessionTypes: notification.sessionTypes }),
			deleteNotification: (id: string) => calls.push(`delete ${id}`),
		});
		const error = observableValue<ErrorInfo | undefined>('error', undefined);
		const notification = instantiationService.createInstance(AgentHostModelCatalogErrorNotification, 'agent-host-copilotcli', error);

		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		// The same message again leaves a dismissed notification dismissed.
		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		error.set(undefined, undefined);
		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		notification.dispose();

		const shown = { id: 'agentHost.modelCatalogError.agent-host-copilotcli', message: 'Models couldn\'t be loaded', description: 'Install OpenSSL 3.', sessionTypes: ['agent-host-copilotcli'] };
		assert.deepStrictEqual(calls, [
			shown,
			'delete agentHost.modelCatalogError.agent-host-copilotcli',
			shown,
			'delete agentHost.modelCatalogError.agent-host-copilotcli',
		]);
	});
});
