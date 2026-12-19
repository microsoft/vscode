/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AsyncReader, AsyncReaderEndOfStream } from '../../../../../base/common/async.js';
import { CachedFunction } from '../../../../../base/common/cache.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ArcShadow, beginArcDiff, reportArcDiff } from '../../../../../platform/telemetry/common/arcDiffExperiment.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { getArcDiffAssignment } from '../../../../services/assignment/common/arcDiffAssignment.js';
import { IWorkbenchAssignmentService } from '../../../../services/assignment/common/assignmentService.js';
import { toArcTextEdit } from '../../common/arcTracker.js';
import { EDIT_TELEMETRY_SETTING_ID } from '../settingIds.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IObservableWithChange, ISettableObservable, observableValue, runOnChange } from '../../../../../base/common/observable.js';
import { AnnotatedStringEdit, IEditData } from '../../../../../editor/common/core/edits/stringEdit.js';
import { StringText } from '../../../../../editor/common/core/text/abstractText.js';
import { IEditorWorkerService, IStringEditFromDiff } from '../../../../../editor/common/services/editorWorker.js';
import { TextModelEditSource } from '../../../../../editor/common/textModelEditSource.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IObservableDocument } from './observableWorkspace.js';
import { iterateObservableChanges, mapObservableDelta } from './utils.js';

interface IArcComparison {
	readonly shadow?: ArcShadow;
	readonly replay: (shadow: ArcShadow) => void;
}

type DocumentChange<T extends IEditData<T>> = { edit: AnnotatedStringEdit<T>; coarseDiffCount?: number; comparison?: IArcComparison };

export interface IDocumentWithAnnotatedEdits<TEditData extends IEditData<TEditData> = EditKeySourceData> {
	readonly value: IObservableWithChange<StringText, DocumentChange<TEditData>>;
	/** Drains edits observed at the call boundary, invoking the callback before later edits are published. */
	waitForQueue(onDrained?: () => void | Promise<void>): Promise<void>;
}

/**
 * Creates a document that is a delayed copy of the original document,
 * but with edits annotated with the source of the edit.
*/
export class DocumentWithSourceAnnotatedEdits extends Disposable implements IDocumentWithAnnotatedEdits<EditSourceData> {
	get localFile(): boolean { return this._originalDoc.uri.scheme === Schemas.file; }
	public readonly value: IObservableWithChange<StringText, { edit: AnnotatedStringEdit<EditSourceData> }>;

	constructor(private readonly _originalDoc: IObservableDocument) {
		super();

		const v = this.value = observableValue(this, _originalDoc.value.get());

		this._register(runOnChange(this._originalDoc.value, (val, _prevVal, edits) => {
			const eComposed = AnnotatedStringEdit.compose(edits.map(e => {
				const editSourceData = new EditSourceData(e.reason);
				return e.mapData(() => editSourceData);
			}));

			v.set(val, undefined, { edit: eComposed });
		}));
	}

	public waitForQueue(onDrained?: () => void | Promise<void>): Promise<void> {
		return Promise.resolve(onDrained?.());
	}
}

/**
 * Only joins touching edits if the source and the metadata is the same (e.g. requestUuids must be equal).
*/
export class EditSourceData implements IEditData<EditSourceData> {
	public readonly source;
	public readonly key;

	constructor(
		public readonly editSource: TextModelEditSource
	) {
		this.key = this.editSource.toKey(1);
		this.source = EditSourceBase.create(this.editSource);
	}

	join(data: EditSourceData): EditSourceData | undefined {
		if (this.editSource !== data.editSource) {
			return undefined;
		}
		return this;
	}

	toEditSourceData(): EditKeySourceData {
		return new EditKeySourceData(this.key, this.source, this.editSource);
	}
}

export class EditKeySourceData implements IEditData<EditKeySourceData> {
	constructor(
		public readonly key: string,
		public readonly source: EditSource,
		public readonly representative: TextModelEditSource,
	) { }

