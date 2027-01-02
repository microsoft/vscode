/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Terminal } from '@xterm/xterm';
import { strictEqual } from 'assert';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AccesibleViewContentProvider, IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { ITerminalLogService } from '../../../../../../platform/terminal/common/terminal.js';
import { accessibleViewCurrentProviderId } from '../../../../accessibility/browser/accessibilityConfiguration.js';
import { ITerminalInstance, ITerminalService, IXtermTerminal } from '../../../../terminal/browser/terminal.js';
import type { ITerminalContributionContext } from '../../../../terminal/browser/terminalExtensions.js';
import { TerminalAccessibleViewContribution } from '../../browser/terminal.accessibility.contribution.js';

suite('Terminal Accessible View', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const rows = 10;
	const scrollback = 20;

	let raw: Terminal;
	let contribution: TerminalAccessibleViewContribution;
	let shownProvider: AccesibleViewContentProvider | undefined;

	setup(async () => {
		// The provider keeps some of its state until the terminal instance is disposed
		store.add(toDisposable(() => onDisposed.fire(instance)));
		const onDisposed = store.add(new Emitter<ITerminalInstance>());
		const instance = {
			capabilities: store.add(new TerminalCapabilityStore()),
			onDidExecuteText: Event.None,
			onDisposed: onDisposed.event,
		} as Partial<ITerminalInstance> as ITerminalInstance;

		const contextKeyService = new MockContextKeyService();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ terminal: { integrated: { scrollback } } }));
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());
		instantiationService.stub(IAccessibilitySignalService, {});
		instantiationService.stub(ITerminalLogService, new NullLogService());
		instantiationService.stub(ITerminalService, { activeInstance: instance, onDidChangeActiveInstance: Event.None });
		instantiationService.stub(IAccessibleViewService, {
			show: provider => {
				shownProvider = provider;
				contextKeyService.createKey(accessibleViewCurrentProviderId.key, provider.id);
			}
		});

		const TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		raw = store.add(new TerminalCtor({ cols: 80, rows, scrollback, allowProposedApi: true }));
		contribution = store.add(instantiationService.createInstance(TerminalAccessibleViewContribution, { instance } as Partial<ITerminalContributionContext> as ITerminalContributionContext));
		contribution.xtermReady({ raw } as Partial<IXtermTerminal> as IXtermTerminal & { raw: Terminal });
	});

	teardown(() => shownProvider = undefined);

	/** Writes to the terminal and returns how many times the shown view was asked to update. */
	async function writeAndCountUpdates(data: string): Promise<number> {
		let updates = 0;
		const listener = shownProvider?.onDidChangeContent?.(() => updates++);
		await new Promise<void>(resolve => {
			const parsed = raw.onWriteParsed(() => {
				parsed.dispose();
				resolve();
			});
			raw.write(data);
		});
		listener?.dispose();
		return updates;
	}

	test('should update when output is written while the view is open', async () => {
		contribution.show();
		strictEqual(await writeAndCountUpdates('output\r\n'), 1);
	});

	test('should update after the view was closed and opened again', async () => {
		contribution.show();
		// The accessible view disposes its provider when it hides
		shownProvider?.dispose();
		contribution.show();
		strictEqual(await writeAndCountUpdates('output\r\n'), 1);
	});

	test('should update when the scrollback is full', async () => {
		await writeAndCountUpdates('line\r\n'.repeat(rows + scrollback * 2));
		strictEqual(raw.buffer.active.baseY, scrollback);
		contribution.show();
		// The first write is not enough, as the position of the first scroll event is always new
		await writeAndCountUpdates('output 1\r\n');
		strictEqual(await writeAndCountUpdates('output 2\r\n'), 1);
	});
});
