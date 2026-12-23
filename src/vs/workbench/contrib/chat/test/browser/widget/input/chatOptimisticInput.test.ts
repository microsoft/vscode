/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { ChatDynamicVariableModel } from '../../../../browser/attachments/chatDynamicVariables.js';
import { IChatWidget, IChatWidgetService } from '../../../../browser/chat.js';
import { captureOptimisticInput, IChatOptimisticInput } from '../../../../browser/widget/input/chatOptimisticInput.js';
import { IDynamicVariable } from '../../../../common/attachments/chatVariables.js';
import { IChatModelReference, IChatService } from '../../../../common/chatService/chatService.js';

suite('ChatOptimisticInput', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('retains the chat until the outcome is known', () => {
		// A fork opens before its command settles, which releases the source chat. Releasing it
		// persists its draft when no reference remains, so the captured input must outlive that.
		const inputText = '/fork keep the source alive';
		const state = observableValue('sourceInput', { inputText, attachments: [] });
		const composer = { attachmentModel: { get attachments() { return state.get().attachments; } } };
		const events: string[] = [];
		const widget = {
			viewModel: {
				sessionResource: URI.parse('agent-host-copilot:/source'),
				model: {
					inputModel: {
						state,
						setState: (change: Partial<ReturnType<typeof state.get>>) => {
							events.push(`setState ${JSON.stringify(change)}`);
							state.set({ ...state.get(), ...change }, undefined);
						},
					},
				},
			},
			getInput: () => state.get().inputText,
			getContrib: () => undefined,
			input: composer,
			inputPart: composer,
		} as unknown as IChatWidget;
		const chatWidgetService = upcastPartial<IChatWidgetService>({ getAllWidgets: () => [widget] });
		const chatService = upcastPartial<IChatService>({
			acquireExistingSession: (resource: URI) => {
				events.push(`acquire ${resource.toString()}`);
				return upcastPartial<IChatModelReference>({ dispose: () => { events.push('release'); } });
			},
		});

		const completed = captureOptimisticInput(widget, chatService, chatWidgetService, 'Forking')!;
		events.push('completed');
		completed.complete();
		completed.dispose();
		const completedState = state.get();

		state.set({ inputText, attachments: [] }, undefined);
		const failed = captureOptimisticInput(widget, chatService, chatWidgetService, 'Forking')!;
		events.push('failed');
		failed.dispose();
		failed.dispose();

		assert.deepStrictEqual({ events, completedState, failedState: state.get() }, {
			events: [
				'acquire agent-host-copilot:/source',
				'completed',
				'setState {"inputText":"","attachments":[]}',
				'release',
				'acquire agent-host-copilot:/source',
				'failed',
				'release',
			],
			completedState: { inputText: '', attachments: [] },
			failedState: { inputText, attachments: [] },
		});
	});

	test('an acknowledged draft clears at once and returns only to an empty composer when the command fails', () => {
		const inputText = '/fork acknowledge me';
		const state = observableValue('sourceInput', { inputText, attachments: [] as unknown[], contrib: {} as Record<string, unknown> });
		const composer = { attachmentModel: { get attachments() { return state.get().attachments; } } };
		// The references in the composer's editor, which reach its input model only after a delay.
		let editorReferences: IDynamicVariable[] = [];
		const widget = {
			viewModel: {
				sessionResource: URI.parse('agent-host-copilot:/source'),
				model: { inputModel: { state, setState: (change: Partial<ReturnType<typeof state.get>>) => state.set({ ...state.get(), ...change, contrib: { ...state.get().contrib, ...change.contrib } }, undefined) } },
			},
			getInput: () => state.get().inputText,
			getContrib: (id: string) => id === ChatDynamicVariableModel.ID ? { variables: editorReferences } : undefined,
			supportsFileReferences: true,
			input: composer,
			inputPart: composer,
		} as unknown as IChatWidget;
		const chatService = upcastPartial<IChatService>({ acquireExistingSession: () => upcastPartial<IChatModelReference>({ dispose: () => { } }) });
		// Another composer the chat moved to, such as an editor, holds typing that its input model does not have yet.
		let movedTo: IChatWidget | undefined;
		const chatWidgetService = upcastPartial<IChatWidgetService>({ getAllWidgets: () => movedTo ? [widget, movedTo] : [widget] });
		const observed: { readonly case: string; readonly whilePending: string; readonly settled: string; readonly references: readonly string[] | undefined }[] = [];
		const settle = (name: string, outcome: (input: IChatOptimisticInput) => void) => {
			state.set({ inputText, attachments: [], contrib: {} }, undefined);
			const input = captureOptimisticInput(widget, chatService, chatWidgetService, 'Forking')!;
			input.acknowledge();
			const whilePending = state.get().inputText;
			outcome(input);
			input.dispose();
			const references = state.get().contrib[ChatDynamicVariableModel.ID] as IDynamicVariable[] | undefined;
			observed.push({ case: name, whilePending, settled: state.get().inputText, references: references?.map(reference => reference.id) });
		};

		settle('completed', input => input.complete());
		settle('failed', () => { });
		editorReferences = [{ id: 'vscode.file', fullName: 'a.ts', range: new Range(1, 7, 1, 15), data: URI.file('/a.ts') }];
		settle('failed with a reference newer than its draft', () => { });
		editorReferences = [];
		settle('failed after a new draft', () => state.set({ ...state.get(), inputText: 'next prompt' }, undefined));
		settle('failed after a later submission was acknowledged', () => {
			state.set({ ...state.get(), inputText: '/handoff later' }, undefined);
			const later = captureOptimisticInput(widget, chatService, chatWidgetService, 'Handing off')!;
			later.acknowledge();
			later.complete();
		});
		settle('completed after the same draft was typed again', input => {
			state.set({ ...state.get(), inputText }, undefined);
			input.complete();
		});
		settle('failed while typing in the composer the chat moved to', () => {
			const elsewhere = { attachmentModel: { attachments: [] } };
			movedTo = { viewModel: widget.viewModel, getInput: () => 'typed elsewhere', input: elsewhere, inputPart: elsewhere } as unknown as IChatWidget;
		});
		movedTo = undefined;
		settle('failed after its widget closed', () => { (widget as { input: unknown }).input = undefined; });
		// Submitted from an inline request edit: the composer's own draft is not the command's.
		(widget as { input: unknown }).input = { attachmentModel: { attachments: [] } };
		settle('from an inline edit', input => input.complete());

		assert.deepStrictEqual(observed, [
			{ case: 'completed', whilePending: '', settled: '', references: [] },
			{ case: 'failed', whilePending: '', settled: inputText, references: [] },
			{ case: 'failed with a reference newer than its draft', whilePending: '', settled: inputText, references: ['vscode.file'] },
			{ case: 'failed after a new draft', whilePending: '', settled: 'next prompt', references: [] },
			{ case: 'failed after a later submission was acknowledged', whilePending: '', settled: '', references: [] },
			{ case: 'completed after the same draft was typed again', whilePending: '', settled: inputText, references: [] },
			{ case: 'failed while typing in the composer the chat moved to', whilePending: '', settled: '', references: [] },
			{ case: 'failed after its widget closed', whilePending: '', settled: inputText, references: [] },
			{ case: 'from an inline edit', whilePending: inputText, settled: inputText, references: undefined },
		]);
	});
});