	join(data: EditKeySourceData): EditKeySourceData | undefined {
		if (this.key !== data.key) {
			return undefined;
		}
		if (this.source !== data.source) {
			return undefined;
		}
		// The representatives could be different! (But equal modulo key)
		return this;
	}
}

export abstract class EditSourceBase {
	private static _cache = new CachedFunction({ getCacheKey: v => v.toString() }, (arg: EditSource) => arg);

	public static create(reason: TextModelEditSource): EditSource {
		const data = reason.metadata;
		switch (data.source) {
			case 'reloadFromDisk':
				return this._cache.get(new ExternalEditSource());
			case 'inlineCompletionPartialAccept':
			case 'inlineCompletionAccept': {
				const type = 'type' in data ? data.type : undefined;
				if ('$nes' in data && data.$nes) {
					return this._cache.get(new InlineSuggestEditSource('nes', data.$extensionId ?? '', data.$providerId ?? '', type));
				}
				return this._cache.get(new InlineSuggestEditSource('completion', data.$extensionId ?? '', data.$providerId ?? '', type));
			}
			case 'snippet':
				return this._cache.get(new IdeEditSource('suggest'));
			case 'unknown':
				if (!data.name) {
					return this._cache.get(new UnknownEditSource());
				}
				switch (data.name) {
					case 'formatEditsCommand':
						return this._cache.get(new IdeEditSource('format'));
				}
				return this._cache.get(new UnknownEditSource());

			case 'Chat.applyEdits':
				return '$origin' in data && data.$origin === 'agentHost'
					? this._cache.get(new AgentHostEditSource())
					: this._cache.get(new ChatEditSource('sidebar'));
			case 'inlineChat.applyEdits':
				return this._cache.get(new ChatEditSource('inline'));
			case 'cursor':
				return this._cache.get(new UserEditSource());
			default:
				return this._cache.get(new UnknownEditSource());
		}
	}

	public abstract getColor(): string;
}

export type EditSource = InlineSuggestEditSource | ChatEditSource | AgentHostEditSource | IdeEditSource | UserEditSource | UnknownEditSource | ExternalEditSource;

export class InlineSuggestEditSource extends EditSourceBase {
	public readonly category = 'ai';
	public readonly feature = 'inlineSuggest';
	constructor(
		public readonly kind: 'completion' | 'nes',
		public readonly extensionId: string,
		public readonly providerId: string,
		public readonly type: 'word' | 'line' | undefined,
	) { super(); }

	override toString() { return `${this.category}/${this.feature}/${this.kind}/${this.extensionId}/${this.providerId}/${this.type}`; }

	public getColor(): string { return '#00ff0033'; }
}

class ChatEditSource extends EditSourceBase {
	public readonly category = 'ai';
	public readonly feature = 'chat';
	constructor(
		public readonly kind: 'sidebar' | 'inline',
	) { super(); }

	override toString() { return `${this.category}/${this.feature}/${this.kind}`; }

	public getColor(): string { return '#00ff0066'; }
}

class AgentHostEditSource extends EditSourceBase {
	public readonly category = 'agentHost';
	public readonly feature = 'chat';

	override toString() { return `${this.category}/${this.feature}`; }

	public getColor(): string { return '#00ff0066'; }
}

class IdeEditSource extends EditSourceBase {
	public readonly category = 'ide';
	constructor(
		public readonly feature: 'suggest' | 'format' | string,
	) { super(); }

	override toString() { return `${this.category}/${this.feature}`; }

	public getColor(): string { return this.feature === 'format' ? '#0000ff33' : '#80808033'; }
}

class UserEditSource extends EditSourceBase {
	public readonly category = 'user';
	constructor() { super(); }

	override toString() { return this.category; }

	public getColor(): string { return '#d3d3d333'; }
}

/** Caused by external tools that trigger a reload from disk */
class ExternalEditSource extends EditSourceBase {
	public readonly category = 'external';
	constructor() { super(); }

	override toString() { return this.category; }

	public getColor(): string { return '#009ab254'; }
}

class UnknownEditSource extends EditSourceBase {
	public readonly category = 'unknown';
	constructor() { super(); }

