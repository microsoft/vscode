/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import type * as vscode from 'vscode';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CodeActionTriggerType, CompletionTriggerKind } from '../../../../editor/common/languages.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { ICodeActionListDto, ICodeLensListDto, ICommandDto, IInlayHintsDto, ISuggestResultDto } from '../../common/extHost.protocol.js';
import { NullApiDeprecationService } from '../../common/extHostApiDeprecationService.js';
import { ExtHostCommands } from '../../common/extHostCommands.js';
import { ExtHostDiagnostics } from '../../common/extHostDiagnostics.js';
import { ExtHostDocuments } from '../../common/extHostDocuments.js';
import { ExtHostDocumentsAndEditors } from '../../common/extHostDocumentsAndEditors.js';
import { ExtHostLanguageFeatures } from '../../common/extHostLanguageFeatures.js';
import { IExtHostTelemetry } from '../../common/extHostTelemetry.js';
import { CodeAction, CodeLens, CompletionItem, InlayHint, InlayHintLabelPart, Position, Range, WorkspaceEdit } from '../../common/extHostTypes.js';
import { URITransformerService } from '../../common/extHostUriTransformerService.js';
import { AnyCallRPCProtocol } from './testRPCProtocol.js';

suite('ExtHostLanguageFeatures provider disposal', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.file('/test/document.txt');
	const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 5 };
	const kinds = ['codeLens', 'codeAction', 'completion', 'inlayHint'] as const;
	type Kind = typeof kinds[number];
	type Result = ICodeLensListDto | ICodeActionListDto | ISuggestResultDto | IInlayHintsDto;
	let features: ExtHostLanguageFeatures;
	let commands: ExtHostCommands;
	let documents: ExtHostDocuments;
	let handle: number;

	teardown(() => sinon.restore());

	const times = <T>(count: number, create: () => T): T[] => Array.from({ length: count }, create);

	setup(() => {
		const captureHandle = (value: number) => { handle = value; };
		const rpc = AnyCallRPCProtocol({
			$registerCodeLensSupport: captureHandle,
			$registerCodeActionSupport: captureHandle,
			$registerCompletionsProvider: captureHandle,
			$registerInlayHintsProvider: captureHandle
		});
		const telemetry = new class extends mock<IExtHostTelemetry>() {
			override onExtensionError(): boolean { return true; }
		};
		commands = new ExtHostCommands(rpc, new NullLogService(), telemetry);
		const documentsAndEditors = new ExtHostDocumentsAndEditors(rpc, new NullLogService());
		documentsAndEditors.$acceptDocumentsAndEditorsDelta({
			addedDocuments: [{ uri: resource, lines: [''], EOL: '\n', versionId: 1, languageId: 'plaintext', isDirty: false, encoding: 'utf8' }]
		});
		store.add(toDisposable(() => documentsAndEditors.$acceptDocumentsAndEditorsDelta({ removedDocuments: [resource] })));
		documents = store.add(new ExtHostDocuments(rpc, documentsAndEditors));
		const diagnostics = new class extends mock<ExtHostDiagnostics>() {
			override getDiagnostics(): [] { return []; }
		};
		features = store.add(new ExtHostLanguageFeatures(rpc, new URITransformerService(null), documents, commands, diagnostics,
			new NullLogService(), NullApiDeprecationService, telemetry));
	});

	function createProvider(kind: Kind, pending?: DeferredPromise<void>, resolvePending?: DeferredPromise<void>, count = 1): { registration: vscode.Disposable; request: () => Promise<Result | undefined> } {
		const command = { command: 'provider-disposal-test', title: 'Test', arguments: [{ value: kind }] };
		const selector = { scheme: 'file' };
		switch (kind) {
			case 'codeLens': {
				const registration = store.add(features.registerCodeLensProvider(nullExtensionDescription, selector, {
					provideCodeLenses: async () => {
						await pending?.p;
						return times(count, () => new CodeLens(new Range(0, 0, 0, 1), resolvePending ? undefined : command));
					},
					resolveCodeLens: async lens => {
						await resolvePending?.p;
						lens.command = command;
						return lens;
					}
				}));
				return { registration, request: () => features.$provideCodeLenses(handle, resource, CancellationToken.None) };
			}
			case 'codeAction': {
				const registration = store.add(features.registerCodeActionProvider(nullExtensionDescription, selector, {
					provideCodeActions: async () => {
						await pending?.p;
						return times(count, () => {
							const action = new CodeAction('Test');
							action.command = command;
							return action;
						});
					},
					resolveCodeAction: async action => {
						await resolvePending?.p;
						action.edit = new WorkspaceEdit();
						action.edit.insert(resource, new Position(0, 0), 'resolved');
						return action;
					}
				}));
				return { registration, request: () => features.$provideCodeActions(handle, resource, range, { trigger: CodeActionTriggerType.Invoke }, CancellationToken.None) };
			}
			case 'completion': {
				const registration = store.add(features.registerCompletionItemProvider(nullExtensionDescription, selector, {
					provideCompletionItems: async () => {
						await pending?.p;
						return times(count, () => {
							const item = new CompletionItem('Test');
							item.command = command;
							return item;
						});
					},
					resolveCompletionItem: async item => {
						await resolvePending?.p;
						return item;
					}
				}, []));
				return { registration, request: () => features.$provideCompletionItems(handle, resource, { lineNumber: 1, column: 1 }, { triggerKind: CompletionTriggerKind.Invoke }, CancellationToken.None) };
			}
			case 'inlayHint': {
				const registration = store.add(features.registerInlayHintsProvider(nullExtensionDescription, selector, {
					provideInlayHints: async () => {
						await pending?.p;
						return times(count, () => {
							const part = new InlayHintLabelPart('Test');
							part.command = command;
							return new InlayHint(new Position(0, 0), [part]);
						});
					},
					resolveInlayHint: async item => {
						await resolvePending?.p;
						return item;
					}
				}));
				return { registration, request: () => features.$provideInlayHints(handle, resource, range, CancellationToken.None) };
			}
		}
	}

	function release(kind: Kind, result: Result): void {
		switch (kind) {
			case 'codeLens': features.$releaseCodeLenses(handle, (result as ICodeLensListDto).cacheId!); break;
			case 'codeAction': features.$releaseCodeActions(handle, (result as ICodeActionListDto).cacheId!); break;
			case 'completion': features.$releaseCompletionItems(handle, (result as ISuggestResultDto).x!); break;
			case 'inlayHint': features.$releaseInlayHints(handle, (result as IInlayHintsDto).cacheId!); break;
		}
	}

	function resolveResult(kind: Kind, result: Result) {
		const cacheId = kind === 'completion' ? (result as ISuggestResultDto).x : (result as IInlayHintsDto | ICodeActionListDto | ICodeLensListDto).cacheId;
		assert.ok(typeof cacheId === 'number');
		switch (kind) {
			case 'codeLens': return features.$resolveCodeLens(handle, (result as ICodeLensListDto).lenses[0], CancellationToken.None);
			case 'codeAction': return features.$resolveCodeAction(handle, [cacheId, 0], CancellationToken.None);
			case 'completion': return features.$resolveCompletionItem(handle, [cacheId, 0], CancellationToken.None);
			case 'inlayHint': return features.$resolveInlayHint(handle, [cacheId, 0], CancellationToken.None);
		}
	}

	/** Returns the commands converted for provider results, in conversion order. */
	function convertedCommands(convert: sinon.SinonSpy<Parameters<ExtHostCommands['converter']['toInternal']>, ICommandDto | undefined>): ICommandDto[] {
		return convert.returnValues.filter((value): value is ICommandDto => typeof value?.$ident === 'string');
	}

	for (const kind of kinds) {
		test(`${kind} keeps commands of an accepted result until its release after unregistration`, async () => {
			const provider = createProvider(kind);
			const convert = sinon.spy(commands.converter, 'toInternal');
			const commandHandler = sinon.spy();
			store.add(commands.registerCommand(true, 'provider-disposal-test', commandHandler));
			const result = await provider.request();
			assert.ok(result);
			const [command] = convertedCommands(convert);

			// Accepting a result applies its edit before running its command, and the edit can unregister the provider.
			store.add(documents.onDidChangeDocument(() => provider.registration.dispose()));
			documents.$acceptModelChanged(resource, {
				changes: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, rangeOffset: 0, rangeLength: 0, text: 'Test' }],
				eol: '\n', versionId: 2, isUndoing: false, isRedoing: false, isFlush: false, isEolChange: false, detailedReason: undefined
			}, true);
			await commands.$executeContributedCommand(command.id, ...command.arguments!);
			release(kind, result);

			assert.deepStrictEqual({ calls: commandHandler.args, cached: commands.converter.fromInternal(command) }, { calls: [[{ value: kind }]], cached: undefined });
		});

		test(`${kind} ignores results arriving after unregistration`, async () => {
			const pending = new DeferredPromise<void>();
			const provider = createProvider(kind, pending);
			const convert = sinon.spy(commands.converter, 'toInternal');
			const request = provider.request();
			provider.registration.dispose();
			await pending.complete();
			assert.deepStrictEqual({ result: await request, conversions: convert.callCount }, { result: undefined, conversions: 0 });
		});

		test(`${kind} releases the commands of a result whose conversion fails`, async () => {
			const provider = createProvider(kind, undefined, undefined, 2);
			// Convert the first command, then fail on the second
			const toInternal = commands.converter.toInternal.bind(commands.converter);
			let calls = 0;
			const convert = sinon.stub(commands.converter, 'toInternal').callsFake((command, disposables) => {
				if (++calls > 1) {
					throw new Error('conversion failed');
				}
				return toInternal(command, disposables);
			});
			await assert.rejects(provider.request());
			const [command] = convertedCommands(convert);
			assert.strictEqual(commands.converter.fromInternal(command), undefined);
		});

		test(`${kind} releases retired command stores on shutdown`, async () => {
			const provider = createProvider(kind);
			const convert = sinon.spy(commands.converter, 'toInternal');
			assert.ok(await provider.request());
			const [command] = convertedCommands(convert);
			provider.registration.dispose();
			features.dispose();
			assert.strictEqual(commands.converter.fromInternal(command), undefined);
		});

		test(`${kind} finishes an in-flight resolve after unregistration`, async () => {
			const pending = new DeferredPromise<void>();
			const provider = createProvider(kind, undefined, pending);
			const result = await provider.request();
			assert.ok(result);
			const resolve = resolveResult(kind, result);
			const convert = sinon.spy(commands.converter, 'toInternal');
			provider.registration.dispose();
			await pending.complete();
			assert.ok(await resolve);
			const [command] = convertedCommands(convert);
			assert.ok(commands.converter.fromInternal(command));
			release(kind, result);
			assert.strictEqual(commands.converter.fromInternal(command), undefined);
		});

		test(`${kind} converts no commands for an in-flight resolve after result release`, async () => {
			const pending = new DeferredPromise<void>();
			const provider = createProvider(kind, undefined, pending);
			const result = await provider.request();
			assert.ok(result);
			const resolve = resolveResult(kind, result);
			const convert = sinon.spy(commands.converter, 'toInternal');
			provider.registration.dispose();
			release(kind, result);
			await pending.complete();
			const resolved = await resolve;
			// A Quick Fix can still be applied after its list is released, so its resolved edit is kept.
			assert.deepStrictEqual({
				conversions: convert.callCount,
				resolved: kind === 'codeAction' && resolved ? { edit: Boolean((resolved as { edit?: unknown }).edit) } : resolved
			}, {
				conversions: 0,
				resolved: kind === 'codeAction' ? { edit: true } : undefined
			});
		});
	}
});
