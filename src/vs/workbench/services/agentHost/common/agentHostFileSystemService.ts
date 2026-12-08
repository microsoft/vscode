/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { AgentHostFileSystemProvider, type IRemoteFilesystemConnection } from '../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { SYNCED_CUSTOMIZATION_DISPLAY_NAME, SYNCED_CUSTOMIZATION_SCHEME } from '../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { AGENT_HOST_LABEL_FORMATTER, AGENT_HOST_SCHEME } from '../../../../platform/agentHost/common/agentHostUri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IBrowserResourceService } from '../../../../platform/files/common/browserResourceService.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { localize } from '../../../../nls.js';
import { ISearchComplete, ISearchResultProvider, ISearchService, SearchProviderType, TextSearchCompleteMessageType } from '../../search/common/search.js';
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
	 * Make operations on `vscode-agent-host://[authority]/…` wait for a
	 * connection that is still being established, instead of failing with
	 * `Unavailable`. Waiting ends when {@link registerAuthority} is called
	 * for `authority`, when the returned disposable is disposed, or after
	 * `timeoutMs`.
	 */
	reserveAuthority(authority: string, timeoutMs: number): IDisposable;

	/**
	 * Ensures the in-memory filesystem provider for synced customizations
	 * (`vscode-synced-customization:` scheme) is registered. Called lazily
	 * by {@link SyncedCustomizationBundler} — safe to call multiple times.
	 */
	ensureSyncedCustomizationProvider(): void;
}

/**
 * Ends text searches in Agent Host folders right away with a message. Without
 * a text search provider for the scheme, the search service waits for one
 * forever. Reading every file over the connection to search it is too slow.
 */
class AgentHostTextSearchProvider implements ISearchResultProvider {

	async getAIName(): Promise<string | undefined> {
		return undefined;
	}

	async textSearch(): Promise<ISearchComplete> {
		return {
			results: [],
			limitHit: false,
			messages: [{
				type: TextSearchCompleteMessageType.Warning,
				text: localize('agentHostTextSearchUnsupported', "Searching file contents is not supported yet in folders on an agent host, such as a GitHub Environment. In those folders, only open editors were searched."),
			}],
		};
	}

	async fileSearch(): Promise<ISearchComplete> {
		throw new Error('Agent Host text search provider does not provide file search');
	}

	async clearCache(): Promise<void> { }
}

export class AgentHostFileSystemService extends Disposable implements IAgentHostFileSystemService {
	declare readonly _serviceBrand: undefined;

	private readonly _fsProvider: AgentHostFileSystemProvider;
	private _syncedCustomizationProviderRegistered = false;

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
		this._register(searchService.registerSearchResultProvider(AGENT_HOST_SCHEME, SearchProviderType.text, new AgentHostTextSearchProvider()));

		this._register(labelService.registerFormatter(AGENT_HOST_LABEL_FORMATTER));
	}

	registerAuthority(authority: string, connection: IRemoteFilesystemConnection): IDisposable {
		return this._fsProvider.registerAuthority(authority, connection);
	}

	reserveAuthority(authority: string, timeoutMs: number): IDisposable {
		return this._fsProvider.reserveAuthority(authority, timeoutMs);
	}

	ensureSyncedCustomizationProvider(): void {
		if (!this._syncedCustomizationProviderRegistered) {
			this._syncedCustomizationProviderRegistered = true;
			const provider = this._register(new InMemoryFileSystemProvider());
			this._register(this._fileService.registerProvider(SYNCED_CUSTOMIZATION_SCHEME, provider));
		}
	}
}

registerSingleton(IAgentHostFileSystemService, AgentHostFileSystemService, InstantiationType.Delayed);
