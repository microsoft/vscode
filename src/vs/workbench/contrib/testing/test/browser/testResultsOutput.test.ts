/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Terminal } from '@xterm/xterm';
import assert from 'assert';
import * as sinon from 'sinon';
import { importAMDNodeModule } from '../../../../../amdX.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { ShellIntegrationAddon } from '../../../../../platform/terminal/common/xterm/shellIntegrationAddon.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { MODERN_SIDE_BAR_BACKGROUND, PANEL_BACKGROUND, SIDE_BAR_BACKGROUND } from '../../../../common/theme.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { LayoutSettings } from '../../../../services/layout/browser/layoutService.js';
import { IDetachedTerminalInstance, IDetachedXTermOptions, IDetachedXtermTerminal, ITerminalService } from '../../../terminal/browser/terminal.js';
import { writeP } from '../../../terminal/browser/terminalTestHelpers.js';
import { ITerminalFont } from '../../../terminal/common/terminal.js';
import { TestXtermLogger } from '../../../../../platform/terminal/test/common/terminalTestHelpers.js';
import { MarkdownTestMessagePeek, TerminalMessagePeek } from '../../browser/testResultsView/testResultsOutput.js';
import { MessageSubject, TaskSubject, TestOutputSubject } from '../../browser/testResultsView/testResultsSubject.js';
import { LiveTestResult } from '../../common/testResult.js';
import { TestMessageType, TestRunProfileBitset } from '../../common/testTypes.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

