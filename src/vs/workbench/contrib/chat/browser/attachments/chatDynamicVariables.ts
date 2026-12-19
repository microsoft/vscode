/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { coalesce } from '../../../../../base/common/arrays.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, dispose, isDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { IDecorationOptions } from '../../../../../editor/common/editorCommon.js';
import { Command, isLocation } from '../../../../../editor/common/languages.js';
import { IIdentifiedSingleEditOperation, ITextModel } from '../../../../../editor/common/model.js';
import { IModelContentChange } from '../../../../../editor/common/model/mirrorTextModel.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { getMovedFileId, moveFileDynamicVariable } from '../../common/attachments/chatAttachmentMove.js';
import { IChatRequestVariableEntry, isImageVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { IChatRequestVariableValue, IDynamicVariable, toAttachedContextDynamicVariable } from '../../common/attachments/chatVariables.js';
import { IChatWidget } from '../chat.js';
import { IChatWidgetContrib } from '../widget/chatWidget.js';

export const dynamicVariableDecorationType = 'chat-dynamic-variable';



export class ChatDynamicVariableModel extends Disposable implements IChatWidgetContrib {
	public static readonly ID = 'chatDynamicVariableModel';

	private _variables: IDynamicVariable[] = [];

	private readonly _onDidChangeReferences = this._register(new Emitter<void>());
	/**
	 * Fires whenever the set of dynamic-variable references changes (added,
	 * removed, moved, or restored). Consumers that render UI derived from the
	 * references should listen to this instead of relying on
	 * `onDidChangeParsedInput`, which does not fire when a reference is added
	 * without changing the parsed request (e.g. a `/command` reference that the
	 * parser resolves as a slash-prompt part).
	 */
	readonly onDidChangeReferences: Event<void> = this._onDidChangeReferences.event;

	get variables(): ReadonlyArray<IDynamicVariable> {
		return [...this._variables];
	}

	get id() {
		return ChatDynamicVariableModel.ID;
	}

	private decorationData: { id: string; text: string; rangeOffset: number }[] = [];
	private decorationModelVersionId: number | undefined;

	private readonly _editorListener = this._register(new MutableDisposable());

	constructor(
		private readonly widget: IChatWidget,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();

		this._subscribeToEditor();
		this._register(widget.onDidChangeActiveInputEditor(() => {
			this._subscribeToEditor();
			this.updateDecorations();
		}));
		this._register(widget.input.attachmentModel.onDidChange(() => {
			// Parsing can update attachments before the editor listener has tracked the edit.
			if (this.widget.inputEditor.getModel()?.getVersionId() === this.decorationModelVersionId) {
				this.updateDecorations();
			}
		}));
		// Each input of the widget has attachments of its own.
		const moveListener = this._register(new MutableDisposable());
		const subscribeToMoves = () => moveListener.value = widget.input.attachmentModel.onDidMoveResource(e => {
			let didChange = false;
			// Don't mutate entries in _variables, since they will be returned from the getter
			this._variables = this._variables.map(ref => {
				let moved: IDynamicVariable | undefined;
				if (ref.isAttachmentReference) {
					const id = e.renamed.get(ref.id);
					const attachment = id === undefined ? undefined : widget.input.attachmentModel.attachments.find(attachment => attachment.id === id && !attachment.range);
					moved = attachment && toAttachedContextDynamicVariable(attachment, ref.range);
				} else {
					moved = moveFileDynamicVariable(ref, e.getMovedResource, e.isReservedId);
					// A reference that was moved onto a resource that is attached stands for that attachment, as one that is added does.
					const attachment = moved && widget.input.attachmentModel.attachments.find(attachment => attachment.id === moved!.id && !attachment.range);
					if (attachment) {
						moved = toAttachedContextDynamicVariable(attachment, ref.range);
					}
				}
				didChange ||= !!moved;
				return moved ?? ref;
			});
			if (didChange) {
				if (this.widget.inputEditor.getModel()?.getVersionId() === this.decorationModelVersionId) {
					this.updateDecorations();
				}
				this.widget.refreshParsedInput();
				this._onDidChangeReferences.fire();
			}
		});
		subscribeToMoves();
		this._register(widget.onDidChangeActiveInputEditor(subscribeToMoves));
	}

	private _subscribeToEditor(): void {
		this._editorListener.value = this.widget.inputEditor.onDidChangeModelContent(e => {

			const removed: IDynamicVariable[] = [];
			const cleanupEdits: IIdentifiedSingleEditOperation[] = [];
			let didChange = false;

			// Don't mutate entries in _variables, since they will be returned from the getter
			this._variables = coalesce(this._variables.map((ref, idx): IDynamicVariable | null => {
				const model = this.widget.inputEditor.getModel();

				if (!model) {
					removed.push(ref);
					return null;
				}

				const data = this.decorationData[idx];
				if (!data) {
					removed.push(ref);
					return null;
				}
				const newRange = model.getDecorationRange(data.id);

				if (!newRange) {
					// gone
					removed.push(ref);
					return null;
				}

				const newText = model.getValueInRange(newRange);
				if (newText !== data.text) {
					const replacement = e.changes.find(change =>
						change.rangeOffset <= data.rangeOffset
						&& change.rangeOffset + change.rangeLength >= data.rangeOffset + data.text.length
					);

					const touchesReference = e.changes.some(change =>
						change.rangeOffset < data.rangeOffset + data.text.length
						&& change.rangeOffset + change.rangeLength > data.rangeOffset
					);

					const preservedRange = replacement
						? this.findReferenceRangeInReplacement(model, e.changes, replacement, data)
						: !touchesReference
							? this.findReferenceRangeForNonOverlappingEdit(model, e.changes, data)
							: undefined;
					if (preservedRange) {
						didChange = true;
						return { ...ref, range: preservedRange };
					}

					if (!replacement && touchesReference) {
						cleanupEdits.push({
							range: newRange,
							text: '',
						});
					}

					removed.push(ref);
					return null;
				}

				if (newRange.equalsRange(ref.range)) {
					// all good
					return ref;
				}

				didChange = true;

				return { ...ref, range: newRange };
			}));

			// cleanup disposable variables
			dispose(removed.filter(isDisposable));

			if (cleanupEdits.length > 0) {
				// Cleanup edits reenter this listener, so publish surviving reference decorations first.
				this.updateDecorations();
				this.widget.inputEditor.executeEdits(this.id, cleanupEdits);
			}

			if (didChange || removed.length > 0) {
				this.widget.refreshParsedInput();
				this._onDidChangeReferences.fire();
			}

			this.updateDecorations();
		});
	}

	private findReferenceRangeInReplacement(
		model: ITextModel,
		changes: readonly IModelContentChange[],
		replacement: IModelContentChange,
		data: { text: string; rangeOffset: number }
	): Range | undefined {
		if (!data.text) {
			return undefined;
		}

		const previousRelativeOffset = data.rangeOffset - replacement.rangeOffset;
		let matchOffset = replacement.text.indexOf(data.text);
		let closestMatchOffset = matchOffset;
		while (matchOffset !== -1) {
			if (Math.abs(matchOffset - previousRelativeOffset) < Math.abs(closestMatchOffset - previousRelativeOffset)) {
				closestMatchOffset = matchOffset;
			}
			matchOffset = replacement.text.indexOf(data.text, matchOffset + data.text.length);
		}

		if (closestMatchOffset === -1) {
			return undefined;
		}

		const precedingChangesDelta = changes.reduce((delta, change) =>
			change.rangeOffset < replacement.rangeOffset ? delta + change.text.length - change.rangeLength : delta, 0);
		const startOffset = replacement.rangeOffset + precedingChangesDelta + closestMatchOffset;
		const range = Range.fromPositions(
			model.getPositionAt(startOffset),
			model.getPositionAt(startOffset + data.text.length)
		);
		return model.getValueInRange(range) === data.text ? range : undefined;
	}

	private findReferenceRangeForNonOverlappingEdit(
		model: ITextModel,
		changes: readonly IModelContentChange[],
		data: { text: string; rangeOffset: number }
	): Range | undefined {
		if (!data.text) {
			return undefined;
		}

		const precedingChangesDelta = changes.reduce((delta, change) =>
			change.rangeOffset < data.rangeOffset ? delta + change.text.length - change.rangeLength : delta, 0);
		const startOffset = data.rangeOffset + precedingChangesDelta;
		const range = Range.fromPositions(
			model.getPositionAt(startOffset),
			model.getPositionAt(startOffset + data.text.length)
		);
		return model.getValueInRange(range) === data.text ? range : undefined;
	}

	getInputState(contrib: Record<string, unknown>): void {
		contrib[ChatDynamicVariableModel.ID] = [...this._variables];
	}

	setInputState(contrib: Readonly<Record<string, unknown>>): void {
		let s = contrib[ChatDynamicVariableModel.ID] as unknown[];
		if (!Array.isArray(s)) {
			s = [];
		}

		this.disposeVariables();
		this._variables = [];

		for (const variable of s) {
			if (!isDynamicVariable(variable)) {
				continue;
			}

			this.addReference(variable);
		}
	}

	addReference(ref: IDynamicVariable, replaceCoveredReferences = false): void {
		if (!isValidEditorRange(ref.range)) {
			return;
		}

		if (ref.isFile || ref.isDirectory) {
			// A file that was moved onto the resource is referred to by another id when that of the resource was taken.
			const movedId = getMovedFileId(ref.id);
			if (this._variables.some(existing => existing.id === movedId) || this.widget.input.attachmentModel.attachments.some(attachment => attachment.id === movedId)) {
				ref = { ...ref, id: movedId };
			}
		}

		const existingAttachment = this.widget.input.attachmentModel.attachments.find(attachment => attachment.id === ref.id && !attachment.range);
		if (existingAttachment) {
			ref = toAttachedContextDynamicVariable(existingAttachment, ref.range);
		}

		if (replaceCoveredReferences) {
			const removed: IDynamicVariable[] = [];
			this._variables = this._variables.filter(existing => {
				if (Range.containsRange(ref.range, existing.range)) {
					removed.push(existing);
					return false;
				}
				return true;
			});
			dispose(removed.filter(isDisposable));
		}

		this._variables.push(ref);
		this.updateDecorations();
		this.widget.refreshParsedInput();
		this._onDidChangeReferences.fire();
	}

	private updateDecorations(): void {
		const model = this.widget.inputEditor.getModel();
		this.decorationModelVersionId = model?.getVersionId();
		if (!model) {
			this.decorationData = [];
			return;
		}

		const validVariables = this._variables.filter(v => isValidEditorRange(v.range));
		const decorationIds = this.widget.inputEditor.setDecorationsByType('chat', dynamicVariableDecorationType, validVariables.map((r): IDecorationOptions => ({
			range: r.range,
			hoverMessage: this.getHoverForReference(r)
		})));

		this._variables = validVariables.slice(0, decorationIds.length);
		this.decorationData = [];
		for (let i = 0; i < decorationIds.length; i++) {
			const range = this._variables[i].range;
			this.decorationData.push({
				id: decorationIds[i],
				text: model.getValueInRange(range),
				rangeOffset: model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn })
			});
		}
	}

	private getHoverForReference(ref: IDynamicVariable): IMarkdownString | undefined {
		const attachment = this.widget.input.attachmentModel.attachments.find(attachment => attachment.id === ref.id && !attachment.range);
		if (attachment) {
			return isImageVariableEntry(attachment) ? undefined : this.createAttachmentLabelHover(attachment);
		}

		const value = ref.data;
		if (URI.isUri(value)) {
			return new MarkdownString(this.labelService.getUriLabel(value, { relative: true }));
		} else if (isLocation(value)) {
			const prefix = ref.fullName ? ` ${ref.fullName}` : '';
			const rangeString = `#${value.range.startLineNumber}-${value.range.endLineNumber}`;
			return new MarkdownString(prefix + this.labelService.getUriLabel(value.uri, { relative: true }) + rangeString);
		} else {
			return undefined;
		}
	}

	private createAttachmentLabelHover(attachment: IChatRequestVariableEntry): IMarkdownString {
		const resource = IChatRequestVariableEntry.toUri(attachment) ?? attachment.references?.find(reference => URI.isUri(reference.reference))?.reference;
		const label = URI.isUri(resource)
			? this.labelService.getUriLabel(resource, { relative: true })
			: attachment.modelDescription ?? attachment.fullName ?? attachment.name;
		return new MarkdownString().appendText(label);
	}

	/**
	 * Dispose all existing variables.
	 */
	private disposeVariables(): void {
		for (const variable of this._variables) {
			if (isDisposable(variable)) {
				variable.dispose();
			}
		}
	}

	public override dispose() {
		this.disposeVariables();
		super.dispose();
	}
}

