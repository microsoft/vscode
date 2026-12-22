/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { Button, ButtonWithIcon } from '../../../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { IMarkdownString, MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../../../base/common/resources.js';
import { hasKey } from '../../../../../../../base/common/types.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { localize } from '../../../../../../../nls.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { IChatModifiedFilesConfirmationData, IChatToolInvocation, ToolConfirmKind } from '../../../../common/chatService/chatService.js';
import { ILanguageModelToolsService } from '../../../../common/tools/languageModelToolsService.js';
import { ModifiedFileEntryState } from '../../../../common/editing/chatEditingService.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { IChatCodeBlockInfo, IChatWidgetService } from '../../../chat.js';
import { IChatToolRiskAssessmentService } from '../../../tools/chatToolRiskAssessmentService.js';
import { ChatContentMarkdownRenderer } from '../../chatContentMarkdownRenderer.js';
import { IChatContentPartRenderContext } from '../chatContentParts.js';
import { ChatCustomConfirmationWidget, IChatConfirmationButton } from '../chatConfirmationWidget.js';
import { renderFileWidgets } from '../chatInlineAnchorWidget.js';
import { IChatMarkdownAnchorService } from '../chatMarkdownAnchorService.js';
import { CollapsibleListPool, IChatCollapsibleListItem } from '../chatReferencesContentPart.js';
import { IUntypedEditorInput } from '../../../../../../common/editor.js';
import { IEditorService, MODAL_GROUP, SIDE_GROUP } from '../../../../../../services/editor/common/editorService.js';
import { AbstractToolConfirmationSubPart, buildCustomOptionButtons } from './abstractToolConfirmationSubPart.js';
import { createApprovalReasonBadge } from './toolRiskBadgeHelper.js';
import { renderToolConfirmationFeedback } from './toolConfirmationFeedback.js';

type ModifiedFileConfirmationEntry = IChatModifiedFilesConfirmationData['modifiedFiles'][number];

function isCreatedFile(file: ModifiedFileConfirmationEntry): boolean {
	return file.editKind === 'create' || (file.editKind === undefined && !file.originalUri && !file.originalContentUri && !!file.modifiedContentUri);
}

/** Returns the pending file entry referenced by a confirmation-message link. */
export function findModifiedFileConfirmationEntry(modifiedFiles: readonly ModifiedFileConfirmationEntry[], resource: URI): ModifiedFileConfirmationEntry | undefined {
	return modifiedFiles.find(file => isEqual(URI.revive(file.uri), resource));
}

/** Returns the summary shown above file changes that wait for approval, so it describes them as not yet made. */
export function getModifiedFilesSummaryLabel(modifiedFiles: readonly ModifiedFileConfirmationEntry[]): string {
	const allFilesCreated = modifiedFiles.length > 0 && modifiedFiles.every(isCreatedFile);
	if (allFilesCreated) {
		return modifiedFiles.length === 1
			? localize('oneFileToCreate', '1 file to create')
			: localize('manyFilesToCreate', '{0} files to create', modifiedFiles.length);
	}

	return modifiedFiles.length === 1
		? localize('oneFileToChange', '1 file to change')
		: localize('manyFilesToChange', '{0} files to change', modifiedFiles.length);
}

/** Creates the editor input used to preview a pending file change. */
export function createModifiedFilePreviewEditorInput(resource: URI, originalUri: URI | undefined, modifiedContentUri: URI | undefined, title: string | undefined, options: IEditorOptions | undefined): IUntypedEditorInput {
	const modifiedUri = modifiedContentUri ?? resource;
	if (originalUri) {
		return {
			original: { resource: originalUri },
			modified: { resource: modifiedUri },
			options,
		};
	}

	if (modifiedContentUri) {
		return {
			label: title ?? basename(resource),
			original: { resource: undefined, contents: '' },
			modified: { resource: modifiedContentUri },
			options,
		};
	}

	return { resource, options };
}

export class ChatModifiedFilesConfirmationSubPart extends AbstractToolConfirmationSubPart {
	public override readonly domNode: HTMLElement;
	public override readonly codeblocks: IChatCodeBlockInfo[] = [];

