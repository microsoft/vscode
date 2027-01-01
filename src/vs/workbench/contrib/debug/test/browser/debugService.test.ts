/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IExtensionHostDebugService } from '../../../../../platform/debug/common/extensionHostDebug.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ICustomEndpointTelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkspaceEditingService } from '../../../../services/workspaces/common/workspaceEditing.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITaskService } from '../../../tasks/common/taskService.js';
import { ITestResultService } from '../../../testing/common/testResultService.js';
import { ITestService } from '../../../testing/common/testService.js';
import { DebugService } from '../../browser/debugService.js';
import { DebugSession } from '../../browser/debugSession.js';
import { IDebugService, State } from '../../common/debug.js';
import { DebugModel } from '../../common/debugModel.js';
import { Debugger } from '../../common/debugger.js';
import { MockDebugAdapter } from '../common/mockDebug.js';

suite('DebugService - restart', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	/** An adapter that responds to `terminate` right away, and takes a while to shut down. */
	class SlowToStopAdapter extends MockDebugAdapter {
		constructor(private readonly sendsTerminated: boolean, private readonly stopped: () => Promise<void>) {
			super();
		}

		override sendMessage(message: DebugProtocol.ProtocolMessage): void {
			const request = message as DebugProtocol.Request;
			if (request.command === 'initialize') {
				setTimeout(() => this.sendResponseBody(request, { supportsTerminateRequest: true }), 0);
				return;
			}
			super.sendMessage(message);
			if (request.command === 'terminate' && this.sendsTerminated) {
				setTimeout(() => this.sendEventBody('terminated', {}), 0);
			}
		}

		override stopSession(): Promise<void> {
			return this.stopped();
		}
	}

	async function startAndRestart(createAdapter: () => MockDebugAdapter) {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ debug: { saveBeforeStart: 'none' } }),
		}, ds);
		instantiationService.stub(IExtensionHostDebugService, new class extends mock<IExtensionHostDebugService>() {
			override onAttachSession = Event.None;
			override onTerminateSession = Event.None;
			override onReload = Event.None;
			override onClose = Event.None;
		});
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({}));
		instantiationService.stub(IOpenerService, upcastPartial<IOpenerService>({}));
		instantiationService.stub(IPreferencesService, upcastPartial<IPreferencesService>({ userSettingsResource: URI.file('settings.json') }));
		instantiationService.stub(ICustomEndpointTelemetryService, upcastPartial<ICustomEndpointTelemetryService>({}));
		instantiationService.stub(IViewDescriptorService, upcastPartial<IViewDescriptorService>({ getViewContainerByViewId: () => null }));
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({}));
		instantiationService.stub(IWorkspaceEditingService, upcastPartial<IWorkspaceEditingService>({ onWillRemoveFolders: Event.None }));
		instantiationService.stub(ITaskService, upcastPartial<ITaskService>({ onDidChangeTaskConfig: Event.None, onDidChangeTaskProviders: Event.None, getKnownTasks: async () => [] }));
		instantiationService.stub(ITestService, upcastPartial<ITestService>({}));
		instantiationService.stub(ITestResultService, upcastPartial<ITestResultService>({}));
		const debugService = ds.add(instantiationService.createInstance(DebugService));
		const model = ds.add(debugService.getModel() as DebugModel);
		instantiationService.stub(IDebugService, debugService);
		debugService.getAdapterManager().getDebugger = () => upcastPartial<Debugger>({
			createDebugAdapter: async () => ds.add(createAdapter()),
			getMainExtensionDescriptor: () => nullExtensionDescription,
		});

		const config = { name: 'session', type: 'mock', request: 'launch' };
		const session = ds.add(instantiationService.createInstance(DebugSession, 'id', { resolved: config, unresolved: undefined }, undefined, model, undefined));

		const events: string[] = [];
		ds.add(debugService.onDidNewSession(() => events.push('start')));
		ds.add(debugService.onDidEndSession(e => events.push(e.restart ? 'end (restart)' : 'end')));

		await debugService.restartSession(session); // nothing runs yet, so this starts the session
		await debugService.restartSession(session);

		const stop = async () => {
			const ended = Event.toPromise(debugService.onDidEndSession);
			await debugService.stopSession(session);
			await debugService.stopSession(session); // disconnects the adapter in case it does not end after terminate
			await ended;
		};
		return { session, events, stop };
	}

	async function getEventsOfRestartAndStop(sendsTerminated: boolean, stopDelay: number): Promise<string[]> {
		const { events, stop } = await startAndRestart(() => new SlowToStopAdapter(sendsTerminated, () => timeout(stopDelay)));
		await stop();
		return events;
	}

	test('reports the end of the session before starting it again when the adapter is slow to stop (#246811)', async () => {
		assert.deepStrictEqual(await getEventsOfRestartAndStop(true, 500), ['start', 'end (restart)', 'start', 'end']);
	});

	test('reports the end of the session when the adapter does not end after terminate', async () => {
		assert.deepStrictEqual(await getEventsOfRestartAndStop(false, 0), ['start', 'end (restart)', 'start', 'end']);
	});

	test('starts the session again when the adapter never stops', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const stopResults = [new Promise<void>(() => { }), Promise.resolve()];
		const { session, events, stop } = await startAndRestart(() => {
			const stopped = stopResults.shift()!;
			return new SlowToStopAdapter(false, () => stopped);
		});

		assert.deepStrictEqual([events, session.state], [['start', 'start'], State.Running]);
		await stop();
	}));
});