	override toString() { return this.category; }

	public getColor(): string { return '#ff000033'; }
}

export class CombineStreamedChanges<TEditData extends (EditKeySourceData | EditSourceData) & IEditData<TEditData>> extends Disposable implements IDocumentWithAnnotatedEdits<TEditData> {
	private readonly _value: ISettableObservable<StringText, DocumentChange<TEditData>>;
	readonly value: IObservableWithChange<StringText, DocumentChange<TEditData>>;
	private readonly _runStore = this._register(new DisposableStore());
	private _runQueue: Promise<void> = Promise.resolve();

	private readonly _diffService: DiffService;

	constructor(
		private readonly _originalDoc: IDocumentWithAnnotatedEdits<TEditData>,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();

		this._diffService = this._instantiationService.createInstance(DiffService, _originalDoc instanceof DocumentWithSourceAnnotatedEdits && _originalDoc.localFile);
		this.value = this._value = observableValue(this, _originalDoc.value.get());
		this._restart();

	}

	private _restart(onDrained?: () => void | Promise<void>): Promise<void> {
		this._runStore.clear();
		const iterator = iterateObservableChanges(this._originalDoc.value, this._runStore)[Symbol.asyncIterator]();
		const drained = this._runQueue.then(() => onDrained?.());
		this._runQueue = drained.then(() => this._run(iterator));
		return drained;
	}

	private async _run(iterator: AsyncIterator<{ value: StringText; prevValue: StringText; change: { edit: AnnotatedStringEdit<TEditData> }[] }, any, any>) {
		const reader = new AsyncReader(iterator);
		while (true) {
			let peeked = await reader.peek();
			if (peeked === AsyncReaderEndOfStream) {
				return;
			} else if (isChatEdit(peeked)) {
				const first = peeked;

				let last = first;
				let chatEdit = AnnotatedStringEdit.empty as AnnotatedStringEdit<TEditData>;

				do {
					reader.readBufferedOrThrow();
					last = peeked;
					chatEdit = chatEdit.compose(AnnotatedStringEdit.compose(peeked.change.map(c => c.edit)));
					const peekedOrUndefined = await reader.peekTimeout(1000);
					if (!peekedOrUndefined) {
						break;
					}
					peeked = peekedOrUndefined;
				} while (peeked !== AsyncReaderEndOfStream && isChatEdit(peeked));

				if (!chatEdit.isEmpty()) {
					const data = chatEdit.replacements[0].data;
					const source = (data instanceof EditSourceData ? data.editSource : data.representative).metadata.source;
					const diffEdit = await this._diffService.computeDiff(first.prevValue.value, last.value.value, source === 'Chat.applyEdits' || source === 'inlineChat.applyEdits');
					const edit = diffEdit.edit.mapData(_e => data);
					this._value.set(last.value, undefined, { edit, comparison: diffEdit.comparison, coarseDiffCount: diffEdit.isCoarse ? 1 : 0 });
				}
			} else {
				reader.readBufferedOrThrow();
				let e = AnnotatedStringEdit.compose(peeked.change.map(c => c.edit));
				let coarseDiffCount = 0;
				let comparison: IArcComparison | undefined;
				if (!e.isEmpty() && e.replacements.every(r => r.data.source.category === 'external')) {
					// Diff each reload separately so correlation keeps its before/after snapshots.
					const data = e.replacements[0].data;
					const diffEdit = await this._diffService.computeDiff(peeked.prevValue.value, peeked.value.value);
					e = diffEdit.edit.mapData(() => data);
					comparison = diffEdit.comparison;
					coarseDiffCount = diffEdit.isCoarse ? 1 : 0;
				}
				this._value.set(peeked.value, undefined, { edit: e, coarseDiffCount, comparison });
			}
		}
	}

	waitForQueue(onDrained?: () => void | Promise<void>): Promise<void> {
		return this._originalDoc.waitForQueue(() => this._restart(onDrained));
	}
}