	constructor(
		toolInvocation: IChatToolInvocation,
		context: IChatContentPartRenderContext,
		private readonly listPool: CollapsibleListPool,
		@IInstantiationService instantiationService: IInstantiationService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatWidgetService chatWidgetService: IChatWidgetService,
		@ILanguageModelToolsService languageModelToolsService: ILanguageModelToolsService,
		@IChatMarkdownAnchorService private readonly chatMarkdownAnchorService: IChatMarkdownAnchorService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatToolRiskAssessmentService riskAssessmentService: IChatToolRiskAssessmentService,
	) {
		super(toolInvocation, context, instantiationService, keybindingService, contextKeyService, chatWidgetService, languageModelToolsService, riskAssessmentService);

		const state = toolInvocation.state.get();
		if (state.type !== IChatToolInvocation.StateKind.WaitingForConfirmation || !state.confirmationMessages?.title) {
			throw new Error('Modified files confirmation messages are missing');
		}

		const data = toolInvocation.toolSpecificData;
		if (!data || data.kind !== 'modifiedFilesConfirmation') {
			throw new Error('Modified files confirmation data is missing');
		}

		const tool = languageModelToolsService.getTool(toolInvocation.toolId);
		const confirmWidget = this._register(this.instantiationService.createInstance(
			ChatCustomConfirmationWidget<() => void>,
			this.context,
			{
				title: this.getTitle(),
				icon: tool?.icon && hasKey(tool.icon, { id: true }) ? tool.icon : Codicon.tools,
				subtitle: typeof toolInvocation.originMessage === 'string' ? toolInvocation.originMessage : toolInvocation.originMessage?.value,
				buttons: state.confirmationMessages.customOptions?.length
					? buildCustomOptionButtons(state.confirmationMessages.customOptions, option => () => {
						this.confirmWith(toolInvocation, { type: ToolConfirmKind.UserAction, selectedButton: option.id, selectedButtonKind: option.kind });
					})
					: this.createButtons(data.options),
				message: this.createWidgetContentElement(state.confirmationMessages.message, state.confirmationMessages.disclaimer, data),
				footerBanner: createApprovalReasonBadge(this._store, this.instantiationService, state.confirmationMessages.approvalReason)?.domNode
					?? this.createRiskBadgeDomNode(state.parameters),
				additionalContent: state.confirmationMessages.feedback ? renderToolConfirmationFeedback(this._store, toolInvocation, state.confirmationMessages.feedback) : undefined,
			}
		));

		const hasToolConfirmation = ChatContextKeys.Editing.hasToolConfirmation.bindTo(this.contextKeyService);
		hasToolConfirmation.set(true);
		this.primaryAction = () => confirmWidget.runPrimaryAction();

		this._register(confirmWidget.onDidClick(({ button, isTouchClick }) => {
			button.data();
			if (!isTouchClick) {
				this.focusChatInput();
			}
		}));

		this._register(toDisposable(() => hasToolConfirmation.reset()));
		this.domNode = confirmWidget.domNode;
	}

	private createButtons(options: readonly string[]): IChatConfirmationButton<() => void>[] {
		const [primaryOption, ...secondaryOptions] = options;
		return [
			{
				label: primaryOption,
				data: () => this.confirmWith(this.toolInvocation, { type: ToolConfirmKind.UserAction, selectedButton: primaryOption }),
				moreActions: secondaryOptions.map(option => ({
					label: option,
					data: () => this.confirmWith(this.toolInvocation, { type: ToolConfirmKind.UserAction, selectedButton: option }),
				}))
			}
		];
	}

