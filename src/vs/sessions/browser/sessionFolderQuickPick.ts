/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../base/common/cancellation.js';
import { Codicon } from '../../base/common/codicons.js';
import { Event } from '../../base/common/event.js';
import { DisposableStore } from '../../base/common/lifecycle.js';
import { ResourceSet } from '../../base/common/map.js';
import { autorun, observableFromEvent, observableSignalFromEvent } from '../../base/common/observable.js';
import { URI } from '../../base/common/uri.js';
import { localize } from '../../nls.js';
import { IFileDialogService } from '../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../platform/label/common/label.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../platform/quickinput/common/quickInput.js';
import { IUriIdentityService } from '../../platform/uriIdentity/common/uriIdentity.js';
import { getWorkspacePickerRecents, IResolvedFolderWorkspace, isWorkspacePickerProviderVisible, SessionWorkspaceFallback } from '../../workbench/contrib/sessions/browser/chat/sessionWorkspaceFallback.js';
import { ISessionsProvidersService } from '../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService } from '../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../workbench/contrib/sessions/common/sessionWorkspaces.js';

interface IFolderQuickPickItem extends IQuickPickItem {
	readonly folderUri?: URI;
	readonly browse?: boolean;
}

function buildFolderQuickPickItems(recents: readonly IResolvedFolderWorkspace[], labels: ILabelService, workspaces: readonly IRecentSessionWorkspace[], toKey: (uri: URI) => string): (IFolderQuickPickItem | IQuickPickSeparator)[] {
	const items: (IFolderQuickPickItem | IQuickPickSeparator)[] = [];
	const seen = new ResourceSet(toKey);
	for (const { workspace } of recents) {
		const folderUri = workspace.folders[0]?.root;
		if (!folderUri || seen.has(folderUri)) {
			continue;
		}
		if (!items.length) {
			items.push({ type: 'separator', label: localize('sessions.pickFolder.recent', "Recent") });
		}
		seen.add(folderUri);
		items.push({ folderUri, label: `$(${workspace.icon.id}) ${workspace.label}`, description: labels.getUriLabel(folderUri) });
	}
	for (const workspace of workspaces) {
		if (workspace.missing) {
			continue;
		}
		let first = true;
		for (const folderUri of workspace.folders) {
			if (seen.has(folderUri)) {
				continue;
			}
			seen.add(folderUri);
			if (first) {
				items.push({ type: 'separator', label: workspace.name });
				first = false;
			}
			items.push({ folderUri, label: labels.getUriBasenameLabel(folderUri), description: labels.getUriLabel(folderUri) });
		}
	}
	if (items.length) {
		items.push({ type: 'separator', label: '' });
	}
	items.push({ label: `$(${Codicon.folderOpened.id}) ${localize('sessions.pickFolder.browse', "Browse...")}`, browse: true });
	return items;
}

type FolderPickOptions = Pick<IPickOptions<IFolderQuickPickItem>, 'placeHolder' | 'anchor' | 'anchorPosition'>;

export class SessionFolderQuickPick {
	constructor(
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ISessionsRecentWorkspacesService private readonly recents: ISessionsRecentWorkspacesService,
		@ILabelService private readonly labels: ILabelService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
	) { }

	async pick(options: FolderPickOptions, token: CancellationToken): Promise<URI | undefined> {
		const picked = await this.pickWorkspaceItem(options, token);
		if (!picked || token.isCancellationRequested) {
			return undefined;
		}
		if (picked.browse) {
			const folders = await this.dialogs.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
			return token.isCancellationRequested ? undefined : folders?.[0];
		}
		return picked.folderUri;
	}

	private async pickWorkspaceItem(options: FolderPickOptions, token: CancellationToken): Promise<IFolderQuickPickItem | undefined> {
		if (token.isCancellationRequested) {
			return undefined;
		}
		const store = new DisposableStore();
		try {
			const history = store.add(this.instantiationService.createInstance(SessionWorkspaceFallback, {
				canUseProvider: (id, reader) => isWorkspacePickerProviderVisible(this.providers.getProvider(id), reader),
				resolveWorkspace: (uri, id) => this.management.resolveWorkspace(uri, id),
				isProviderUnavailable: () => false,
			}));
			const picker = store.add(this.quickInput.createQuickPick<IFolderQuickPickItem>({ useSeparators: true }));
			picker.anchor = options.anchor;
			picker.anchorPosition = options.anchorPosition;
			picker.placeholder = options.placeHolder;
			picker.matchOnDescription = true;
			const changed = observableSignalFromEvent(this, Event.any(this.recents.onDidChangeRecentWorkspaces, this.providers.onDidChangeProviders, this.management.onDidChangeSessions));
			const searching = observableFromEvent(picker.onDidChangeValue, () => !!picker.value.trim());
			store.add(autorun(reader => {
				changed.read(reader);
				const named = this.workspaces.enabled.read(reader) ? this.workspaces.workspaces.read(reader) : [];
				const recents = getWorkspacePickerRecents(this.recents, searching.read(reader), id => isWorkspacePickerProviderVisible(this.providers.getProvider(id), reader));
				const fromSessions = history.getWorkspaces(reader).filter(entry => isWorkspacePickerProviderVisible(this.providers.getProvider(entry.providerId), reader));
				const items = buildFolderQuickPickItems([...recents, ...fromSessions], this.labels, named, uri => this.uriIdentity.extUri.getComparisonKey(uri));
				const active = picker.activeItems[0];
				picker.items = items;
				const kept = active && items.find((item): item is IFolderQuickPickItem => item.type !== 'separator' && (active.browse ? !!item.browse : this.uriIdentity.extUri.isEqual(item.folderUri, active.folderUri)));
				if (kept) {
					picker.activeItems = [kept];
				}
			}));
			return await new Promise<IFolderQuickPickItem | undefined>(resolve => {
				store.add(picker.onDidAccept(() => {
					if (picker.selectedItems[0]) {
						resolve(picker.selectedItems[0]);
						picker.hide();
					}
				}));
				store.add(picker.onDidHide(() => resolve(undefined)));
				store.add(token.onCancellationRequested(() => picker.hide()));
				picker.show();
			});
		} finally {
			store.dispose();
		}
	}
}