export class DiffService {
	constructor(
		private readonly _localFile: boolean,
		@IEditorWorkerService private readonly _editorWorkerService: IEditorWorkerService,
		@IWorkbenchAssignmentService private readonly _assignment: IWorkbenchAssignmentService,
		@ITelemetryService private readonly _telemetry: ITelemetryService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
	) {
	}

	public async computeDiff(original: string, modified: string, initial = false): Promise<IStringEditFromDiff & { comparison?: IArcComparison }> {
		const enabled = () => this._configuration.getValue<boolean>(EDIT_TELEMETRY_SETTING_ID) !== false;
		const run = this._localFile && enabled() && original !== modified ? beginArcDiff(this._telemetry, await getArcDiffAssignment(this._assignment), initial) : undefined;
		if (!run) {
			return this._editorWorkerService.computeStringEditFromDiffWithMetadata(original, modified, { maxComputationTimeMs: 500 }, 'advanced');
		}
		const diff = await this._editorWorkerService.computeStringEditFromDiffWithMetadata(original, modified, { maxComputationTimeMs: 500, computeRawChanges: 'wasm' }, 'advanced');
		reportArcDiff(this._telemetry, run, initial ? 'initial' : 'reconcile', diff.isCoarse ? 'timeout' : diff.usedWasm ? 'wasm' : 'fallback');
		const replay = (shadow: ArcShadow) => shadow.update(original, modified, async () => {
			const control = await this._editorWorkerService.computeStringEditFromDiffWithMetadata(original, modified, { maxComputationTimeMs: 50 }, 'advanced');
			return control.isCoarse ? undefined : toArcTextEdit(control.edit.removeCommonSuffixAndPrefix(original));
		});
		const shadow = run.sampled && diff.usedWasm && !diff.isCoarse ? new ArcShadow(this._telemetry, enabled) : undefined;
		return { ...diff, comparison: { replay, shadow } };
	}
}

function isChatEdit(next: { value: StringText; change: { edit: AnnotatedStringEdit<EditKeySourceData | EditSourceData> }[] }) {
	return next.change.every(c => c.edit.replacements.every(e => {
		if (e.data.source.category === 'ai' && e.data.source.feature === 'chat') {
			return true;
		}
		return false;
	}));
}

export class MinimizeEditsProcessor<TEditData extends IEditData<TEditData>> extends Disposable implements IDocumentWithAnnotatedEdits<TEditData> {
	readonly value: IObservableWithChange<StringText, DocumentChange<TEditData>>;

	constructor(
		private readonly _originalDoc: IDocumentWithAnnotatedEdits<TEditData>,
	) {
		super();

		const v = this.value = observableValue(this, _originalDoc.value.get());

		let prevValue: string = this._originalDoc.value.get().value;
		this._register(runOnChange(this._originalDoc.value, (val, _prevVal, edits) => {
			const eComposed = AnnotatedStringEdit.compose(edits.map(e => e.edit));

			const e = eComposed.removeCommonSuffixAndPrefix(prevValue);
			prevValue = val.value;

			v.set(val, undefined, { edit: e, comparison: edits[0].comparison, coarseDiffCount: edits.reduce((sum, change) => sum + (change.coarseDiffCount ?? 0), 0) });
		}));
	}

	waitForQueue(onDrained?: () => void | Promise<void>): Promise<void> {
		return this._originalDoc.waitForQueue(onDrained);
	}
}

/**
 * Removing the metadata allows touching edits from the same source to merged, even if they were caused by different actions (e.g. two user edits).
 */
export function createDocWithJustReason(docWithAnnotatedEdits: IDocumentWithAnnotatedEdits<EditSourceData>, store: DisposableStore): IDocumentWithAnnotatedEdits<EditKeySourceData> {
	const docWithJustReason: IDocumentWithAnnotatedEdits<EditKeySourceData> = {
		value: mapObservableDelta(docWithAnnotatedEdits.value, edit => ({ ...edit, edit: edit.edit.mapData(d => d.data.toEditSourceData()) }), store),
		waitForQueue: onDrained => docWithAnnotatedEdits.waitForQueue(onDrained),
	};
	return docWithJustReason;
}
