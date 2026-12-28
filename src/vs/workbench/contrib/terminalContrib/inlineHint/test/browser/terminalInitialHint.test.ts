/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IBuffer, IBufferNamespace, IDecoration, IMarker, Terminal } from '@xterm/xterm';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ShellIntegrationAddon } from '../../../../../../platform/terminal/common/xterm/shellIntegrationAddon.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { getActiveDocument } from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { deepStrictEqual, strictEqual } from 'assert';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IChatAgent, IChatAgentService } from '../../../../chat/common/participants/chatAgents.js';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { ChatAgentLocation, ChatModeKind } from '../../../../chat/common/constants.js';
import { InitialHintAddon, TerminalInitialHintContribution } from '../../browser/terminal.initialHint.contribution.js';
import { TestXtermLogger } from '../../../../../../platform/terminal/test/common/terminalTestHelpers.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TerminalCapability } from '../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ITerminalContributionContext } from '../../../../terminal/browser/terminalExtensions.js';
import { IXtermTerminal } from '../../../../terminal/browser/terminal.js';
import { TerminalInstance } from '../../../../terminal/browser/terminalInstance.js';

suite('Terminal Initial Hint Addon', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let eventCount = 0;
	let xterm: Terminal;
	let initialHintAddon: InitialHintAddon;
	const onDidChangeAgentsEmitter: Emitter<IChatAgent | undefined> = new Emitter();
	const onDidChangeAgents = onDidChangeAgentsEmitter.event;
	const agent: IChatAgent = {
		id: 'termminal',
		name: 'terminal',
		extensionId: new ExtensionIdentifier('test'),
		extensionVersion: undefined,
		extensionPublisherId: 'test',
		extensionDisplayName: 'test',
		metadata: {},
		slashCommands: [{ name: 'test', description: 'test' }],
		disambiguation: [],
		locations: [ChatAgentLocation.fromRaw('terminal')],
		modes: [ChatModeKind.Ask],
		invoke: async () => { return {}; }
	};
	const editorAgent: IChatAgent = {
		id: 'editor',
		name: 'editor',
		extensionId: new ExtensionIdentifier('test-editor'),
		extensionVersion: undefined,
		extensionPublisherId: 'test-editor',
		extensionDisplayName: 'test-editor',
		metadata: {},
		slashCommands: [{ name: 'test', description: 'test' }],
		locations: [ChatAgentLocation.fromRaw('editor')],
		modes: [ChatModeKind.Ask],
		disambiguation: [],
		invoke: async () => { return {}; }
	};
	setup(async () => {
		const instantiationService = workbenchInstantiationService({}, store);
		const TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		xterm = store.add(new TerminalCtor({ logger: TestXtermLogger }));
		const shellIntegrationAddon = store.add(new ShellIntegrationAddon('', true, undefined, undefined, new NullLogService));
		initialHintAddon = store.add(instantiationService.createInstance(InitialHintAddon, shellIntegrationAddon.capabilities, onDidChangeAgents));
		store.add(initialHintAddon.onDidRequestCreateHint(() => eventCount++));
		const testContainer = document.createElement('div');
		getActiveDocument().body.append(testContainer);
		store.add(toDisposable(() => testContainer.remove()));
		xterm.open(testContainer);

		xterm.loadAddon(shellIntegrationAddon);
		xterm.loadAddon(initialHintAddon);
	});

	suite('Chat providers', () => {
		test('hint is not shown when there are no chat providers', () => {
			eventCount = 0;
			xterm.focus();
			strictEqual(eventCount, 0);
		});
		test('hint is not shown when there is just an editor agent', () => {
			eventCount = 0;
			onDidChangeAgentsEmitter.fire(editorAgent);
			xterm.focus();
			strictEqual(eventCount, 0);
		});
		test('hint is shown when there is a terminal chat agent', () => {
			eventCount = 0;
			onDidChangeAgentsEmitter.fire(editorAgent);
			xterm.focus();
			strictEqual(eventCount, 0);
			onDidChangeAgentsEmitter.fire(agent);
			strictEqual(eventCount, 1);
		});
		test('hint is not shown again when another terminal chat agent is added if it has already shown', () => {
			eventCount = 0;
			onDidChangeAgentsEmitter.fire(agent);
			xterm.focus();
			strictEqual(eventCount, 1);
			onDidChangeAgentsEmitter.fire(agent);
			strictEqual(eventCount, 1);
		});
	});
});

suite('Terminal Initial Hint Contribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('replaces the marker and the listeners when the cursor moves', () => {
		let markers = 0;
		let keyListeners = 0;
		const onKey = store.add(new Emitter<{ key: string; domEvent: KeyboardEvent }>({ onDidAddListener: () => keyListeners++, onWillRemoveListener: () => keyListeners-- }));
		const onCursorMove = store.add(new Emitter<void>());
		const onDidStartInput = store.add(new Emitter<void>());
		const raw = upcastPartial<Terminal>({
			buffer: upcastPartial<IBufferNamespace>({ active: upcastPartial<IBuffer>({ cursorX: 1 }) }),
			onKey: onKey.event,
			onCursorMove: onCursorMove.event,
			registerMarker: () => {
				markers++;
				return upcastPartial<IMarker>({ dispose: () => markers-- });
			},
			registerDecoration: () => upcastPartial<IDecoration>({ onRender: Event.None, dispose: () => { } }),
			loadAddon: addon => addon.activate(raw),
		});
		const commandDetection = { commands: [], promptInputModel: { value: '', onDidStartInput: onDidStartInput.event, onDidChangeInput: Event.None } };
		const instance: TerminalInstance = Object.create(TerminalInstance.prototype, {
			shellLaunchConfig: { value: {} },
			capabilities: { value: { get: (id: TerminalCapability) => id === TerminalCapability.CommandDetection ? commandDetection : undefined } },
		});
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ terminal: { integrated: { initialHint: true } } }),
		}, store);
		instantiationService.stub(IChatAgentService, upcastPartial<IChatAgentService>({ onDidChangeAgents: Event.None }));
		const contribution = store.add(instantiationService.createInstance(TerminalInitialHintContribution, upcastPartial<ITerminalContributionContext>({ instance })));

		contribution.xtermOpen(upcastPartial<IXtermTerminal & { raw: Terminal }>({ raw, isFocused: false }));
		onDidStartInput.fire();
		const shown = { markers, keyListeners };
		onCursorMove.fire();
		onCursorMove.fire();
		const moved = { markers, keyListeners };
		contribution.dispose();

		deepStrictEqual({ shown, moved, disposed: { markers, keyListeners } }, {
			shown: { markers: 1, keyListeners: 1 },
			moved: { markers: 1, keyListeners: 1 },
			disposed: { markers: 0, keyListeners: 0 },
		});
	});
});