	private createWidgetContentElement(message: string | IMarkdownString | undefined, disclaimer: string | IMarkdownString | undefined, data: IChatModifiedFilesConfirmationData): HTMLElement {
		const container = dom.$('.chat-modified-files-confirmation');
		const renderer = this.instantiationService.createInstance(ChatContentMarkdownRenderer);

		if (message) {
			const renderedMessage = this._register(renderer.render(typeof message === 'string' ? new MarkdownString(message) : message));
			renderFileWidgets(renderedMessage.element, this.instantiationService, this.chatMarkdownAnchorService, this._store, {
				...this.openedEditors.fileWidgetOptions,
				openResource: (resource, editorOptions, openToSide, openInModal) => this.openModifiedFilePreview(data, resource, editorOptions, openToSide, openInModal),
			});
			container.append(renderedMessage.element);
		}

		if (disclaimer) {
			const renderedDisclaimer = this._register(renderer.render(typeof disclaimer === 'string' ? new MarkdownString(disclaimer) : disclaimer));
			container.append(dom.$('.disclaimer', undefined, renderedDisclaimer.element));
		}

		container.append(this.createModifiedFilesElement(data));
		return container;
	}

	private createModifiedFilesElement(data: IChatModifiedFilesConfirmationData): HTMLElement {
		const container = dom.$('.chat-modified-files-confirmation-list.chat-editing-session-container.show-file-icons');
		const overview = dom.append(container, dom.$('.chat-editing-session-overview'));
		const title = dom.append(overview, dom.$('.working-set-title'));
		const titleButton = this._register(new ButtonWithIcon(title, {
			buttonBackground: undefined,
			buttonBorder: undefined,
			buttonForeground: undefined,
			buttonHoverBackground: undefined,
			buttonSecondaryBackground: undefined,
			buttonSecondaryForeground: undefined,
			buttonSecondaryHoverBackground: undefined,
			buttonSeparator: undefined,
			supportIcons: true,
		}));
		const actions = dom.append(overview, dom.$('.chat-editing-session-actions'));
		const countsContainer = dom.$('.working-set-line-counts');
		const addedSpan = dom.append(countsContainer, dom.$('.working-set-lines-added'));
		const removedSpan = dom.append(countsContainer, dom.$('.working-set-lines-removed'));
		titleButton.element.appendChild(countsContainer);

		const filesLabel = getModifiedFilesSummaryLabel(data.modifiedFiles);
		titleButton.label = filesLabel;

		let added = 0;
		let removed = 0;
		let hasDiffStats = false;
		for (const file of data.modifiedFiles) {
			if (typeof file.insertions === 'number' || typeof file.deletions === 'number') {
				hasDiffStats = true;
				added += file.insertions ?? 0;
				removed += file.deletions ?? 0;
			}
		}

		if (hasDiffStats) {
			addedSpan.textContent = `+${added}`;
			removedSpan.textContent = `-${removed}`;
			titleButton.element.setAttribute('aria-label', localize('modifiedFilesSummaryWithCounts', '{0}, {1} lines added, {2} lines removed', filesLabel, added, removed));
			countsContainer.setAttribute('aria-label', localize('modifiedFilesCounts', '{0} lines added, {1} lines removed', added, removed));
		} else {
			countsContainer.remove();
			titleButton.element.setAttribute('aria-label', filesLabel);
		}

		const viewAllChangesButton = this._register(new Button(actions, {
			...defaultButtonStyles,
			secondary: true,
			small: true,
			supportIcons: true,
			ariaLabel: localize('viewAllChanges', 'View All Changes'),
			title: localize('viewAllChanges', 'View All Changes'),
		}));
		viewAllChangesButton.element.classList.add('default-colors');
		viewAllChangesButton.icon = Codicon.diffMultiple;
		viewAllChangesButton.label = ' ';
		this._register(viewAllChangesButton.onDidClick(async () => {
			await this.openAllChanges(data);
		}));

		const listReference = this._register(this.listPool.get());
		const list = listReference.object;
		const listItems = data.modifiedFiles.map<IChatCollapsibleListItem>(file => {
			const resource = URI.revive(file.uri);
			const originalUri = file.originalUri ? URI.revive(file.originalUri) : undefined;
			const modifiedContentUri = file.modifiedContentUri ? URI.revive(file.modifiedContentUri) : undefined;
			const originalContentUri = file.originalContentUri ? URI.revive(file.originalContentUri) : undefined;
			return {
				kind: 'reference',
				reference: resource,
				title: file.title,
				description: file.description,
				state: ModifiedFileEntryState.Accepted,
				showModifiedState: true,
				options: {
					diffMeta: typeof file.insertions === 'number' || typeof file.deletions === 'number' ? {
						added: file.insertions ?? 0,
						removed: file.deletions ?? 0,
					} : undefined,
					originalUri: originalContentUri ?? originalUri,
					modifiedUri: modifiedContentUri,
					status: undefined,
				}
			};
		});

		this._register(list.onDidOpen(async e => {
			if (e.element?.kind !== 'reference' || !URI.isUri(e.element.reference)) {
				return;
			}

			const options = e.element.options;
			await this.editorService.openEditor(createModifiedFilePreviewEditorInput(
				e.element.reference,
				options?.originalUri,
				options?.modifiedUri,
				e.element.title,
				e.editorOptions,
			));
		}));

		const maxItemsShown = 6;
		const itemsShown = Math.min(listItems.length, maxItemsShown);
		const height = itemsShown * 22;
		const workingSetContainer = dom.append(container, dom.$('.chat-editing-session-list.collapsed'));
		list.layout(height);
		list.getHTMLElement().style.height = `${height}px`;
		list.splice(0, list.length, listItems);
		workingSetContainer.append(list.getHTMLElement());

		let isCollapsed = true;
		const setExpansionState = () => {
			titleButton.icon = isCollapsed ? Codicon.chevronRight : Codicon.chevronDown;
			workingSetContainer.classList.toggle('collapsed', isCollapsed);
		};
		setExpansionState();

		const toggleWorkingSet = () => {
			isCollapsed = !isCollapsed;
			setExpansionState();
		};

		this._register(titleButton.onDidClick(toggleWorkingSet));
		this._register(dom.addDisposableListener(overview, 'click', e => {
			if (e.defaultPrevented) {
				return;
			}

			const target = e.target as HTMLElement;
			if (target.closest('.monaco-button')) {
				return;
			}

			toggleWorkingSet();
		}));

		return container;
	}

