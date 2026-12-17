/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SessionType } from '../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IPromptsService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { SessionsCustomizationHarnessService } from '../../browser/customizationHarnessService.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatSessionContext, IActiveChatSessionService } from '../../../../../workbench/contrib/chat/common/activeChatSessionService.js';

suite('SessionsCustomizationHarnessService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createPromptsService(): IPromptsService {
		return new class extends mock<IPromptsService>() {
			override readonly onDidChangeSlashCommands = Event.None;
			override readonly onDidChangeCustomAgents = Event.None;
		}();
	}

	test('does not register the Local harness', () => {
		const service = disposables.add(new SessionsCustomizationHarnessService(createPromptsService(), upcastPartial<IActiveChatSessionService>({ activeContext: constObservable(undefined) })));

		assert.deepStrictEqual({
			availableHarnesses: service.availableHarnesses.get().map(harness => harness.id),
			localHarness: service.findHarnessById(SessionType.Local),
		}, {
			availableHarnesses: [],
			localHarness: undefined,
		});
	});

	test('follows the current context instead of selecting the first registered provider or retaining a stale session', () => {
		const context = observableValue<IChatSessionContext | undefined>(disposables, undefined);
		const service = disposables.add(new SessionsCustomizationHarnessService(createPromptsService(), upcastPartial<IActiveChatSessionService>({ activeContext: context })));
		disposables.add(service.registerExternalHarness({
			id: 'copilotcli',
			label: 'Copilot CLI',
			icon: Codicon.copilot,
		}));

		const unbound = service.activeHarness.get();
		const resource = URI.parse('copilotcli:/draft');
		context.set({ sessionResource: resource }, undefined);
		const bound = service.activeSessionResource.get();
		const binding = disposables.add(service.bindSession(resource));
		context.set({ sessionResource: undefined, labels: { environment: 'Another Host' } }, undefined);
		const pinned = service.activeSessionResource.get();
		binding.dispose();
		assert.deepStrictEqual({
			unbound,
			bound,
			pinned,
			activeHarness: service.activeHarness.get(),
			availableHarnesses: service.availableHarnesses.get().map(harness => harness.id),
		}, {
			unbound: '',
			bound: resource,
			pinned: resource,
			activeHarness: '',
			availableHarnesses: ['copilotcli'],
		});
	});
});