/**
 * Loose check to filter objects that are obviously missing data
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isDynamicVariable(obj: any): obj is IDynamicVariable {
	return obj &&
		typeof obj.id === 'string' &&
		Range.isIRange(obj.range) &&
		isValidEditorRange(obj.range) &&
		'data' in obj;
}

function isValidEditorRange(range: IRange): boolean {
	if (range.startLineNumber < 1 || range.endLineNumber < 1 || range.startColumn < 1 || range.endColumn < 1) {
		return false;
	}

	if (range.startLineNumber > range.endLineNumber) {
		return false;
	}

	if (range.startLineNumber === range.endLineNumber && range.startColumn >= range.endColumn) {
		return false;
	}

	return true;
}



export interface IAddDynamicVariableContext {
	id: string;
	widget: IChatWidget;
	range: IRange;
	variableData: IChatRequestVariableValue;
	command?: Command;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isAddDynamicVariableContext(context: any): context is IAddDynamicVariableContext {
	return 'widget' in context &&
		'range' in context &&
		'variableData' in context;
}

export class AddDynamicVariableAction extends Action2 {
	static readonly ID = 'workbench.action.chat.addDynamicVariable';

	constructor() {
		super({
			id: AddDynamicVariableAction.ID,
			title: '' // not displayed
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const context = args[0];
		if (!isAddDynamicVariableContext(context)) {
			return;
		}

		let range = context.range;
		const variableData = context.variableData;

		const doCleanup = () => {
			// Failed, remove the dangling variable prefix
			context.widget.inputEditor.executeEdits('chatInsertDynamicVariableWithArguments', [{ range: context.range, text: `` }]);
		};

		// If this completion item has no command, return it directly
		if (context.command) {
			// Invoke the command on this completion item along with its args and return the result
			const commandService = accessor.get(ICommandService);
			const selection: string | undefined = await commandService.executeCommand(context.command.id, ...(context.command.arguments ?? []));
			if (!selection) {
				doCleanup();
				return;
			}

			// Compute new range and variableData
			const insertText = ':' + selection;
			const insertRange = new Range(range.startLineNumber, range.endColumn, range.endLineNumber, range.endColumn + insertText.length);
			range = new Range(range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn + insertText.length);
			const editor = context.widget.inputEditor;
			const success = editor.executeEdits('chatInsertDynamicVariableWithArguments', [{ range: insertRange, text: insertText + ' ' }]);
			if (!success) {
				doCleanup();
				return;
			}
		}

		context.widget.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID)?.addReference({
			id: context.id,
			range: range,
			isFile: true,
			data: variableData
		});
	}
}
registerAction2(AddDynamicVariableAction);
