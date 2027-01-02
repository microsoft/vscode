/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { revive } from '../../../../base/common/marshalling.js';
import { UriComponents } from '../../../../base/common/uri.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { ISpaceOperationResult, ISpacesService, ISpacesSnapshot, SPACES_CHANNEL_NAME } from '../../../../platform/spaces/common/spaces.js';

/**
 * Renderer proxy of the main process `ISpacesMainService`. Every call passes
 * this window's id as the calling window.
 */
export class SpacesService implements ISpacesService {

	declare readonly _serviceBrand: undefined;

	private readonly proxy: ISpacesService;

	/**
	 * `ProxyChannel` revives the results of calls but not event payloads, so
	 * the Space workspace URIs are revived here.
	 */
	readonly onDidChangeSpaces: Event<ISpacesSnapshot>;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@INativeHostService nativeHostService: INativeHostService
	) {
		this.proxy = ProxyChannel.toService<ISpacesService>(mainProcessService.getChannel(SPACES_CHANNEL_NAME), {
			context: nativeHostService.windowId
		});

		this.onDidChangeSpaces = Event.map(this.proxy.onDidChangeSpaces, snapshot => revive<ISpacesSnapshot>(snapshot));
	}

	getSpaces(): Promise<ISpacesSnapshot> { return this.proxy.getSpaces(); }
	createEmptySpace(): Promise<ISpaceOperationResult> { return this.proxy.createEmptySpace(); }
	openFolderAsSpace(folderUri: UriComponents): Promise<ISpaceOperationResult> { return this.proxy.openFolderAsSpace(folderUri); }
	openWorkspaceAsSpace(workspaceUri: UriComponents): Promise<ISpaceOperationResult> { return this.proxy.openWorkspaceAsSpace(workspaceUri); }
	addCurrentWindowAsSpace(): Promise<ISpaceOperationResult> { return this.proxy.addCurrentWindowAsSpace(); }
	switchToSpace(spaceId: string): Promise<ISpaceOperationResult> { return this.proxy.switchToSpace(spaceId); }
	closeSpace(spaceId: string): Promise<ISpaceOperationResult> { return this.proxy.closeSpace(spaceId); }
	renameSpace(spaceId: string, name: string): Promise<ISpaceOperationResult> { return this.proxy.renameSpace(spaceId, name); }
	revealCurrentSpace(): Promise<void> { return this.proxy.revealCurrentSpace(); }
	revealCurrentSpaceIfNoneActive(): Promise<void> { return this.proxy.revealCurrentSpaceIfNoneActive(); }
	requestAttention(): Promise<void> { return this.proxy.requestAttention(); }
}

registerSingleton(ISpacesService, SpacesService, InstantiationType.Delayed);
