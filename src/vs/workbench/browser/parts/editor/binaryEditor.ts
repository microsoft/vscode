/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { extname } from '../../../../base/common/resources.js';
import { isOneOf } from '../../../../base/common/types.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { BinaryEditorModel } from '../../../common/editor/binaryEditorModel.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { EditorPlaceholder, IEditorPlaceholderContents } from './editorPlaceholder.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';

// Arbitrary file extensions can contain personal information.
const knownBinaryFileExtensions = [
	'.doc', '.docx', '.pdf', '.ppt', '.pptx', '.xls', '.xlsm', '.xlsx',
	'.7z', '.apk', '.gz', '.jar', '.rar', '.tar', '.tgz', '.vsix', '.whl', '.zip',
	'.a', '.bin', '.class', '.dll', '.elf', '.exe', '.lib', '.lnk', '.o', '.obj', '.pdb', '.pyc', '.so', '.wasm',
	'.dat', '.db', '.db-shm', '.db-wal', '.parquet', '.sqlite', '.sqlite3',
	'.h5', '.joblib', '.mat', '.nc', '.npy', '.npz', '.onnx', '.pkl', '.pt', '.pth', '.safetensors',
	'.blend', '.glb', '.heic', '.jpeg', '.jpg', '.m4a', '.mov', '.mp4', '.png', '.psd', '.stl', '.tif', '.tiff',
	'.otf', '.ttf', '.woff', '.woff2',
] as const;

const knownFileExtensions = [
	...knownBinaryFileExtensions,
	'.c', '.cpp', '.csv', '.html', '.ipynb', '.java', '.js', '.json', '.log', '.md', '.py', '.sql', '.ts', '.tsv', '.txt', '.xml', '.yaml', '.yml',
] as const;

type BinaryFileWarningShownEvent = {
	fileExtension: typeof knownFileExtensions[number] | 'other' | 'none';
};

type BinaryFileWarningShownClassification = {
	owner: 'benibenj';
	comment: 'Tracks how often the editor shows the binary or unsupported text encoding warning.';
	fileExtension: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Allowlisted lowercase file extension including the dot, other for unrecognized extensions, or none for files without an extension.' };
};

export interface IOpenCallbacks {
	openInternal: (input: EditorInput, options: IEditorOptions | undefined) => Promise<void>;
}

/*
 * This class is only intended to be subclassed and not instantiated.
 */
export abstract class BaseBinaryResourceEditor extends EditorPlaceholder {

	private readonly _onDidChangeMetadata = this._register(new Emitter<void>());
	readonly onDidChangeMetadata = this._onDidChangeMetadata.event;

	private readonly _onDidOpenInPlace = this._register(new Emitter<void>());
	readonly onDidOpenInPlace = this._onDidOpenInPlace.event;

	private metadata: string | undefined;
	private pendingWarningTelemetry = false;

	constructor(
		id: string,
		group: IEditorGroup,
		private readonly callbacks: IOpenCallbacks,
		telemetryService: ITelemetryService,
		themeService: IThemeService,
		@IStorageService storageService: IStorageService
	) {
		super(id, group, telemetryService, themeService, storageService);
	}

	override getTitle(): string {
		return this.input ? this.input.getName() : localize('binaryEditor', "Binary Viewer");
	}

	override async setInput(input: EditorInput, options: IEditorOptions, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		this.pendingWarningTelemetry = false;
		await super.setInput(input, options, context, token);

		if (!token.isCancellationRequested && this.input === input) {
			this.pendingWarningTelemetry = true;
			this.logWarningIfVisible();
		}
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.logWarningIfVisible();
	}

	private logWarningIfVisible(): void {
		if (!this.pendingWarningTelemetry || !this.isVisible() || !this.input) {
			return;
		}

		this.pendingWarningTelemetry = false;
		this.telemetryService.publicLog2<BinaryFileWarningShownEvent, BinaryFileWarningShownClassification>('binaryFileWarningShown', {
			fileExtension: this.getFileExtension(this.input)
		});
	}

	protected getBinaryFileExtension(input: EditorInput) {
		// Avoid automatic Marketplace searches for text formats with broad language tags.
		const extension = this.getFileExtension(input);
		return isOneOf(extension, knownBinaryFileExtensions) ? extension : undefined;
	}

	private getFileExtension(input: EditorInput): BinaryFileWarningShownEvent['fileExtension'] {
		const extension = input.resource && extname(input.resource).toLowerCase();
		return !extension || extension === '.' ? 'none' : isOneOf(extension, knownFileExtensions) ? extension : 'other';
	}

	protected async getContents(input: EditorInput, options: IEditorOptions): Promise<IEditorPlaceholderContents> {
		const model = await input.resolve();

		// Assert Model instance
		if (!(model instanceof BinaryEditorModel)) {
			throw new Error('Unable to open file as binary');
		}

		// Update metadata
		const size = model.getSize();
		this.handleMetadataChanged(typeof size === 'number' ? ByteSize.formatSize(size) : '');

		return {
			icon: '$(warning)',
			label: localize('binaryError', "The file is not displayed in the text editor because it is either binary or uses an unsupported text encoding."),
			actions: [
				{
					label: localize('openAnyway', "Open Anyway"),
					run: async () => {

						// Open in place
						await this.callbacks.openInternal(input, options);

						// Signal to listeners that the binary editor has been opened in-place
						this._onDidOpenInPlace.fire();
					}
				}
			]
		};
	}

	private handleMetadataChanged(meta: string | undefined): void {
		this.metadata = meta;

		this._onDidChangeMetadata.fire();
	}

	getMetadata(): string | undefined {
		return this.metadata;
	}
}
