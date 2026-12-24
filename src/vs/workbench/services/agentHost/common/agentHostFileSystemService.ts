/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { newWriteableStream, ReadableStreamEvents } from '../../../../base/common/stream.js';
import { URI } from '../../../../base/common/uri.js';
import { AgentHostFileSystemProvider, type IRemoteFilesystemConnection } from '../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { SYNCED_CUSTOMIZATION_DISPLAY_NAME, SYNCED_CUSTOMIZATION_SCHEME } from '../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { AGENT_HOST_LABEL_FORMATTER, AGENT_HOST_SCHEME } from '../../../../platform/agentHost/common/agentHostUri.js';
import { FileSystemProviderCapabilities, IFileReadStreamOptions, IFileService } from '../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { readFileIntoStream } from '../../../../platform/files/common/io.js';
import { IBrowserResourceService } from '../../../../platform/files/common/browserResourceService.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ISearchService, SearchProviderType } from '../../search/common/search.js';
import { FileSystemFileSearchProvider } from '../../search/common/fileSystemFileSearchProvider.js';

export { SYNCED_CUSTOMIZATION_DISPLAY_NAME, SYNCED_CUSTOMIZATION_SCHEME };

export const IAgentHostFileSystemService = createDecorator<IAgentHostFileSystemService>('agentHostFileSystemService');

export interface IAgentHostFileSystemService {
	readonly _serviceBrand: undefined;

	/**
	 * Register a mapping from a URI authority to a connection so that
	 * `vscode-agent-host://[authority]/…` URIs resolve through this connection.
	 */
	registerAuthority(authority: string, connection: IRemoteFilesystemConnection): IDisposable;

	/**
	 * Ensures the in-memory filesystem provider for synced customizations
	 * (`vscode-synced-customization:` scheme) is registered. Called lazily
	 * by {@link SyncedCustomizationBundler} — safe to call multiple times.
	 */
	ensureSyncedCustomizationProvider(): void;
}

/** Compare large skill assets a word at a time without allocating a copy. */
function equalContents(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) {
		return false;
	}
	let offset = 0;
	if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
		const words = Math.floor(a.byteLength / 4);
		const left = new Uint32Array(a.buffer, a.byteOffset, words);
		const right = new Uint32Array(b.buffer, b.byteOffset, words);
		for (let i = 0; i < words; i++) {
			if (left[i] !== right[i]) {
				return false;
			}
		}
		offset = left.byteLength;
	}
	for (; offset < a.byteLength; offset++) {
		if (a[offset] !== b[offset]) {
			return false;
		}
	}
	return true;
}

/** Shares identical file contents without extending the lifetime of any published bundle. */
export class SyncedCustomizationFileSystemProvider extends InMemoryFileSystemProvider {
	private readonly contents = new Map<string, WeakRef<Uint8Array>>();
	private readonly finalizer = new FinalizationRegistry<string>(digest => {
		if (!this.contents.get(digest)?.deref()) {
			this.contents.delete(digest);
		}
	});

	/** The caller hands off an immutable snapshot. Only the files themselves should keep it alive. */
	shareContent(digest: string, content: VSBuffer): VSBuffer {
		const existing = this.contents.get(digest)?.deref();
		if (existing && equalContents(existing, content.buffer)) {
			return VSBuffer.wrap(existing);
		}
		this.contents.set(digest, new WeakRef(content.buffer));
		this.finalizer.register(content.buffer, digest);
		return content;
	}

	// Whole-file writes replace the buffer, whereas descriptor writes can mutate shared bytes in place.
	override get capabilities(): FileSystemProviderCapabilities {
		return (super.capabilities & ~FileSystemProviderCapabilities.FileOpenReadWriteClose) | FileSystemProviderCapabilities.FileReadStream;
	}

	override async readFile(resource: URI): Promise<Uint8Array> {
		return new Uint8Array(await super.readFile(resource));
	}

	override readFileStream(resource: URI, opts: IFileReadStreamOptions = {}, token = CancellationToken.None): ReadableStreamEvents<Uint8Array> {
		const stream = newWriteableStream<Uint8Array>(chunks => VSBuffer.concat(chunks.map(chunk => VSBuffer.wrap(chunk))).buffer);
		readFileIntoStream(this, resource, stream, data => data.buffer, { ...opts, bufferSize: 256 * 1024 }, token);
		return stream;
	}
}

class AgentHostFileSystemService extends Disposable implements IAgentHostFileSystemService {
	declare readonly _serviceBrand: undefined;

	private readonly _fsProvider: AgentHostFileSystemProvider;
	private _syncedCustomizationProvider: SyncedCustomizationFileSystemProvider | undefined;

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ILabelService labelService: ILabelService,
		@ISearchService searchService: ISearchService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IBrowserResourceService browserResourceService: IBrowserResourceService,
	) {
		super();

		this._fsProvider = this._register(new AgentHostFileSystemProvider());
		this._register(_fileService.registerProvider(AGENT_HOST_SCHEME, this._fsProvider));
		this._register(browserResourceService.registerScheme(AGENT_HOST_SCHEME));
		const searchProvider = this._register(instantiationService.createInstance(FileSystemFileSearchProvider));
		this._register(searchService.registerSearchResultProvider(AGENT_HOST_SCHEME, SearchProviderType.file, searchProvider));

		this._register(labelService.registerFormatter(AGENT_HOST_LABEL_FORMATTER));
	}

	registerAuthority(authority: string, connection: IRemoteFilesystemConnection): IDisposable {
		return this._fsProvider.registerAuthority(authority, connection);
	}

	ensureSyncedCustomizationProvider(): void {
		if (!this._syncedCustomizationProvider) {
			this._syncedCustomizationProvider = this._register(new SyncedCustomizationFileSystemProvider());
			this._register(this._fileService.registerProvider(SYNCED_CUSTOMIZATION_SCHEME, this._syncedCustomizationProvider));
		}
	}
}

registerSingleton(IAgentHostFileSystemService, AgentHostFileSystemService, InstantiationType.Delayed);
