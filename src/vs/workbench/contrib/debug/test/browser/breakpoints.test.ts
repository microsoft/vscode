/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { dispose } from '../../../../../base/common/lifecycle.js';
import { extUriIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI as uri } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { OverviewRulerLane } from '../../../../../editor/common/model.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { createBreakpointDecorations } from '../../browser/breakpointEditorContribution.js';
import { getBreakpointMessageAndIcon, getExpandedBodySize } from '../../browser/breakpointsView.js';
import { DataBreakpointSetType, IBreakpoint, IBreakpointData, IBreakpointUpdateData, IDebugService, State } from '../../common/debug.js';
import { Breakpoint, DebugModel } from '../../common/debugModel.js';
import { createTestSession } from './callStack.test.js';
import { createMockDebugModel, mockUriIdentityService } from './mockDebugModel.js';
import { MockDebugService, MockDebugStorage } from '../common/mockDebug.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { MockLabelService } from '../../../../services/label/test/common/mockLabelService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';

function addBreakpointsAndCheckEvents(model: DebugModel, uri: uri, data: IBreakpointData[]) {
	let eventCount = 0;
	const toDispose = model.onDidChangeBreakpoints(e => {
		assert.strictEqual(e?.sessionOnly, false);
		assert.strictEqual(e?.changed, undefined);
		assert.strictEqual(e?.removed, undefined);
		const added = e?.added;
		assert.notStrictEqual(added, undefined);
		assert.strictEqual(added!.length, data.length);
		eventCount++;
		dispose(toDispose);
		for (let i = 0; i < data.length; i++) {
			assert.strictEqual(e.added![i] instanceof Breakpoint, true);
			assert.strictEqual((e.added![i] as Breakpoint).lineNumber, data[i].lineNumber);
		}
	});
	const bps = model.addBreakpoints(uri, data);
	assert.strictEqual(eventCount, 1);
	return bps;
}