suite('Testing output terminal', () => {
	teardown(async () => {
		sinon.restore();
		// Drain queued layout work before the fixture disposal hook runs.
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
	});

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let result: LiveTestResult;
	let peek: TerminalMessagePeek;
	let xterm: IDetachedXtermTerminal;
	let raw: Terminal;
	let integration: ShellIntegrationAddon;
	let logService: NullLogService;
	let telemetryService: ITelemetryService;
	let selected: sinon.SinonSpy;
	let terminal: IDetachedTerminalInstance;
	let terminalCreation: DeferredPromise<IDetachedTerminalInstance> | undefined;
	let terminalOptions: IDetachedXTermOptions | undefined;
	let configurationService: TestConfigurationService;
	let viewLocation: ViewContainerLocation;

	setup(async () => {
		const TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		raw = store.add(new TerminalCtor({ allowProposedApi: true, cols: 80, rows: 10, logger: TestXtermLogger }));
		logService = store.add(new NullLogService());
		telemetryService = new class extends mock<ITelemetryService>() { override publicLog2 = () => { }; };
		selected = sinon.spy((start: string, end: string) => {
			const marks = integration.capabilities.get(TerminalCapability.BufferMarkDetection);
			assert.ok(marks?.getMark(start));
			assert.ok(marks?.getMark(end));
		});
		xterm = new class extends mock<IDetachedXtermTerminal>() {
			override write = raw.write.bind(raw);
			override registerOscHandler = raw.parser.registerOscHandler.bind(raw.parser);
			override clearBuffer = () => raw.clear();
			override clearSearchDecorations = () => { };
			override selectMarkedRange = selected;
			override getFont = () => upcastPartial<ITerminalFont>({});
		};
		terminalCreation = undefined;
		terminalOptions = undefined;
		configurationService = new TestConfigurationService();
		viewLocation = ViewContainerLocation.Panel;
		terminal = new class extends mock<IDetachedTerminalInstance>() {
			override xterm = xterm;
			override attachToElement = () => { };
			override dispose = () => { };
		};
		peek = store.add(new TerminalMessagePeek(mainWindow.document.createElement('div'), false,
			new class extends mock<ITerminalService>() {
				override async createDetachedTerminal(options: IDetachedXTermOptions) {
					terminalOptions = options;
					store.add(options.capabilities!);
					integration = store.add(new ShellIntegrationAddon('', options.disableShellIntegrationReporting, undefined, telemetryService, logService));
					raw.loadAddon(integration);
					return terminalCreation ? terminalCreation.p : terminal;
				}
			},
			new class extends mock<IViewDescriptorService>() { override getViewLocationById = () => viewLocation; },
			new class extends mock<IWorkspaceContextService>() { override getWorkspace = () => (testIWorkspace({ id: 'workspace', folders: [] })); },
			configurationService,
			new class extends mock<IWorkbenchEnvironmentService>() { override isSessionsWindow = false; },
		));
		result = store.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
		result.addTask({ id: 'task', name: 'task', running: true, ctrlId: 'ctrl' });
		result.addTestChainToRun('ctrl', [{ extId: 'ctrl', label: 'test', tags: [], busy: false, uri: undefined, range: null, description: null, error: null, sortText: null }]);
		result.appendOutput(VSBuffer.fromString('hello \u2713\r\n'), 'task', undefined, 'ctrl');
	});

	for (const scope of ['task', 'test'] as const) {
		test(`does not report a shell integration timeout for ${scope} output with filtered markers`, async () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			try {
				const warn = sinon.spy(logService, 'warn');
				const telemetry = sinon.spy(telemetryService, 'publicLog2');
				const subject = scope === 'task'
					? new TaskSubject(result, 0)
					: new TestOutputSubject(result, 0, result.getStateById('ctrl')!);
				const update = peek.update(subject);
				await clock.tickAsync(0);
				await update;
				await clock.tickAsync(10001);
				assert.deepStrictEqual({
					warnings: warn.args,
					timeouts: telemetry.args.filter(args => args[0] === 'terminal/shellIntegrationActivationTimeout'),
					text: raw.buffer.active.getLine(0)?.translateToString(true),
					markers: raw.markers.length,
				}, { warnings: [], timeouts: [], text: 'hello \u2713', markers: 0 });
			} finally {
				clock.restore();
			}
		});
	}

	test('side bar output background follows Modern UI side bar colors', async () => {
		await peek.update(new TaskSubject(result, 0));
		const theme = new TestColorTheme({
			[PANEL_BACKGROUND]: '#112233',
			[SIDE_BAR_BACKGROUND]: '#101010',
			[MODERN_SIDE_BAR_BACKGROUND]: '#123456',
		});
		const read = () => terminalOptions!.colorProvider.getBackgroundColor(theme)?.toString();
		const panel = read();
		viewLocation = ViewContainerLocation.AuxiliaryBar;
		const legacy = read();
		await configurationService.setUserConfiguration(LayoutSettings.MODERN_UI, true);
		assert.deepStrictEqual({ panel, legacy, modern: read() }, { panel: '#112233', legacy: '#101010', modern: '#123456' });
	});

	test('whole-run output does not create hidden per-message markers', async () => {
		await peek.update(new TaskSubject(result, 0));
		assert.strictEqual(raw.buffer.active.getLine(0)?.translateToString(true), 'hello \u2713');
		assert.strictEqual(raw.markers.length, 0);
		result.appendOutput(VSBuffer.fromString('streamed\r\n'), 'task', undefined, 'ctrl');
		await writeP(raw, '');
		assert.strictEqual(raw.buffer.active.getLine(1)?.translateToString(true), 'streamed');
		assert.strictEqual(raw.markers.length, 0);
		await writeP(raw, '\x1b]633;SetMark;Id=visible\x07');
		assert.ok(integration.capabilities.get(TerminalCapability.BufferMarkDetection)?.getMark('visible'));
	});

	test('only keeps the selected message markers when switching output scopes', async () => {
		result.appendOutput(VSBuffer.fromString('second\r\n'), 'task', undefined, 'ctrl');
		await peek.update(new TaskSubject(result, 0));
		const test = result.getStateById('ctrl')!;
		await peek.update(new TestOutputSubject(result, 0, test));
		assert.strictEqual(raw.markers.length, 0);
		await peek.update(new MessageSubject(result, test, 0, 1));
		assert.strictEqual(raw.markers.length, 2);
		assert.ok(integration.capabilities.get(TerminalCapability.BufferMarkDetection)?.getMark('s1'));
		assert.ok(integration.capabilities.get(TerminalCapability.BufferMarkDetection)?.getMark('e1'));
		assert.deepStrictEqual(selected.firstCall.args, ['s1', 'e1', true]);
		assert.strictEqual(raw.buffer.active.getLine(0)?.translateToString(true), 'hello \u2713');
		await peek.update(new TaskSubject(result, 0));
		assert.strictEqual(raw.markers.length, 0);
	});

	test('removes the marker filter when the output view is disposed', async () => {
		await peek.update(new TaskSubject(result, 0));
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		peek.dispose();
		await writeP(raw, '\x1b]633;SetMark;Id=after-disposal;Hidden\x07');
		assert.ok(integration.capabilities.get(TerminalCapability.BufferMarkDetection)?.getMark('after-disposal'));
	});

	for (const scope of ['task', 'message'] as const) {
		test(`disposes a terminal created after the ${scope} output view is disposed`, async () => {
			terminalCreation = new DeferredPromise<IDetachedTerminalInstance>();
			const dispose = sinon.spy(terminal, 'dispose');
			const registerOscHandler = sinon.spy(xterm, 'registerOscHandler');
			const write = sinon.spy(xterm, 'write');
			const attach = sinon.spy(terminal, 'attachToElement');
			const subject = scope === 'task'
				? new TaskSubject(result, 0)
				: new MessageSubject(result, result.getStateById('ctrl')!, 0, 0);
			const update = peek.update(subject);
			peek.dispose();
			await terminalCreation.complete(terminal);
			await update;

			assert.strictEqual(dispose.callCount, 1);
			assert.strictEqual(registerOscHandler.callCount, 0);
			assert.strictEqual(write.callCount, 0);
			assert.strictEqual(attach.callCount, 0);
			assert.strictEqual(selected.callCount, 0);
			result.appendOutput(VSBuffer.fromString('after disposal\r\n'), 'task', undefined, 'ctrl');
			assert.strictEqual(write.callCount, 0);
			await writeP(raw, '\x1b]633;SetMark;Id=after-disposal;Hidden\x07');
			assert.ok(integration.capabilities.get(TerminalCapability.BufferMarkDetection)?.getMark('after-disposal'));
		});
	}
});

