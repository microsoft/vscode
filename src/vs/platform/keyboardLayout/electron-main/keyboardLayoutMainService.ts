/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as nativeKeymap from 'native-keymap';
import * as platform from '../../../base/common/platform.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IKeyboardLayoutData, INativeKeyboardLayoutService, WAYLAND_KEYMAP_SETTING_ID } from '../common/keyboardLayoutService.js';
import { ILifecycleMainService, LifecycleMainPhase } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { IStateService } from '../../state/node/state.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';

/**
 * Remembers the default value of the `keyboard.waylandKeymap` setting, as windows report it,
 * because experiments assign defaults in windows only and main reads the layout first.
 */
const WAYLAND_KEYMAP_STATE_KEY = 'keyboardLayout.waylandKeymap';

export const IKeyboardLayoutMainService = createDecorator<IKeyboardLayoutMainService>('keyboardLayoutMainService');

export interface IKeyboardLayoutMainService extends INativeKeyboardLayoutService { }

export class KeyboardLayoutMainService extends Disposable implements INativeKeyboardLayoutService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeKeyboardLayout = this._register(new Emitter<IKeyboardLayoutData>());
	readonly onDidChangeKeyboardLayout = this._onDidChangeKeyboardLayout.event;

	private _initPromise: Promise<void> | null;
	private _keyboardLayoutData: IKeyboardLayoutData | null;
	private _readAllLayouts: boolean;

	constructor(
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@IStateService private readonly _stateService: IStateService,
		@IConfigurationService private readonly _configurationService: IConfigurationService
	) {
		super();
		this._initPromise = null;
		this._keyboardLayoutData = null;
		this._readAllLayouts = false;

		// perf: automatically trigger initialize after windows
		// have opened so that we can do this work in parallel
		// to the window load.
		lifecycleMainService.when(LifecycleMainPhase.AfterWindowOpen).then(() => this._initialize());
	}

	private _initialize(): Promise<void> {
		if (!this._initPromise) {
			this._initPromise = this._doInitialize();
		}
		return this._initPromise;
	}

	private async _doInitialize(): Promise<void> {
		const nativeKeymapMod = await import('native-keymap');

		// native-keymap picks its backend on the first read and keeps it, also for the change listener.
		// Only set the variable for that read, so that processes started later don't inherit it.
		const waylandKeymap = platform.isLinux && this._isWaylandKeymapEnabled();
		const forceX11 = platform.isLinux && !process.env['NATIVE_KEYMAP_BACKEND'] && !waylandKeymap;
		// Under Wayland, only the window knows which of several layouts is active: it tells from its key presses
		this._readAllLayouts = waylandKeymap;
		if (forceX11) {
			process.env['NATIVE_KEYMAP_BACKEND'] = 'x11';
		}
		try {
			this._keyboardLayoutData = this._readKeyboardLayoutData(nativeKeymapMod);
		} finally {
			if (forceX11) {
				delete process.env['NATIVE_KEYMAP_BACKEND'];
			}
		}
		if (!platform.isCI) {
			// See https://github.com/microsoft/vscode/issues/152840
			// Do not register the keyboard layout change listener in CI because it doesn't work
			// on the build machines and it just adds noise to the build logs.
			nativeKeymapMod.onDidChangeKeyboardLayout(() => {
				this._keyboardLayoutData = this._readKeyboardLayoutData(nativeKeymapMod);
				this._onDidChangeKeyboardLayout.fire(this._keyboardLayoutData);
			});
		}
	}

	private _readKeyboardLayoutData(nativeKeymapMod: typeof nativeKeymap): IKeyboardLayoutData {
		const keyboardMapping = nativeKeymapMod.getKeyMap();
		const keyboardLayoutInfo = nativeKeymapMod.getCurrentKeyboardLayout();
		const keyboardLayouts = this._readAllLayouts ? nativeKeymapMod.getKeyboardLayouts() : [];
		if (keyboardLayouts.length < 2) {
			return { keyboardMapping, keyboardLayoutInfo };
		}
		return {
			keyboardMapping,
			keyboardLayoutInfo,
			keyboardLayouts: keyboardLayouts.map(({ info, mapping }) => ({ keyboardLayoutInfo: info, keyboardMapping: mapping }))
		};
	}

	public async getKeyboardLayoutData(): Promise<IKeyboardLayoutData> {
		await this._initialize();
		return this._keyboardLayoutData!;
	}

	public async setWaylandKeymapDefault(enabled: boolean): Promise<void> {
		this._stateService.setItem(WAYLAND_KEYMAP_STATE_KEY, enabled);
	}

	private _isWaylandKeymapEnabled(): boolean {
		// A value in the user's settings applies at once, an experiment's value from the next start
		const userValue = this._configurationService.inspect<boolean>(WAYLAND_KEYMAP_SETTING_ID).userValue;
		if (typeof userValue === 'boolean') {
			return userValue;
		}
		return this._stateService.getItem<boolean>(WAYLAND_KEYMAP_STATE_KEY, true) !== false;
	}
}
