/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event, Relay } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableFromEventOpts } from '../../../../../base/common/observable.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { GitHubEnvironmentsAvailableContext, IMissionControlAvailabilityService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { isGitHubEnvironmentsHostPolicyDenied, readGitHubEnvironmentsHostPolicyFromRootState, type GitHubEnvironmentsHostPolicyState } from '../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import type { RootState } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';

export class MissionControlAvailabilityService extends Disposable implements IMissionControlAvailabilityService {
	declare readonly _serviceBrand: undefined;
	readonly hostPolicy: IObservable<GitHubEnvironmentsHostPolicyState | undefined>;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
	) {
		super();
		const relay = this._register(new Relay<RootState>());
		const bind = () => { relay.input = this._agentHostService.rootState.onDidChange; };
		bind();
		this._register(this._agentHostService.onAgentHostStart(bind));
		this.hostPolicy = observableFromEventOpts<GitHubEnvironmentsHostPolicyState | undefined, unknown>(
			{ owner: this, debugName: 'gitHubEnvironmentsHostPolicy' },
			Event.any<unknown>(relay.event, this._agentHostService.onAgentHostStart),
			() => readGitHubEnvironmentsHostPolicyFromRootState(this._agentHostService.rootState.value),
		);
		const availableContext = GitHubEnvironmentsAvailableContext.bindTo(contextKeyService);
		this._register(autorun(reader => availableContext.set(
			!isGitHubEnvironmentsHostPolicyDenied(this.hostPolicy.read(reader))
		)));
	}
}