suite('Testing output markdown', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports a content size change after a code block renders', async () => {
		const result = store.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
		result.addTask({ id: 'task', name: 'task', running: true, ctrlId: 'ctrl' });
		result.addTestChainToRun('ctrl', [{ extId: 'ctrl', label: 'test', tags: [], busy: false, uri: undefined, range: null, description: null, error: null, sortText: null }]);
		result.appendMessage('ctrl', 'task', { type: TestMessageType.Error, message: { value: '```\ncode\n```' }, expected: undefined, actual: undefined, contextValue: undefined, location: undefined, stackTrace: undefined });

		const codeBlock = new DeferredPromise<HTMLElement>();
		const markdownRendererService = new MarkdownRendererService(NullOpenerService, new TestConfigurationService());
		markdownRendererService.setDefaultCodeBlockRenderer({ renderCodeBlock: () => codeBlock.p });

		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const peek = store.add(new MarkdownTestMessagePeek(container, markdownRendererService));
		await peek.update(new MessageSubject(result, result.getStateById('ctrl')!, 0, 0));

		const sizeChanged = Event.toPromise(peek.onDidContentSizeChange);
		const renderedCode = mainWindow.document.createElement('div');
		renderedCode.style.height = '300px';
		await codeBlock.complete(renderedCode);
		await sizeChanged;

		assert.ok(peek.layout({ width: 500, height: 100 })! >= 300);
	});
});