	private async openModifiedFilePreview(data: IChatModifiedFilesConfirmationData, resource: URI, editorOptions: IEditorOptions, openToSide?: boolean, openInModal?: boolean): Promise<boolean> {
		const file = findModifiedFileConfirmationEntry(data.modifiedFiles, resource);
		if (!file) {
			return false;
		}

		const input = createModifiedFilePreviewEditorInput(
			resource,
			file.originalContentUri ? URI.revive(file.originalContentUri) : file.originalUri ? URI.revive(file.originalUri) : undefined,
			file.modifiedContentUri ? URI.revive(file.modifiedContentUri) : undefined,
			file.title,
			editorOptions,
		);
		if (openInModal) {
			await this.editorService.openEditor(input, MODAL_GROUP);
		} else if (openToSide) {
			await this.editorService.openEditor(input, SIDE_GROUP);
		} else {
			await this.editorService.openEditor(input);
		}
		return true;
	}

	private async openAllChanges(data: IChatModifiedFilesConfirmationData): Promise<void> {
		await this.commandService.executeCommand('_workbench.openMultiDiffEditor', {
			title: localize('modifiedFilesAllChangesTitle', 'All Changes'),
			resources: data.modifiedFiles.map(file => ({
				originalUri: file.originalContentUri ? URI.revive(file.originalContentUri) : file.originalUri ? URI.revive(file.originalUri) : undefined,
				modifiedUri: file.modifiedContentUri ? URI.revive(file.modifiedContentUri) : URI.revive(file.uri),
			}))
		});
	}

	protected createContentElement(): HTMLElement | string {
		throw new Error('Not used');
	}

	protected getTitle(): string {
		const state = this.toolInvocation.state.get();
		if (state.type !== IChatToolInvocation.StateKind.WaitingForConfirmation) {
			return '';
		}

		const title = state.confirmationMessages?.title;
		return typeof title === 'string' ? title : title?.value ?? '';
	}
}
