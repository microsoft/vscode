/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IFileService } from '../../../files/common/files.js';
import { NullLogService } from '../../../log/common/log.js';
import { IUriIdentityService } from '../../../uriIdentity/common/uriIdentity.js';
import { DidChangeProfilesEvent, IUserDataProfile, IUserDataProfilesService } from '../../../userDataProfile/common/userDataProfile.js';
import { IExtensionsProfileScannerService } from '../../common/extensionsProfileScannerService.js';
import { IExtensionsScannerService } from '../../common/extensionsScannerService.js';
import { INativeServerExtensionManagementService } from '../../node/extensionManagementService.js';
import { ExtensionsWatcher } from '../../node/extensionsWatcher.js';

suite('ExtensionsWatcher', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('only stops watching the extensions of a profile that is removed', async () => {
		const watched: string[] = [];
		const fileService = upcastPartial<IFileService>({
			onDidFilesChange: Event.None,
			watch: resource => {
				watched.push(resource.path);
				return toDisposable(() => watched.splice(watched.indexOf(resource.path), 1));
			}
		});
		const [removed, other] = ['removed', 'other'].map(id => upcastPartial<IUserDataProfile>({ id, extensionsResource: URI.file(`/profiles/${id}/extensions.json`) }));
		const onDidChangeProfiles = disposables.add(new Emitter<DidChangeProfilesEvent>());
		const initialized = new DeferredPromise<void>();

		disposables.add(new ExtensionsWatcher(
			upcastPartial<INativeServerExtensionManagementService>({
				scanAllUserInstalledExtensions: async () => {
					initialized.complete();
					return [];
				}
			}),
			upcastPartial<IExtensionsScannerService>({ initializeDefaultProfileExtensions: async () => { } }),
			upcastPartial<IUserDataProfilesService>({ profiles: [], onDidChangeProfiles: onDidChangeProfiles.event }),
			upcastPartial<IExtensionsProfileScannerService>({
				onAddExtensions: Event.None,
				onDidAddExtensions: Event.None,
				onRemoveExtensions: Event.None,
				onDidRemoveExtensions: Event.None,
				scanProfileExtensions: async () => []
			}),
			upcastPartial<IUriIdentityService>({ extUri }),
			fileService,
			new NullLogService()
		));
		await initialized.p;

		onDidChangeProfiles.fire({ added: [removed, other], removed: [], updated: [], all: [removed, other] });
		onDidChangeProfiles.fire({ added: [], removed: [removed], updated: [], all: [other] });

		assert.deepStrictEqual(watched, ['/profiles/other', '/profiles/other/extensions.json']);
	});
});
