/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INativeHostService } from '../../../../../platform/native/common/native.js';
import { ISpace, ISpacesService, ISpacesSnapshot, SPACES_ENABLED_SETTING } from '../../../../../platform/spaces/common/spaces.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, ShutdownReason } from '../../../../services/lifecycle/common/lifecycle.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { TestLifecycleService } from '../../../../test/common/workbenchTestServices.js';
import { SpacesStatusContribution } from '../../electron-browser/spaces.contribution.js';

suite('Spaces status contribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Window 1 is this window, window 2 the other Space. */
	function createSnapshot(thisWindowActive: boolean): ISpacesSnapshot {
		const space = (windowId: number, active: boolean): ISpace => ({ id: `space-${windowId}`, name: `project-${windowId}`, windowId, workspace: undefined, createdAt: 0, lastActiveAt: 0, state: active ? 'active' : 'inactive', needsAttention: false });

		return { spaces: [space(1, thisWindowActive), space(2, !thisWindowActive)], activeSpaceId: thisWindowActive ? 'space-1' : 'space-2' };
	}

	/** `getSpaces` answers once `snapshotRequest` completes; it is completed already unless `holdSnapshot` is set. */
	function createContribution(options: { enabled: boolean; thisWindowActive: boolean; holdSnapshot?: boolean }) {
		const calls: string[] = [];
		const configurationService = new TestConfigurationService({ [SPACES_ENABLED_SETTING]: options.enabled });
		const lifecycleService = store.add(new TestLifecycleService());
		const onWillShowDialog = store.add(new Emitter<void>());
		const onDidChangeSpaces = store.add(new Emitter<ISpacesSnapshot>());
		const dialogService = { onWillShowDialog: onWillShowDialog.event, hasDialog: false };
		const snapshot = createSnapshot(options.thisWindowActive);
		const snapshotRequest = new DeferredPromise<ISpacesSnapshot>();
		if (!options.holdSnapshot) {
			snapshotRequest.complete(snapshot);
		}

		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.set(IConfigurationService, configurationService);
		const shutdownVeto = store.add(new Emitter<void>());
		instantiationService.set(ILifecycleService, upcastPartial<ILifecycleService>({ onBeforeShutdown: lifecycleService.onBeforeShutdown, onShutdownVeto: shutdownVeto.event }));
		instantiationService.set(IDialogService, upcastPartial<IDialogService>(dialogService));
		instantiationService.set(ISpacesService, upcastPartial<ISpacesService>({
			onDidChangeSpaces: onDidChangeSpaces.event,
			getSpaces: () => snapshotRequest.p,
			revealCurrentSpace: async () => { calls.push('reveal'); },
			revealCurrentSpaceIfNoneActive: async () => { calls.push('revealIfNoneActive'); },
			requestAttention: async () => { calls.push('attention'); }
		}));
		instantiationService.set(INativeHostService, upcastPartial<INativeHostService>({ windowId: 1 }));
		instantiationService.set(IStatusbarService, upcastPartial<IStatusbarService>({}));
		instantiationService.set(IWorkbenchLayoutService, upcastPartial<IWorkbenchLayoutService>({ isVisible: () => true, onDidChangePartVisibility: Event.None }));

		const enable = async () => {
			await configurationService.setUserConfiguration(SPACES_ENABLED_SETTING, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([SPACES_ENABLED_SETTING]),
				change: { keys: [SPACES_ENABLED_SETTING], overrides: [] },
				affectsConfiguration: key => key === SPACES_ENABLED_SETTING
			});
		};

		return { calls, lifecycleService, shutdownVeto, onWillShowDialog, onDidChangeSpaces, dialogService, enable, releaseSnapshot: () => snapshotRequest.complete(snapshot), createInstance: () => store.add(instantiationService.createInstance(SpacesStatusContribution)) };
	}

	/** Lets the snapshot request and queued dialog handling complete. */
	function flush(): Promise<void> {
		return new Promise(resolve => setTimeout(resolve, 0));
	}

	test('a dialog of a hidden space that a shutdown participant registered earlier shows while shutting down reveals the space', async () => {
		const { calls, lifecycleService, onWillShowDialog, enable, createInstance } = createContribution({ enabled: false, thisWindowActive: false });

		// e.g. the debug session confirmation, registered before Spaces were enabled at runtime
		store.add(lifecycleService.onBeforeShutdown(() => onWillShowDialog.fire()));
		createInstance();
		await enable();
		await flush();

		lifecycleService.fireBeforeShutdown({ reason: ShutdownReason.QUIT, veto: () => { }, finalVeto: () => { } });
		await flush();

		assert.deepStrictEqual(calls, ['reveal']);
	});

	test('a cancelled shutdown asks to show this space if no space is active, after the veto was sent', async () => {
		const { calls, shutdownVeto, createInstance } = createContribution({ enabled: true, thisWindowActive: false });
		createInstance();
		await flush();

		shutdownVeto.fire();
		const whileVetoing = [...calls];
		await flush();

		assert.deepStrictEqual({ whileVetoing, calls }, { whileVetoing: [], calls: ['revealIfNoneActive'] });
	});

	test('a dialog of a hidden space marks it, and so does a dialog that is open when the space gets hidden', async () => {
		const { calls, onWillShowDialog, onDidChangeSpaces, dialogService, createInstance } = createContribution({ enabled: true, thisWindowActive: true });
		createInstance();
		await flush();

		onWillShowDialog.fire(); // shown while this space is active
		await flush();
		const whileActive = [...calls];

		dialogService.hasDialog = true;
		onDidChangeSpaces.fire(createSnapshot(false));
		await flush();
		const afterHidden = [...calls];

		onWillShowDialog.fire();
		await flush();

		assert.deepStrictEqual({ whileActive, afterHidden, calls }, { whileActive: [], afterHidden: ['attention'], calls: ['attention', 'attention'] });
	});

	test('a dialog of a hidden space that shows before the first snapshot arrives marks the space', async () => {
		const { calls, onWillShowDialog, dialogService, releaseSnapshot, createInstance } = createContribution({ enabled: true, thisWindowActive: false, holdSnapshot: true });
		createInstance();

		dialogService.hasDialog = true;
		onWillShowDialog.fire();
		await flush();
		releaseSnapshot();
		await flush();

		assert.deepStrictEqual(calls, ['attention']);
	});
});
