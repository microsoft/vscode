/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, raceCancellation } from '../../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../../base/common/errors.js';
import { escapeIcons } from '../../../../../../../base/common/iconLabels.js';
import { KeyCode } from '../../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { Position } from '../../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { CompletionItemKind, CompletionItemProvider, CompletionList } from '../../../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import { SuggestController } from '../../../../../../../editor/contrib/suggest/browser/suggestController.js';
import { ISuggestEvent, State } from '../../../../../../../editor/contrib/suggest/browser/suggestModel.js';
import { localize } from '../../../../../../../nls.js';
import type { IAgentHostMcpPrompt } from '../../../../../../../platform/agentHost/common/agentHostMcpPrompts.js';
import { CommandsRegistry } from '../../../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { McpPromptArgumentPick } from '../../../../../mcp/browser/mcpPromptArgumentPick.js';
import { mcpPromptReplaceSpecialChars } from '../../../../../mcp/common/mcpTypes.js';
import { IChatWidget, IChatWidgetService } from '../../../chat.js';
import { IChatViewModel } from '../../../../common/model/chatViewModel.js';
import { IAgentHostMcpPromptTarget, IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { computeCompletionRanges, isEmptyUpToCompletionWord } from './chatInputCompletionUtils.js';
import { collectMcpPromptDraft } from './mcpPromptDraft.js';

const acceptPromptCommand = '_chat.acceptAgentHostMcpPrompt';
const promptListLifetime = 5_000;
const promptListTimeout = 10_000;

interface IPromptCatalog {
	readonly viewModel: IChatViewModel;
	target?: IAgentHostMcpPromptTarget;
	prompts?: readonly IAgentHostMcpPrompt[];
	expiresAt: number;
}

interface IAcceptPromptContext {
	readonly widget: IChatWidget;
	readonly viewModel: IChatViewModel;
	readonly model: ITextModel;
	readonly target: IAgentHostMcpPromptTarget;
	readonly entry: IAgentHostMcpPrompt;
	readonly start: Position;
	readonly text: string;
}

export class AgentHostMcpPromptCompletions extends Disposable {
	private readonly _catalogs = new WeakMap<ITextModel, IPromptCatalog>();
	private readonly _discovery = this._register(new DisposableMap<ITextModel, DisposableStore>());
	private readonly _provider: CompletionItemProvider = {
		_debugDisplayName: 'agentHostMcpPromptSlashCommands',
		triggerCharacters: ['/'],
		provideCompletionItems: (model, position, _context, token) => this._provide(model, position, token),
	};

	constructor(
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IChatWidgetService private readonly _widgetService: IChatWidgetService,
		@IChatSessionsService private readonly _sessionsService: IChatSessionsService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IFileService private readonly _fileService: IFileService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(languageFeaturesService.completionProvider.register({ scheme: Schemas.vscodeChatInput, hasAccessToAllModels: true }, this._provider));
		this._register(CommandsRegistry.registerCommand(acceptPromptCommand, (_accessor, context: IAcceptPromptContext) => this._accept(context)));
	}

	private _range(model: ITextModel, position: Position) {
		const range = computeCompletionRanges(model, position, /\/[\p{L}0-9_.-]*/gu);
		return range?.varWord && isEmptyUpToCompletionWord(model, range) ? range : undefined;
	}

	private _provide(model: ITextModel, position: Position, token: CancellationToken): CompletionList | undefined {
		const widget = this._widgetService.getWidgetByInputUri(model.uri);
		const viewModel = widget?.viewModel;
		const range = this._range(model, position);
		if (!widget || !viewModel || !range || token.isCancellationRequested) {
			return undefined;
		}

		const catalog = this._catalogs.get(model);
		if (catalog?.viewModel === viewModel && catalog.expiresAt > Date.now() && (!catalog.target || catalog.target.isCurrent())) {
			const { target, prompts } = catalog;
			if (target && prompts?.length) {
				return {
					suggestions: prompts.map(entry => {
						const label = `/mcp.${mcpPromptReplaceSpecialChars(`${entry.serverLabel || entry.serverName}.${entry.prompt.name}`)}`;
						const text = `${label} `;
						return {
							label: { label, description: entry.prompt.description && escapeIcons(entry.prompt.description) },
							insertText: text,
							range,
							kind: CompletionItemKind.Text,
							command: {
								id: acceptPromptCommand,
								title: label,
								arguments: [{ widget, viewModel, model, target, entry, start: range.replace.getStartPosition(), text } satisfies IAcceptPromptContext],
							},
						};
					}),
				};
			}
		} else {
			this._discover(widget, viewModel, model);
		}
		return undefined;
	}

	private _discover(widget: IChatWidget, viewModel: IChatViewModel, model: ITextModel): void {
		const catalog: IPromptCatalog = { viewModel, expiresAt: Number.POSITIVE_INFINITY };
		this._catalogs.set(model, catalog);
		const store = new DisposableStore();
		this._discovery.set(model, store);
		const cts = new CancellationTokenSource();
		store.add(toDisposable(() => cts.dispose(true)));
		store.add(disposableTimeout(() => cts.cancel(), promptListTimeout));
		store.add(model.onWillDispose(() => cts.cancel()));
		store.add(widget.onDidChangeViewModel(() => cts.cancel()));

		const editor = widget.inputEditor;
		const suggest = SuggestController.get(editor)?.model;
		let lastSuggestions: ISuggestEvent | undefined;
		let finishedWithoutSuggestions = false;
		const finish = () => {
			if (this._discovery.get(model) === store) {
				this._discovery.deleteAndLeak(model)?.dispose();
			}
		};
		const refresh = () => {
			if (!catalog.prompts?.length || cts.token.isCancellationRequested || !suggest) {
				return;
			}
			const position = editor.getPosition();
			if (!catalog.target?.isCurrent() || widget.viewModel !== viewModel || editor.getModel() !== model
				|| !editor.hasTextFocus() || !position || !this._range(model, position)) {
				finish();
				return;
			}
			if (lastSuggestions && suggest.state !== State.Idle) {
				const providerItemsToReuse = new Map(lastSuggestions.completionModel.getItemsByProvider());
				providerItemsToReuse.delete(this._provider);
				const { auto } = lastSuggestions.triggerOptions;
				const { clipboardText } = lastSuggestions.completionModel;
				finish();
				suggest.trigger({
					auto,
					retrigger: true,
					clipboardText,
					completionOptions: { providerFilter: new Set([this._provider]), providerItemsToReuse },
				});
			} else if (finishedWithoutSuggestions && suggest.state === State.Idle) {
				finish();
				suggest.trigger({ auto: true, completionOptions: { providerFilter: new Set([this._provider]) } });
			}
		};
		if (suggest) {
			store.add(suggest.onDidSuggest(event => {
				lastSuggestions = event;
				queueMicrotask(refresh);
			}));
			store.add(suggest.onDidCancel(({ retrigger }) => {
				finishedWithoutSuggestions = !retrigger && !lastSuggestions;
				lastSuggestions = undefined;
				queueMicrotask(refresh);
			}));
			store.add(editor.onKeyDown(e => {
				if (e.keyCode === KeyCode.Escape) {
					finish();
				}
			}));
		}
		store.add(cts.token.onCancellationRequested(finish));
		// Monaco waits for every completion provider in a group; list prompts without delaying those results.
		void this._loadCatalog(catalog, cts.token).then(() => {
			if (catalog.prompts?.length && suggest) {
				refresh();
			} else {
				finish();
			}
		});
	}

	private async _loadCatalog(catalog: IPromptCatalog, token: CancellationToken): Promise<void> {
		try {
			const target = await this._sessionsService.resolveAgentHostMcpPromptTarget?.(catalog.viewModel.model.sessionResource, token);
			if (target?.connection.listMcpPrompts && target.isCurrent() && !token.isCancellationRequested) {
				catalog.target = target;
				catalog.prompts = await raceCancellation(target.connection.listMcpPrompts(target.chat, token), token);
			}
		} catch (error) {
			if (!token.isCancellationRequested && !isCancellationError(error)) {
				this._logService.warn('Failed to list Agent Host MCP prompts', error);
			}
		} finally {
			catalog.expiresAt = Date.now() + promptListLifetime;
		}
	}

	private async _accept(context: IAcceptPromptContext | undefined): Promise<void> {
		if (!context) {
			return;
		}
		const { widget, viewModel, model, target, entry, start, text } = context;
		const range = Range.fromPositions(start, start.delta(0, text.length));
		const isCurrent = () => !model.isDisposed() && widget.viewModel === viewModel
			&& this._widgetService.getWidgetByInputUri(model.uri) === widget && widget.inputEditor.getModel() === model
			&& model.getValueInRange(range) === text && target.isCurrent();
		if (!target.connection.getMcpPrompt || !isCurrent()) {
			return;
		}

		const store = new DisposableStore();
		const cts = new CancellationTokenSource();
		store.add(toDisposable(() => cts.dispose(true)));
		store.add(model.onWillDispose(() => cts.cancel()));
		store.add(model.onDidChangeContent(() => cts.cancel()));
		store.add(widget.onDidChangeViewModel(() => cts.cancel()));
		store.add(widget.onDidChangeActiveInputEditor(() => cts.cancel()));
		store.add(widget.onDidHide(() => cts.cancel()));
		store.add(widget.input.startGenerating());
		const canEdit = () => !cts.token.isCancellationRequested && isCurrent();
		const replace = (value: string) => widget.inputEditor.executeEdits(acceptPromptCommand, [{ range, text: value }]);
		try {
			const args = entry.prompt.arguments?.length
				? await store.add(this._instantiationService.createInstance(McpPromptArgumentPick, {
					arguments: entry.prompt.arguments.map(arg => ({
						...arg,
						title: escapeIcons(arg.title || arg.name),
						description: arg.description && escapeIcons(arg.description),
					})),
					complete: async () => [],
				})).createArgs(cts.token)
				: {};
			if (!canEdit()) {
				return;
			}
			if (!args) {
				replace('');
				return;
			}
			const suppliedArgs = Object.fromEntries(Object.entries(args).filter((entry): entry is [string, string] => entry[1] !== undefined));
			const result = await raceCancellation(target.connection.getMcpPrompt(target.chat, entry.serverName, entry.prompt.name, suppliedArgs, cts.token), cts.token);
			if (!result || !canEdit()) {
				return;
			}
			const draft = await collectMcpPromptDraft(result.messages, async rawUri => {
				if (!canEdit()) {
					return undefined;
				}
				const uri = URI.parse(rawUri);
				if (uri.scheme !== Schemas.file) {
					return undefined;
				}
				const resource = target.connection.resourceUris.fromAgentHost(uri);
				return await raceCancellation(this._fileService.exists(resource), cts.token) ? resource : undefined;
			});
			if (canEdit()) {
				const attachments = widget.attachmentModel;
				if (replace(draft.input) && draft.attachments.length) {
					attachments.addContext(...draft.attachments);
				}
			}
		} catch (error) {
			if (canEdit() && !isCancellationError(error)) {
				this._notificationService.error(localize('agentHost.mcp.prompt.error', "Error resolving prompt: {0}", String(error)));
				replace('');
			}
		} finally {
			store.dispose();
		}
	}
}
