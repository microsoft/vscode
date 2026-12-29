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
		const sessionType = 'remote-aG9zdC5leGFtcGxlOjgwODA-copilotcli';
		const calls: (Pick<IChatInputNotification, 'id' | 'message' | 'description' | 'sessionTypes'> | string)[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatInputNotificationService, {
			setNotification: (notification: IChatInputNotification) => calls.push({ id: notification.id, message: notification.message, description: notification.description, sessionTypes: notification.sessionTypes }),
			deleteNotification: (id: string) => calls.push(`delete ${id}`),
		});
		const error = observableValue<ErrorInfo | undefined>('error', undefined);
		const notification = instantiationService.createInstance(AgentHostModelCatalogErrorNotification, sessionType, error);

		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		// The same message again leaves a dismissed notification dismissed.
		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		error.set(undefined, undefined);
		error.set({ errorType: 'openSslUnavailable', message: 'Install OpenSSL 3.' }, undefined);
		notification.dispose();

		// The id is sent with notification telemetry, so it must not contain the remote host's address.
		const id = typeof calls[0] === 'object' ? calls[0].id : '';
		const shown = { id, message: 'Models couldn\'t be loaded', description: 'Install OpenSSL 3.', sessionTypes: [sessionType] };
		assert.deepStrictEqual({ idHasSessionType: id.includes(sessionType), calls }, {
			idHasSessionType: false,
			calls: [shown, `delete ${id}`, shown, `delete ${id}`],
		});
	});
});
