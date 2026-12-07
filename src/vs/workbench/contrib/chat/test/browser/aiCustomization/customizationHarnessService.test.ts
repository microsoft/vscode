/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { ActiveChatSessionService } from '../../../browser/activeChatSessionService.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { CustomizationHarnessServiceBase, ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import { Target } from '../../../common/promptSyntax/promptTypes.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { MockPromptsService } from '../../common/promptSyntax/service/mockPromptsService.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { IAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';

suite('CustomizationHarnessService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('observes changes within one widget and clears the session identity for an unbound composer or removed widget', () => {
		const changed = disposables.add(new Emitter<void>());
		const removed = disposables.add(new Emitter<IChatWidget>());
		let resource = URI.parse('agent-host-copilotcli:/first');
		let pending: IChatWidget['input']['pendingDelegationTarget'] = undefined;
		const input = upcastPartial<IChatWidget['input']>({ get pendingDelegationTarget() { return pending; } });
		const widget = upcastPartial<IChatWidget>({
			input,
			get viewModel() { return upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource: resource }); },
		});
		let focused: IChatWidget | undefined = widget;
		const service = disposables.add(new ActiveChatSessionService(
			upcastPartial<IChatWidgetService>({
				onDidChangeFocusedSession: changed.event, onDidRemoveWidget: removed.event,
				get lastFocusedWidget() { return focused; },
			}),
			upcastPartial<IAgentHostUntitledProvisionalSessionService>({ onDidChange: Event.None }),
			upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, getWorkspace: () => testWorkspace(URI.file('/project')) }),
			upcastPartial<IAgentHostCustomizationService>({ onDidChangeCustomizations: Event.None, getClientWorkingDirectoryUris: () => [] }),
		));
		const states: { resource: string | undefined; sessionType: string | undefined }[] = [];
		disposables.add(autorun(reader => {
			const context = service.activeContext.read(reader);
			states.push({ resource: context?.sessionResource?.toString(), sessionType: context?.sessionType });
		}));
		resource = URI.parse('agent-host-claude:/second');
		changed.fire();
		pending = 'agent-host-copilotcli';
		changed.fire();
		focused = undefined;
		removed.fire(widget);
		assert.deepStrictEqual(states, [
			{ resource: 'agent-host-copilotcli:/first', sessionType: 'agent-host-copilotcli' },
			{ resource: 'agent-host-claude:/second', sessionType: 'agent-host-claude' },
			{ resource: undefined, sessionType: 'agent-host-copilotcli' },
			{ resource: undefined, sessionType: undefined },
		]);
	});

	test('tracks the focused chat session harness', () => {
		const focusedSessionChanged = disposables.add(new Emitter<void>());
		const provisionalSessionChanged = disposables.add(new Emitter<URI>());
		let sessionResource = URI.parse('vscode-chat-session://local/session');
		const widget = new class extends mock<IChatWidget>() {
			override readonly input = upcastPartial<IChatWidget['input']>({});
			override get viewModel(): IChatWidget['viewModel'] {
				return new class extends mock<NonNullable<IChatWidget['viewModel']>>() {
					override readonly sessionResource = sessionResource;
				}();
			}
		}();
		const widgetService = new class extends mock<IChatWidgetService>() {
			override readonly onDidChangeFocusedSession = focusedSessionChanged.event;
			override readonly onDidRemoveWidget = Event.None;
			override get lastFocusedWidget(): IChatWidget {
				return widget;
			}
			override getWidgetBySessionResource(): IChatWidget | undefined {
				return undefined;
			}
		}();
		const provisionalSessionService = new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
			override readonly onDidChange = provisionalSessionChanged.event;
			override get(resource: URI) { return URI.parse(resource.path === '/unrelated' ? 'agent-host-copilotcli:/other-backend' : 'agent-host-copilotcli:/backend'); }
		}();
		const activeChatSessionService = disposables.add(new ActiveChatSessionService(
			widgetService, provisionalSessionService,
			upcastPartial<IWorkspaceContextService>({ onDidChangeWorkspaceFolders: Event.None, getWorkspace: () => testWorkspace() }),
			upcastPartial<IAgentHostCustomizationService>({ onDidChangeCustomizations: Event.None, getClientWorkingDirectoryUris: () => [] }),
		));
		const service: ICustomizationHarnessService = disposables.add(new CustomizationHarnessServiceBase([], SessionType.Local, new MockPromptsService(), activeChatSessionService.activeContext));
		disposables.add(service.registerExternalHarness({
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: ThemeIcon.fromId('copilot'),
			customAgentTarget: Target.GitHubCopilot,
		}));
		sessionResource = URI.parse('agent-host-copilotcli:/untitled-2');
		focusedSessionChanged.fire();
		provisionalSessionChanged.fire(sessionResource);
		provisionalSessionChanged.fire(URI.parse('agent-host-copilotcli:/unrelated'));
		const beforeRebind = activeChatSessionService.activeContext.get()?.sessionResource?.toString();
		provisionalSessionChanged.fire(URI.parse('agent-host-copilotcli:/session'));

		assert.deepStrictEqual({
			beforeRebind,
			activeHarness: service.activeHarness.get(),
			activeSessionResource: service.activeSessionResource.get().toString(),
			resolvedSessionResource: service.getSessionResourceForHarness('agent-host-copilotcli').toString(),
			activeTarget: service.getActiveDescriptor().customAgentTarget,
		}, {
			beforeRebind: 'agent-host-copilotcli:/untitled-2',
			activeHarness: 'agent-host-copilotcli',
			activeSessionResource: 'agent-host-copilotcli:/session',
			resolvedSessionResource: 'agent-host-copilotcli:/session',
			activeTarget: Target.GitHubCopilot,
		});
	});
});