suite('Debug - Breakpoints', () => {
	let model: DebugModel;
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		model = createMockDebugModel(disposables);
	});

	// Breakpoints

	test('simple', () => {
		const modelUri = uri.file('/myfolder/myfile.js');

		addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 5, enabled: true }, { lineNumber: 10, enabled: false }]);
		assert.strictEqual(model.areBreakpointsActivated(), true);
		assert.strictEqual(model.getBreakpoints().length, 2);

		let eventCount = 0;
		const toDispose = model.onDidChangeBreakpoints(e => {
			eventCount++;
			assert.strictEqual(e?.added, undefined);
			assert.strictEqual(e?.sessionOnly, false);
			assert.strictEqual(e?.removed?.length, 2);
			assert.strictEqual(e?.changed, undefined);

			dispose(toDispose);
		});

		model.removeBreakpoints(model.getBreakpoints());
		assert.strictEqual(eventCount, 1);
		assert.strictEqual(model.getBreakpoints().length, 0);
	});

	test('updateBreakpoints dedupes collisions and fires removed event (issue #276096)', () => {
		const modelUri = uri.file('/myfolder/myfile.js');

		// Put two breakpoints on adjacent lines; deleting the line between them forces
		// the lower breakpoint to shift onto the same line as the upper one.
		const bps = addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 20, enabled: true }, { lineNumber: 21, enabled: true }]);
		assert.strictEqual(model.getBreakpoints().length, 2);

		const removedEvents: IBreakpoint[][] = [];
		const changedEvents: IBreakpoint[][] = [];
		disposables.add(model.onDidChangeBreakpoints(e => {
			if (e?.removed) {
				removedEvents.push(e.removed as IBreakpoint[]);
			}
			if (e?.changed) {
				changedEvents.push(e.changed as IBreakpoint[]);
			}
		}));

		// Simulate the editor contribution pushing updated positions after a content
		// change that collapsed line 21 onto line 20.
		const update = new Map<string, IBreakpointUpdateData>();
		update.set(bps[0].getId(), { lineNumber: 20 });
		update.set(bps[1].getId(), { lineNumber: 20 });
		model.updateBreakpoints(update);

		// The model itself must keep only one breakpoint per (uri, line, column).
		assert.strictEqual(model.getBreakpoints().length, 1, 'internal model should dedupe colliding breakpoints');

		// And the `onDidChangeBreakpoints` event must announce the dropped duplicate
		// so that consumers (notably the extension host's `vscode.debug.breakpoints`)
		// can drop their stale reference instead of keeping a ghost entry.
		const totalRemoved = removedEvents.reduce((n, list) => n + list.length, 0);
		assert.strictEqual(totalRemoved, 1, 'should fire removed event for deduped breakpoint');

		// The duplicate must not leak into the `changed` array either.
		const totalChanged = changedEvents.reduce((n, list) => n + list.length, 0);
		assert.strictEqual(totalChanged, 1, 'should only report the surviving breakpoint as changed');
	});

	test('addBreakpoints dedupes collisions and fires removed event (issue #276096)', () => {
		const modelUri = uri.file('/myfolder/myfile.js');

		addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 5, enabled: true }]);
		assert.strictEqual(model.getBreakpoints().length, 1);

		let addedCount = 0;
		let removedCount = 0;
		disposables.add(model.onDidChangeBreakpoints(e => {
			if (e?.added) {
				addedCount += e.added.length;
			}
			if (e?.removed) {
				removedCount += e.removed.length;
			}
		}));

		// Adding a second breakpoint at the same location must not grow the model
		// and must surface the dedupe as a `removed` event.
		model.addBreakpoints(modelUri, [{ lineNumber: 5, enabled: true }]);

		assert.strictEqual(model.getBreakpoints().length, 1, 'internal model should dedupe colliding breakpoints');
		assert.strictEqual(removedCount, 1, 'should fire removed event for the deduped duplicate');
		assert.strictEqual(addedCount, 0, 'duplicate must not be reported as added');
	});

	test('toggling', () => {
		const modelUri = uri.file('/myfolder/myfile.js');

		addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 5, enabled: true }, { lineNumber: 10, enabled: false }]);
		addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 12, enabled: true, condition: 'fake condition' }]);
		assert.strictEqual(model.getBreakpoints().length, 3);
		const bp = model.getBreakpoints().pop();
		if (bp) {
			model.removeBreakpoints([bp]);
		}
		assert.strictEqual(model.getBreakpoints().length, 2);

		model.setBreakpointsActivated(false);
		assert.strictEqual(model.areBreakpointsActivated(), false);
		model.setBreakpointsActivated(true);
		assert.strictEqual(model.areBreakpointsActivated(), true);
	});

	test('two files', () => {
		const modelUri1 = uri.file('/myfolder/my file first.js');
		const modelUri2 = uri.file('/secondfolder/second/second file.js');
		addBreakpointsAndCheckEvents(model, modelUri1, [{ lineNumber: 5, enabled: true }, { lineNumber: 10, enabled: false }]);
		assert.strictEqual(getExpandedBodySize(model, undefined, 9), 44);

		addBreakpointsAndCheckEvents(model, modelUri2, [{ lineNumber: 1, enabled: true }, { lineNumber: 2, enabled: true }, { lineNumber: 3, enabled: false }]);
		assert.strictEqual(getExpandedBodySize(model, undefined, 9), 110);

		assert.strictEqual(model.getBreakpoints().length, 5);
		assert.strictEqual(model.getBreakpoints({ uri: modelUri1 }).length, 2);
		assert.strictEqual(model.getBreakpoints({ uri: modelUri2 }).length, 3);
		assert.strictEqual(model.getBreakpoints({ lineNumber: 5 }).length, 1);
		assert.strictEqual(model.getBreakpoints({ column: 5 }).length, 0);

		const bp = model.getBreakpoints()[0];
		const update = new Map<string, IBreakpointUpdateData>();
		update.set(bp.getId(), { lineNumber: 100 });
		let eventFired = false;
		const toDispose = model.onDidChangeBreakpoints(e => {
			eventFired = true;
			assert.strictEqual(e?.added, undefined);
			assert.strictEqual(e?.removed, undefined);
			assert.strictEqual(e?.changed?.length, 1);
			dispose(toDispose);
		});
		model.updateBreakpoints(update);
		assert.strictEqual(eventFired, true);
		assert.strictEqual(bp.lineNumber, 100);

		assert.strictEqual(model.getBreakpoints({ enabledOnly: true }).length, 3);
		model.enableOrDisableAllBreakpoints(false);
		model.getBreakpoints().forEach(bp => {
			assert.strictEqual(bp.enabled, false);
		});
		assert.strictEqual(model.getBreakpoints({ enabledOnly: true }).length, 0);

		model.setEnablement(bp, true);
		assert.strictEqual(bp.enabled, true);

		model.removeBreakpoints(model.getBreakpoints({ uri: modelUri1 }));
		assert.strictEqual(getExpandedBodySize(model, undefined, 9), 66);

		assert.strictEqual(model.getBreakpoints().length, 3);
	});

	test('conditions', () => {
		const modelUri1 = uri.file('/myfolder/my file first.js');
		addBreakpointsAndCheckEvents(model, modelUri1, [{ lineNumber: 5, condition: 'i < 5', hitCondition: '17' }, { lineNumber: 10, condition: 'j < 3' }]);
		const breakpoints = model.getBreakpoints();

		assert.strictEqual(breakpoints[0].condition, 'i < 5');
		assert.strictEqual(breakpoints[0].hitCondition, '17');
		assert.strictEqual(breakpoints[1].condition, 'j < 3');
		assert.strictEqual(!!breakpoints[1].hitCondition, false);

		assert.strictEqual(model.getBreakpoints().length, 2);
		model.removeBreakpoints(model.getBreakpoints());
		assert.strictEqual(model.getBreakpoints().length, 0);
	});

	test('move breakpoints', () => {
		model.addBreakpoints(uri.file('/myfolder/a.js'), [{ lineNumber: 5, condition: 'i < 5', enabled: false }]);
		model.addBreakpoints(uri.file('/myfolder/sub/b.js'), [{ lineNumber: 7 }]);
		model.addBreakpoints(uri.file('/other/b.js'), [{ lineNumber: 1 }]);
		const id = model.getBreakpoints({ uri: uri.file('/myfolder/a.js') })[0].getId();
		const nestedId = model.getBreakpoints({ uri: uri.file('/myfolder/sub/b.js') })[0].getId();
		const getBreakpointState = () => model.getBreakpoints().map(bp => ({
			path: bp.originalUri.path,
			lineNumber: bp.lineNumber,
			condition: bp.condition,
			enabled: bp.enabled,
			sameId: bp.getId() === id || bp.getId() === nestedId
		})).sort((a, b) => a.path.localeCompare(b.path));

		model.moveBreakpoints(uri.file('/myfolder'), uri.file('/NewFolder'));

		assert.deepStrictEqual(getBreakpointState(), [
			{ path: '/NewFolder/a.js', lineNumber: 5, condition: 'i < 5', enabled: false, sameId: true },
			{ path: '/NewFolder/sub/b.js', lineNumber: 7, condition: undefined, enabled: true, sameId: true },
			{ path: '/other/b.js', lineNumber: 1, condition: undefined, enabled: true, sameId: false },
		]);

		model.moveBreakpoints(uri.file('/NewFolder/a.js'), uri.file('/NewFolder/renamed.js'));
		model.moveBreakpoints(uri.file('/NewFolder/sub'), uri.file('/FinalFolder/sub'));

		model.addBreakpoints(uri.file('/FinalFolder/d.js'), [{ lineNumber: 3 }]);
		assert.strictEqual(model.getBreakpoints({ lineNumber: 3 })[0].originalUri.path, '/FinalFolder/d.js');
		assert.deepStrictEqual(getBreakpointState(), [
			{ path: '/FinalFolder/d.js', lineNumber: 3, condition: undefined, enabled: true, sameId: false },
			{ path: '/FinalFolder/sub/b.js', lineNumber: 7, condition: undefined, enabled: true, sameId: true },
			{ path: '/NewFolder/renamed.js', lineNumber: 5, condition: 'i < 5', enabled: false, sameId: true },
			{ path: '/other/b.js', lineNumber: 1, condition: undefined, enabled: true, sameId: false },
		]);
	});

	test('case-only moves preserve canonical breakpoints and match equivalent URIs', () => {
		const canonicalUris = new Map<string, uri>();
		const uriIdentityService = upcastPartial<IUriIdentityService>({
			extUri: extUriIgnorePathCase,
			asCanonicalUri: resource => {
				const key = extUriIgnorePathCase.getComparisonKey(resource, true);
				const canonicalUri = canonicalUris.get(key);
				if (canonicalUri) {
					return canonicalUri.with({ fragment: resource.fragment });
				}
				canonicalUris.set(key, resource);
				return resource;
			}
		});
		const storageService = disposables.add(new TestStorageService());
		const debugStorage = disposables.add(new MockDebugStorage(storageService));
		const caseInsensitiveModel = disposables.add(new DebugModel(
			debugStorage,
			upcastPartial<ITextFileService>({ isDirty: () => false }),
			uriIdentityService,
			new NullLogService()
		));
		const source = uri.file('/TimeSeriesData/app.js');
		const renamed = uri.file('/TimeseriesData/app.js');
		const breakpoint = caseInsensitiveModel.addBreakpoints(source, [{ lineNumber: 1 }])[0];

		caseInsensitiveModel.moveBreakpoints(uri.file('/TimeSeriesData'), uri.file('/TimeseriesData'));
		caseInsensitiveModel.setBreakpointSessionData('session', {}, new Map([[breakpoint.getId(), {
			verified: true,
			source: { name: 'app.js', path: renamed.fsPath },
			line: 1
		}]]));
		caseInsensitiveModel.addBreakpoints(renamed, [{ lineNumber: 3 }]);

		assert.deepStrictEqual(caseInsensitiveModel.getBreakpoints({ uri: renamed }).map(bp => ({
			originalPath: bp.originalUri.path,
			sourcePath: bp.uri.path,
			lineNumber: bp.lineNumber,
		})), [
			{ originalPath: '/TimeSeriesData/app.js', sourcePath: '/TimeSeriesData/app.js', lineNumber: 1 },
			{ originalPath: '/TimeSeriesData/app.js', sourcePath: '/TimeSeriesData/app.js', lineNumber: 3 },
		]);
		assert.strictEqual(caseInsensitiveModel.getBreakpoints({ originalUri: renamed }).length, 2);

		caseInsensitiveModel.moveBreakpoints(uri.file('/TimeseriesData'), uri.file('/Archive'));
		assert.deepStrictEqual(caseInsensitiveModel.getBreakpoints().map(bp => bp.originalUri.path).sort(), [
			'/Archive/app.js',
			'/Archive/app.js',
		]);
	});

	test('moving a file does not remap breakpoints added to the old path', () => {
		const source = uri.file('/source/file.js');
		const target = uri.file('/target/file.js');
		const movedBreakpoint = model.addBreakpoints(source, [{ lineNumber: 1 }])[0];

		model.moveBreakpoints(source, target);
		model.addBreakpoints(source, [{ lineNumber: 2 }]);

		assert.deepStrictEqual(model.getBreakpoints().map(bp => ({ path: bp.originalUri.path, sameId: bp.getId() === movedBreakpoint.getId() })), [
			{ path: '/target/file.js', sameId: true },
			{ path: '/source/file.js', sameId: false },
		]);
	});

	test('moving breakpoints preserves trigger activation and reports changes', () => {
		const source = uri.file('/source/file.js');
		const target = uri.file('/target/file.js');
		const breakpoint = model.addBreakpoints(source, [{ lineNumber: 1, triggeredBy: 'trigger' }])[0];
		breakpoint.setSessionDidTrigger('session');
		let changeEventCount = 0;
		disposables.add(model.onDidChangeBreakpoints(e => {
			changeEventCount++;
			assert.deepStrictEqual({
				added: e?.added,
				removed: e?.removed,
				changed: e?.changed?.map(bp => bp.getId()),
				sessionOnly: e?.sessionOnly,
			}, {
				added: undefined,
				removed: undefined,
				changed: [breakpoint.getId()],
				sessionOnly: false,
			});
		}));

		model.moveBreakpoints(source, target);

		assert.strictEqual(changeEventCount, 1);
		assert.strictEqual(breakpoint.originalUri.path, target.path);
		assert.strictEqual(breakpoint.getSessionDidTrigger('session'), true);
	});

	test('moving breakpoints reports duplicates removed at the destination', () => {
		const source = uri.file('/zsource/file.js');
		const target = uri.file('/atarget/file.js');
		const existingBreakpoint = model.addBreakpoints(target, [{ lineNumber: 1 }])[0];
		const movedBreakpoint = model.addBreakpoints(source, [{ lineNumber: 1 }])[0];
		let changedIds: string[] | undefined;
		let removedIds: string[] | undefined;
		disposables.add(model.onDidChangeBreakpoints(e => {
			changedIds = e?.changed?.map(bp => bp.getId());
			removedIds = e?.removed?.map(bp => bp.getId());
		}));

		model.moveBreakpoints(source, target);

		assert.deepStrictEqual({
			modelIds: model.getBreakpoints().map(bp => bp.getId()),
			changedIds,
			removedIds,
			added: undefined,
		}, {
			modelIds: [movedBreakpoint.getId()],
			changedIds: [movedBreakpoint.getId()],
			removedIds: [existingBreakpoint.getId()],
			added: undefined,
		});
	});

	test('function breakpoints', () => {
		model.addFunctionBreakpoint({ name: 'foo' }, '1');
		model.addFunctionBreakpoint({ name: 'bar' }, '2');
		model.updateFunctionBreakpoint('1', { name: 'fooUpdated' });
		model.updateFunctionBreakpoint('2', { name: 'barUpdated' });

		const functionBps = model.getFunctionBreakpoints();
		assert.strictEqual(functionBps[0].name, 'fooUpdated');
		assert.strictEqual(functionBps[1].name, 'barUpdated');

		model.removeFunctionBreakpoints();
		assert.strictEqual(model.getFunctionBreakpoints().length, 0);
	});

	test('multiple sessions', () => {
		const modelUri = uri.file('/myfolder/myfile.js');
		addBreakpointsAndCheckEvents(model, modelUri, [{ lineNumber: 5, enabled: true, condition: 'x > 5' }, { lineNumber: 10, enabled: false }]);
		const breakpoints = model.getBreakpoints();
		const session = disposables.add(createTestSession(model));
		const data = new Map<string, DebugProtocol.Breakpoint>();

		assert.strictEqual(breakpoints[0].lineNumber, 5);
		assert.strictEqual(breakpoints[1].lineNumber, 10);

		data.set(breakpoints[0].getId(), { verified: false, line: 10 });
		data.set(breakpoints[1].getId(), { verified: true, line: 50 });
		model.setBreakpointSessionData(session.getId(), {}, data);
		assert.strictEqual(breakpoints[0].lineNumber, 5);
		assert.strictEqual(breakpoints[1].lineNumber, 50);

		const session2 = disposables.add(createTestSession(model));
		const data2 = new Map<string, DebugProtocol.Breakpoint>();
		data2.set(breakpoints[0].getId(), { verified: true, line: 100 });
		data2.set(breakpoints[1].getId(), { verified: true, line: 500 });
		model.setBreakpointSessionData(session2.getId(), {}, data2);

		// Breakpoint is verified only once, show that line
		assert.strictEqual(breakpoints[0].lineNumber, 100);
		// Breakpoint is verified two times, show the original line
		assert.strictEqual(breakpoints[1].lineNumber, 10);

		model.setBreakpointSessionData(session.getId(), {}, undefined);
		// No more double session verification
		assert.strictEqual(breakpoints[0].lineNumber, 100);
		assert.strictEqual(breakpoints[1].lineNumber, 500);

		assert.strictEqual(breakpoints[0].supported, false);
		const data3 = new Map<string, DebugProtocol.Breakpoint>();
		data3.set(breakpoints[0].getId(), { verified: true, line: 500 });
		model.setBreakpointSessionData(session2.getId(), { supportsConditionalBreakpoints: true }, data2);
		assert.strictEqual(breakpoints[0].supported, true);
	});

	test('exception breakpoints', () => {
		let eventCount = 0;
		disposables.add(model.onDidChangeBreakpoints(() => eventCount++));
		model.setExceptionBreakpointsForSession('session-id-1', [{ filter: 'uncaught', label: 'UNCAUGHT', default: true }]);
		assert.strictEqual(eventCount, 1);
		let exceptionBreakpoints = model.getExceptionBreakpointsForSession('session-id-1');
		assert.strictEqual(exceptionBreakpoints.length, 1);
		assert.strictEqual(exceptionBreakpoints[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpoints[0].enabled, true);

		model.setExceptionBreakpointsForSession('session-id-2', [{ filter: 'uncaught', label: 'UNCAUGHT' }, { filter: 'caught', label: 'CAUGHT' }]);
		assert.strictEqual(eventCount, 2);
		exceptionBreakpoints = model.getExceptionBreakpointsForSession('session-id-2');
		assert.strictEqual(exceptionBreakpoints.length, 2);
		assert.strictEqual(exceptionBreakpoints[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpoints[0].enabled, true);
		assert.strictEqual(exceptionBreakpoints[1].filter, 'caught');
		assert.strictEqual(exceptionBreakpoints[1].label, 'CAUGHT');
		assert.strictEqual(exceptionBreakpoints[1].enabled, false);

		model.setExceptionBreakpointsForSession('session-id-3', [{ filter: 'all', label: 'ALL' }]);
		assert.strictEqual(eventCount, 3);
		assert.strictEqual(model.getExceptionBreakpointsForSession('session-id-3').length, 1);
		exceptionBreakpoints = model.getExceptionBreakpoints();
		assert.strictEqual(exceptionBreakpoints[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpoints[0].enabled, true);
		assert.strictEqual(exceptionBreakpoints[1].filter, 'caught');
		assert.strictEqual(exceptionBreakpoints[1].label, 'CAUGHT');
		assert.strictEqual(exceptionBreakpoints[1].enabled, false);
		assert.strictEqual(exceptionBreakpoints[2].filter, 'all');
		assert.strictEqual(exceptionBreakpoints[2].label, 'ALL');
	});

	test('exception breakpoints multiple sessions', () => {
		let eventCount = 0;
		disposables.add(model.onDidChangeBreakpoints(() => eventCount++));

		model.setExceptionBreakpointsForSession('session-id-4', [{ filter: 'uncaught', label: 'UNCAUGHT', default: true }, { filter: 'caught', label: 'CAUGHT' }]);
		model.setExceptionBreakpointFallbackSession('session-id-4');
		assert.strictEqual(eventCount, 1);
		let exceptionBreakpointsForSession = model.getExceptionBreakpointsForSession('session-id-4');
		assert.strictEqual(exceptionBreakpointsForSession.length, 2);
		assert.strictEqual(exceptionBreakpointsForSession[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpointsForSession[1].filter, 'caught');

		model.setExceptionBreakpointsForSession('session-id-5', [{ filter: 'all', label: 'ALL' }, { filter: 'caught', label: 'CAUGHT' }]);
		assert.strictEqual(eventCount, 2);
		exceptionBreakpointsForSession = model.getExceptionBreakpointsForSession('session-id-5');
		let exceptionBreakpointsForUndefined = model.getExceptionBreakpointsForSession(undefined);
		assert.strictEqual(exceptionBreakpointsForSession.length, 2);
		assert.strictEqual(exceptionBreakpointsForSession[0].filter, 'caught');
		assert.strictEqual(exceptionBreakpointsForSession[1].filter, 'all');
		assert.strictEqual(exceptionBreakpointsForUndefined.length, 2);
		assert.strictEqual(exceptionBreakpointsForUndefined[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpointsForUndefined[1].filter, 'caught');

		model.removeExceptionBreakpointsForSession('session-id-4');
		assert.strictEqual(eventCount, 2);
		exceptionBreakpointsForUndefined = model.getExceptionBreakpointsForSession(undefined);
		assert.strictEqual(exceptionBreakpointsForUndefined.length, 2);
		assert.strictEqual(exceptionBreakpointsForUndefined[0].filter, 'uncaught');
		assert.strictEqual(exceptionBreakpointsForUndefined[1].filter, 'caught');

		model.setExceptionBreakpointFallbackSession('session-id-5');
		assert.strictEqual(eventCount, 2);
		exceptionBreakpointsForUndefined = model.getExceptionBreakpointsForSession(undefined);
		assert.strictEqual(exceptionBreakpointsForUndefined.length, 2);
		assert.strictEqual(exceptionBreakpointsForUndefined[0].filter, 'caught');
		assert.strictEqual(exceptionBreakpointsForUndefined[1].filter, 'all');

		const exceptionBreakpoints = model.getExceptionBreakpoints();
		assert.strictEqual(exceptionBreakpoints.length, 3);
	});

	test('instruction breakpoints', () => {
		let eventCount = 0;
		disposables.add(model.onDidChangeBreakpoints(() => eventCount++));
		//address: string, offset: number, condition?: string, hitCondition?: string
		model.addInstructionBreakpoint({ instructionReference: '0xCCCCFFFF', offset: 0, address: 0n, canPersist: false });

		assert.strictEqual(eventCount, 1);
		let instructionBreakpoints = model.getInstructionBreakpoints();
		assert.strictEqual(instructionBreakpoints.length, 1);
		assert.strictEqual(instructionBreakpoints[0].instructionReference, '0xCCCCFFFF');
		assert.strictEqual(instructionBreakpoints[0].offset, 0);

		model.addInstructionBreakpoint({ instructionReference: '0xCCCCEEEE', offset: 1, address: 0n, canPersist: false });
		assert.strictEqual(eventCount, 2);
		instructionBreakpoints = model.getInstructionBreakpoints();
		assert.strictEqual(instructionBreakpoints.length, 2);
		assert.strictEqual(instructionBreakpoints[0].instructionReference, '0xCCCCFFFF');
		assert.strictEqual(instructionBreakpoints[0].offset, 0);
		assert.strictEqual(instructionBreakpoints[1].instructionReference, '0xCCCCEEEE');
		assert.strictEqual(instructionBreakpoints[1].offset, 1);
	});

	test('data breakpoints', () => {
		let eventCount = 0;
		disposables.add(model.onDidChangeBreakpoints(() => eventCount++));

		model.addDataBreakpoint({ description: 'label', src: { type: DataBreakpointSetType.Variable, dataId: 'id' }, canPersist: true, accessTypes: ['read'], accessType: 'read' }, '1');
		model.addDataBreakpoint({ description: 'second', src: { type: DataBreakpointSetType.Variable, dataId: 'secondId' }, canPersist: false, accessTypes: ['readWrite'], accessType: 'readWrite' }, '2');
		model.updateDataBreakpoint('1', { condition: 'aCondition' });
		model.updateDataBreakpoint('2', { hitCondition: '10' });
		const dataBreakpoints = model.getDataBreakpoints();
		assert.strictEqual(dataBreakpoints[0].canPersist, true);
		assert.deepStrictEqual(dataBreakpoints[0].src, { type: DataBreakpointSetType.Variable, dataId: 'id' });
		assert.strictEqual(dataBreakpoints[0].accessType, 'read');
		assert.strictEqual(dataBreakpoints[0].condition, 'aCondition');
		assert.strictEqual(dataBreakpoints[1].canPersist, false);
		assert.strictEqual(dataBreakpoints[1].description, 'second');
		assert.strictEqual(dataBreakpoints[1].accessType, 'readWrite');
		assert.strictEqual(dataBreakpoints[1].hitCondition, '10');

		assert.strictEqual(eventCount, 4);

		model.removeDataBreakpoints(dataBreakpoints[0].getId());
		assert.strictEqual(eventCount, 5);
		assert.strictEqual(model.getDataBreakpoints().length, 1);

		model.removeDataBreakpoints();
		assert.strictEqual(model.getDataBreakpoints().length, 0);
		assert.strictEqual(eventCount, 6);
	});

	test('message and class name', () => {
		const modelUri = uri.file('/myfolder/my file first.js');
		addBreakpointsAndCheckEvents(model, modelUri, [
			{ lineNumber: 5, enabled: true, condition: 'x > 5' },
			{ lineNumber: 10, enabled: false },
			{ lineNumber: 12, enabled: true, logMessage: 'hello' },
			{ lineNumber: 15, enabled: true, hitCondition: '12' },
			{ lineNumber: 500, enabled: true },
		]);
		const breakpoints = model.getBreakpoints();
		const ls = new MockLabelService();

		let result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[0], ls, model);
		assert.strictEqual(result.message, 'Condition: x > 5');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-conditional');

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[1], ls, model);
		assert.strictEqual(result.message, 'Disabled Breakpoint');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-disabled');

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[2], ls, model);
		assert.strictEqual(result.message, 'Log Message: hello');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-log');

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[3], ls, model);
		assert.strictEqual(result.message, 'Hit Count: 12');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-conditional');

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[4], ls, model);
		assert.strictEqual(result.message, ls.getUriLabel(breakpoints[4].uri));
		assert.strictEqual(result.icon.id, 'debug-breakpoint');

		result = getBreakpointMessageAndIcon(State.Stopped, false, breakpoints[2], ls, model);
		assert.strictEqual(result.message, 'Disabled Logpoint');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-log-disabled');

		model.addDataBreakpoint({ description: 'label', canPersist: true, accessTypes: ['read'], accessType: 'read', src: { type: DataBreakpointSetType.Variable, dataId: 'id' } });
		const dataBreakpoints = model.getDataBreakpoints();
		result = getBreakpointMessageAndIcon(State.Stopped, true, dataBreakpoints[0], ls, model);
		assert.strictEqual(result.message, 'Data Breakpoint');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-data');

		const functionBreakpoint = model.addFunctionBreakpoint({ name: 'foo' }, '1');
		result = getBreakpointMessageAndIcon(State.Stopped, true, functionBreakpoint, ls, model);
		assert.strictEqual(result.message, 'Function Breakpoint');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-function');

		const data = new Map<string, DebugProtocol.Breakpoint>();
		data.set(breakpoints[0].getId(), { verified: false, line: 10 });
		data.set(breakpoints[1].getId(), { verified: true, line: 50 });
		data.set(breakpoints[2].getId(), { verified: true, line: 50, message: 'world' });
		data.set(functionBreakpoint.getId(), { verified: true });
		model.setBreakpointSessionData('mocksessionid', { supportsFunctionBreakpoints: false, supportsDataBreakpoints: true, supportsLogPoints: true }, data);

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[0], ls, model);
		assert.strictEqual(result.message, 'Unverified Breakpoint');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-unverified');

		result = getBreakpointMessageAndIcon(State.Stopped, true, functionBreakpoint, ls, model);
		assert.strictEqual(result.message, 'Function breakpoints not supported by this debug type');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-function-unverified');

		result = getBreakpointMessageAndIcon(State.Stopped, true, breakpoints[2], ls, model);
		assert.strictEqual(result.message, 'Log Message: hello, world');
		assert.strictEqual(result.icon.id, 'debug-breakpoint-log');
	});

	test('decorations', () => {
		const modelUri = uri.file('/myfolder/my file first.js');
		const languageId = 'testMode';
		const textModel = createTextModel(
			['this is line one', 'this is line two', '    this is line three it has whitespace at start', 'this is line four', 'this is line five'].join('\n'),
			languageId
		);
		addBreakpointsAndCheckEvents(model, modelUri, [
			{ lineNumber: 1, enabled: true, condition: 'x > 5' },
			{ lineNumber: 2, column: 4, enabled: false },
			{ lineNumber: 3, enabled: true, logMessage: 'hello' },
			{ lineNumber: 500, enabled: true },
		]);
		const breakpoints = model.getBreakpoints();

		const instantiationService = new TestInstantiationService();
		const debugService = new MockDebugService();
		debugService.getModel = () => model;
		instantiationService.stub(IDebugService, debugService);
		instantiationService.stub(ILabelService, new MockLabelService());
		instantiationService.stub(ILanguageService, disposables.add(new LanguageService()));
		let decorations = instantiationService.invokeFunction(accessor => createBreakpointDecorations(accessor, textModel, breakpoints, State.Running, true, true));
		assert.strictEqual(decorations.length, 3); // last breakpoint filtered out since it has a large line number
		assert.deepStrictEqual(decorations[0].range, new Range(1, 1, 1, 2));
		assert.deepStrictEqual(decorations[1].range, new Range(2, 4, 2, 5));
		assert.deepStrictEqual(decorations[2].range, new Range(3, 5, 3, 6));
		assert.strictEqual(decorations[0].options.beforeContentClassName, undefined);
		assert.strictEqual(decorations[1].options.before?.inlineClassName, `debug-breakpoint-placeholder`);
		assert.strictEqual(decorations[1].options.before?.widthInEm, 0.9);
		assert.strictEqual(decorations[0].options.overviewRuler?.position, OverviewRulerLane.Left);
		const expected = new MarkdownString(undefined, { isTrusted: true, supportThemeIcons: true }).appendCodeblock(languageId, 'Condition: x > 5');
		assert.deepStrictEqual(decorations[0].options.glyphMarginHoverMessage, expected);

		decorations = instantiationService.invokeFunction(accessor => createBreakpointDecorations(accessor, textModel, breakpoints, State.Running, true, false));
		assert.strictEqual(decorations[0].options.overviewRuler, null);

		textModel.dispose();
		instantiationService.dispose();
	});

	test('updates when storage changes', () => {
		const storage1 = disposables.add(new TestStorageService());
		const debugStorage1 = disposables.add(new MockDebugStorage(storage1));
		// eslint-disable-next-line local/code-no-any-casts
		const model1 = disposables.add(new DebugModel(debugStorage1, <any>{ isDirty: (e: any) => false }, mockUriIdentityService, new NullLogService()));

		// 1. create breakpoints in the first model
		const modelUri = uri.file('/myfolder/my file first.js');
		const first = [
			{ lineNumber: 1, enabled: true, condition: 'x > 5' },
			{ lineNumber: 2, column: 4, enabled: false },
		];

		addBreakpointsAndCheckEvents(model1, modelUri, first);
		debugStorage1.storeBreakpoints(model1);
		const stored = storage1.get('debug.breakpoint', StorageScope.WORKSPACE);

		// 2. hydrate a new model and ensure external breakpoints get applied
		const storage2 = disposables.add(new TestStorageService());
		// eslint-disable-next-line local/code-no-any-casts
		const model2 = disposables.add(new DebugModel(disposables.add(new MockDebugStorage(storage2)), <any>{ isDirty: (e: any) => false }, mockUriIdentityService, new NullLogService()));
		storage2.store('debug.breakpoint', stored, StorageScope.WORKSPACE, StorageTarget.USER, /* external= */ true);
		assert.deepStrictEqual(model2.getBreakpoints().map(b => b.getId()), model1.getBreakpoints().map(b => b.getId()));

		// 3. ensure non-external changes are ignored
		storage2.store('debug.breakpoint', '[]', StorageScope.WORKSPACE, StorageTarget.USER, /* external= */ false);
		assert.deepStrictEqual(model2.getBreakpoints().map(b => b.getId()), model1.getBreakpoints().map(b => b.getId()));
	});
});
