/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableFromEventOpts, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { getAgentHostSessionResource } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { getMainWindowHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { ISessionPorts, ISessionPortsProvider, ISessionPortsService } from '../../../../services/sessions/common/sessionPorts.js';

/**
 * The forwarded ports of the session a window currently shows, from the first provider that provides them.
 *
 * Like the session's history, the ports are read once each time a session opens, and when its ports become
 * known or change, such as when port forwarding is turned on. Ending a turn or showing a Ports view doesn't
 * read them.
 */
export class SessionPortsService extends Disposable implements ISessionPortsService {

	declare readonly _serviceBrand: undefined;

	readonly current: IObservable<ISessionPorts | undefined>;

	private readonly _providers = observableValue<readonly ISessionPortsProvider[]>(this, []);

	constructor(currentSessionResource: IObservable<URI | undefined>) {
		super();

		this.current = derived(this, reader => {
			const resource = currentSessionResource.read(reader);
			return resource && this.getPorts(resource, reader);
		});

		let opened: { readonly resource: string; readonly ports: ISessionPorts } | undefined;
		this._register(autorun(reader => {
			const resource = currentSessionResource.read(reader)?.toString();
			const ports = this.current.read(reader);
			if (!resource || !ports) {
				opened = undefined;
			} else if (opened?.resource !== resource || opened.ports !== ports) {
				opened = { resource, ports };
				ports.refresh();
			}
		}));
	}

	getPorts(sessionResource: URI, reader: IReader | undefined): ISessionPorts | undefined {
		for (const provider of this._providers.read(reader)) {
			const ports = provider.getPorts(sessionResource, reader);
			if (ports) {
				return ports;
			}
		}
		return undefined;
	}

	registerProvider(provider: ISessionPortsProvider): IDisposable {
		this._providers.set([...this._providers.get(), provider], undefined);
		return toDisposable(() => this._providers.set(this._providers.get().filter(candidate => candidate !== provider), undefined));
	}
}

/** The ports of the session in the main window of the Agents window. */
export class MainWindowSessionPortsService extends SessionPortsService {
	constructor(@ISessionHostService sessionHostService: ISessionHostService) {
		const session = getMainWindowHost(sessionHostService).session;
		super(derived(reader => session.read(reader)?.resource));
	}
}

/**
 * The ports of the session in the chat that last had focus, for an editor window, whose chats can show sessions
 * that no session host shows, such as those of the Chat view.
 */
export class FocusedChatSessionPortsService extends SessionPortsService {
	constructor(@IChatWidgetService chatWidgetService: IChatWidgetService) {
		// A subagent editor of a session has its own URI, but shares the ports of the session that owns it.
		super(observableFromEventOpts({ equalsFn: isEqual }, chatWidgetService.onDidChangeFocusedSession, () => {
			const resource = chatWidgetService.lastFocusedWidget?.viewModel?.sessionResource;
			return resource && getAgentHostSessionResource(resource);
		}));
	}
}
