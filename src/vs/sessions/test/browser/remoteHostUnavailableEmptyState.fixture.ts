/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../base/common/codicons.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup } from '../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { type IRemoteHostUnavailableEmptyStateContent, RemoteHostUnavailableEmptyState } from '../../../workbench/contrib/sessions/browser/parts/remoteHostUnavailableEmptyState.js';
import { AGENTS_CENTERED_CONTENT_MAX_WIDTH } from '../../../workbench/contrib/sessions/common/layoutConstants.js';

export default defineThemedFixtureGroup({ path: 'sessions/remoteHostUnavailable/' }, {
	HostNotRunning: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Unable to Connect to WSL: Ubuntu',
			description: 'WSL: Ubuntu is not running.',
			action: { label: 'Start WSL: Ubuntu', run: () => { } },
			autoConnect: { label: 'Automatically Start WSL: Ubuntu', checked: false, onChange: () => { } },
		}),
	}),

	HostNotRunningAutoStart: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Unable to Connect to WSL: Ubuntu',
			description: 'WSL: Ubuntu is not running.',
			action: { label: 'Start WSL: Ubuntu', run: () => { } },
			autoConnect: { label: 'Automatically Start WSL: Ubuntu', checked: true, onChange: () => { } },
		}),
	}),

	// A Dev Container that stopped after inactivity, rather than one that cannot be reached.
	DevContainerStopped: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			icon: Codicon.debugPause,
			title: 'vscode-remote-try-node [Dev Container] Stopped',
			description: 'Stopped after 15 minutes of inactivity. Send a message to start it again.',
			action: { label: 'Start vscode-remote-try-node [Dev Container]', run: () => { } },
		}),
	}),

	HostDisconnected: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Cannot Connect to WSL: Ubuntu',
			description: 'Cannot reach WSL: Ubuntu.',
		}),
	}),

	Connecting: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Connecting to WSL: Ubuntu',
			description: 'Starting WSL: Ubuntu.',
			progress: 'Downloading server (80%)',
		}),
	}),

	DevContainerConnecting: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Connecting to project Dev Container',
			description: 'Starting project Dev Container.',
			progress: 'Waiting for agent host connection...',
			detail: { label: 'Show Log', run: () => { } },
		}),
	}),

	// A host that supplies its own wording, and whose heading needs no description under it.
	EnvironmentOffline: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Environment Offline',
			action: { label: 'Connect', run: () => { } },
		}),
	}),

	EnvironmentConnecting: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderUnavailableState(context, {
			title: 'Connecting to the Environment',
			progress: 'Connecting...',
		}),
	}),
});

function renderUnavailableState({ container, disposableStore, theme }: ComponentFixtureContext, content: IRemoteHostUnavailableEmptyStateContent): void {
	container.style.position = 'relative';
	container.style.width = `${AGENTS_CENTERED_CONTENT_MAX_WIDTH}px`;
	container.style.setProperty('--session-view-centered-content-max-width', container.style.width);
	container.style.height = 'calc(var(--vscode-spacing-size400) * 6)';
	container.style.backgroundColor = 'var(--vscode-editorWidget-background)';

	const instantiationService = createEditorServices(disposableStore, { colorTheme: theme });
	const state = disposableStore.add(instantiationService.createInstance(RemoteHostUnavailableEmptyState));
	state.setContent(content);
	container.appendChild(state.domNode);
}
