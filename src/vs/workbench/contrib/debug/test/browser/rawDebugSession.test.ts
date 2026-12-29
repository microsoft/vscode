/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isErrorWithActions } from '../../../../../base/common/errorMessage.js';
import { mock, mockObject, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IExtensionHostDebugService } from '../../../../../platform/debug/common/extensionHostDebug.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { RawDebugSession } from '../../browser/rawDebugSession.js';
import { IDebugger } from '../../common/debug.js';
import { MockDebugAdapter } from '../common/mockDebug.js';

suite('RawDebugSession', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createTestObjects(notificationService: INotificationService = new (mock<INotificationService>())) {
		const debugAdapter = new MockDebugAdapter();
		const dbgr = mockObject<IDebugger>()({
			type: 'mock-debug'
		});

		const session = new RawDebugSession(
			debugAdapter,
			// eslint-disable-next-line local/code-no-any-casts
			dbgr as any as IDebugger,
			'sessionId',
			'name',
			new (mock<IExtensionHostDebugService>()),
			new (mock<IOpenerService>()),
			notificationService,
			new (mock<IDialogService>()));
		disposables.add(session);
		disposables.add(debugAdapter);

		return { debugAdapter, dbgr, session };
	}

	test('handles startDebugging request success', async () => {
		const { debugAdapter, dbgr } = createTestObjects();
		dbgr.startDebugging.returns(Promise.resolve(true));

		debugAdapter.sendRequestBody('startDebugging', {
			request: 'launch',
			configuration: {
				type: 'some-other-type'
			}
		} as DebugProtocol.StartDebuggingRequestArguments);
		const response = await debugAdapter.waitForResponseFromClient('startDebugging');
		assert.strictEqual(response.command, 'startDebugging');
		assert.strictEqual(response.success, true);
	});

	test('handles startDebugging request failure', async () => {
		const { debugAdapter, dbgr } = createTestObjects();
		dbgr.startDebugging.returns(Promise.resolve(false));

		debugAdapter.sendRequestBody('startDebugging', {
			request: 'launch',
			configuration: {
				type: 'some-other-type'
			}
		} as DebugProtocol.StartDebuggingRequestArguments);
		const response = await debugAdapter.waitForResponseFromClient('startDebugging');
		assert.strictEqual(response.command, 'startDebugging');
		assert.strictEqual(response.success, false);
	});

	test('error responses are shown according to showUser, with url as an added action', async () => {
		const shown: string[] = [];
		const { debugAdapter, session } = createTestObjects(upcastPartial<INotificationService>({
			error: (e: Error) => { shown.push(`${e.message} [${isErrorWithActions(e) ? e.actions.map(a => a.label).join() : ''}]`); }
		}));

		const launchErrors: string[] = [];
		for (const showUser of [true, false, undefined]) {
			for (const url of ['https://example.com', undefined]) {
				const format = `showUser=${showUser} url=${!!url}`;
				debugAdapter.sendResponseBody = request => {
					const response: DebugProtocol.Response = { seq: 1, type: 'response', request_seq: request.seq, command: request.command, success: false, body: { error: { id: 1, format, showUser, url, urlLabel: url && 'Docs' } } };
					debugAdapter.acceptMessage(response);
				};
				await session.evaluate({ expression: 'x' }).catch(() => { });
				// launch errors are not notified here, the caller shows them based on the error's showUser
				const error = await session.launchOrAttach({ type: 'mock', request: 'launch', name: 'n' }).catch(e => e);
				launchErrors.push(`${error.message} showUser=${error.showUser} actions=${isErrorWithActions(error) ? error.actions.length : 0}`);
			}
		}

		assert.deepStrictEqual({ shown, launchErrors }, {
			shown: ['showUser=true url=true [Docs]', 'showUser=true url=false []'],
			launchErrors: [
				'showUser=true url=true showUser=true actions=1',
				'showUser=true url=false showUser=true actions=0',
				'showUser=false url=true showUser=false actions=1',
				'showUser=false url=false showUser=false actions=0',
				'showUser=undefined url=true showUser=undefined actions=1',
				'showUser=undefined url=false showUser=undefined actions=0',
			]
		});
	});

	test('error responses fall back to the response message when format is missing or empty', async () => {
		const shown: string[] = [];
		const launchErrors: string[] = [];
		const { debugAdapter, session } = createTestObjects(upcastPartial<INotificationService>({
			error: (error: Error) => { shown.push(error.message); }
		}));

		for (const format of [undefined, '']) {
			debugAdapter.sendResponseBody = request => {
				const response = {
					seq: 1,
					type: 'response',
					request_seq: request.seq,
					command: request.command,
					success: false,
					message: 'Response message',
					body: { error: { id: 1, ...(format === undefined ? {} : { format }), showUser: true } }
				} as DebugProtocol.Response;
				debugAdapter.acceptMessage(response);
			};

			await session.evaluate({ expression: 'x' }).catch(() => { });
			const error = await session.launchOrAttach({ type: 'mock', request: 'launch', name: 'n' }).catch(error => error);
			launchErrors.push(error.message);
		}

		assert.deepStrictEqual({ shown, launchErrors }, {
			shown: ['Response message', 'Response message'],
			launchErrors: ['Response message', 'Response message']
		});
	});

	test('setBreakpoints error preserves showUser and url action', async () => {
		const shown: string[] = [];
		const { debugAdapter, session } = createTestObjects(upcastPartial<INotificationService>({
			error: (e: Error) => { shown.push(`${e.message} [${isErrorWithActions(e) ? e.actions.map(a => a.label).join() : ''}]`); }
		}));
		debugAdapter.sendResponseBody = request => {
			const response: DebugProtocol.Response = {
				seq: 1,
				type: 'response',
				request_seq: request.seq,
				command: request.command,
				success: false,
				body: { error: { id: 1, format: 'Breakpoint failed', showUser: true, url: 'https://example.com', urlLabel: 'Docs' } }
			};
			debugAdapter.acceptMessage(response);
		};

		const error = await session.setBreakpoints({ source: { name: 'app.ts' }, lines: [], breakpoints: [], sourceModified: false }).catch(error => error);

		assert.deepStrictEqual({
			shown,
			message: error.message,
			showUser: error.showUser,
			actions: isErrorWithActions(error) ? error.actions.map(action => action.label) : []
		}, {
			shown: ['Breakpoint failed [Docs]'],
			message: 'Breakpoint failed',
			showUser: true,
			actions: ['Docs']
		});
	});
});
