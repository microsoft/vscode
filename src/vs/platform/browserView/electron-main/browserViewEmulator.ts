/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { BrowserViewColorScheme, IBrowserDeviceProfile, IBrowserViewColorScheme } from '../common/browserView.js';
import { ILogService } from '../../log/common/log.js';
import type { BrowserView } from './browserView.js';
import { ICDPConnection } from '../common/cdp/types.js';

interface IEmulatedMedia {
	readonly media?: string;
	readonly features?: ReadonlyArray<{ name: string; value: string }>;
}

/**
 * Manages device emulation for a browser view. The renderer is authoritative
 * for the on-screen container size and scale; this class derives the emulated
 * viewport from the current device profile (falling back to container size /
 * scale when width/height are unset) and forwards values to
 * `webContents.enableDeviceEmulation`. It also manages the touch / media /
 * user-agent overrides that have no native Electron equivalent.
 */
export class BrowserViewEmulator extends Disposable {

	private _device: IBrowserDeviceProfile | undefined;
	private _windowColorScheme: BrowserViewColorScheme = 'system';
	private _isDarkColorTheme = false;
	private _viewColorScheme: BrowserViewColorScheme | undefined;
	private _colorSchemeOverride: BrowserViewColorScheme | undefined;
	private _lastColorScheme: IBrowserViewColorScheme;
	private _externalMedia: IEmulatedMedia = {};
	private _hasEmulatedMedia = false;
	private _elementSelectionActive = false;
	private readonly _defaultUserAgent: string;
	private _baseUserAgent: string;
	private _lastLayout = { containerWidth: 1024, containerHeight: 768, scale: 1, hostZoom: 1 };
	private _lastApplied: { viewportWidth: number; viewportHeight: number; scale: number; hostZoom: number; mobile: boolean } | undefined;

	private readonly _onDidChange = this._register(new Emitter<IBrowserDeviceProfile | undefined>());
	readonly onDidChange: Event<IBrowserDeviceProfile | undefined> = this._onDidChange.event;

	private readonly _onDidChangeColorScheme = this._register(new Emitter<IBrowserViewColorScheme>());
	readonly onDidChangeColorScheme = this._onDidChangeColorScheme.event;

	constructor(
		private readonly browser: BrowserView,
		private readonly logService: ILogService,
		private readonly _nativeColorScheme: { readonly shouldUseDarkColors: boolean; readonly onDidChange: Event<void> },
	) {
		super();
		this._defaultUserAgent = this.browser.webContents.getUserAgent();
		this._baseUserAgent = this._defaultUserAgent;

		// Chromium may reset emulation on cross-process navigation.
		this._register(Event.fromNodeEventEmitter<void>(this.browser.webContents, 'did-navigate')(() => {
			this._lastApplied = undefined;
			this._reapply();
			this._refreshMedia();
		}));
		this._register(this._nativeColorScheme.onDidChange(() => {
			this._refreshMedia();
			this._fireColorSchemeChange();
		}));
		this._lastColorScheme = this.colorScheme;

		// Intercept external CDP emulation commands and fold them into the device profile and color scheme so there is a single source of truth.
		this._register(this.browser.debugger.registerCommandInterceptor((method, params, session) => this._intercept(method, params, session)));
	}

	get device(): IBrowserDeviceProfile | undefined {
		return this._device;
	}

	get colorScheme(): IBrowserViewColorScheme {
		const defaultDark = this._isDark(this._viewColorScheme ?? this._windowColorScheme);
		const dark = this._colorSchemeOverride === undefined ? defaultDark : this._isDark(this._colorSchemeOverride);
		return { override: this._colorSchemeOverride, dark, defaultDark };
	}

	setWindowColorScheme(scheme: BrowserViewColorScheme, isDarkColorTheme: boolean): void {
		this._windowColorScheme = scheme;
		this._isDarkColorTheme = isDarkColorTheme;
		if (this._fireColorSchemeChange()) {
			this._refreshMedia();
		}
	}

	get defaultColorScheme(): BrowserViewColorScheme | undefined {
		return this._viewColorScheme;
	}

	/** Sets this view's default color scheme, which replaces the window's and which {@link setColorScheme} overrides. */
	setDefaultColorScheme(scheme: BrowserViewColorScheme | undefined): void {
		this._viewColorScheme = scheme;
		if (this._fireColorSchemeChange()) {
			this._refreshMedia();
		}
	}

	/** Overrides this view's default color scheme, or follows it again when `undefined`. */
	async setColorScheme(scheme: BrowserViewColorScheme | undefined): Promise<void> {
		this._colorSchemeOverride = scheme;
		this._fireColorSchemeChange();
		await this._applyMedia();
	}

	private _isDark(scheme: BrowserViewColorScheme): boolean {
		switch (scheme) {
			case 'system': return this._nativeColorScheme.shouldUseDarkColors;
			case 'theme': return this._isDarkColorTheme;
			case 'dark': return true;
			case 'light': return false;
		}
	}

	/** Fires {@link onDidChangeColorScheme} if the state changed since it last fired, and returns whether it did. */
	private _fireColorSchemeChange(): boolean {
		const scheme = this.colorScheme;
		const last = this._lastColorScheme;
		if (scheme.override === last.override && scheme.dark === last.dark && scheme.defaultDark === last.defaultDark) {
			return false;
		}
		this._lastColorScheme = scheme;
		this._onDidChangeColorScheme.fire(scheme);
		return true;
	}

	get emulatedScaleFactor(): number {
		if (!this._lastLayout) {
			return 1;
		}
		return this._lastLayout.scale * this._lastLayout.hostZoom;
	}

	/**
	 * Sets the user agent used when no device profile overrides it.
	 * Pass `undefined` to restore the default Electron user agent.
	 */
	setBaseUserAgent(userAgent: string | undefined): void {
		this._baseUserAgent = userAgent || this._defaultUserAgent;
		if (!this._device?.userAgent && this.browser.webContents.getUserAgent() !== this._baseUserAgent) {
			this.browser.webContents.setUserAgent(this._baseUserAgent);
		}
	}

	async setDevice(device: IBrowserDeviceProfile | undefined): Promise<void> {
		const prev = this._device;
		this._device = device;

		const nextUA = device?.userAgent;
		if (prev?.userAgent !== nextUA) {
			this.browser.webContents.setUserAgent(nextUA ?? this._baseUserAgent);
		}

		if (prev && !device && this.isSafeToApplyEmulation()) {
			this.browser.webContents.disableDeviceEmulation();
			void this._applyTouch();
		}

		this._lastApplied = undefined;
		if (device && this.isSafeToApplyEmulation()) {
			this._reapply();
		}
		if (!!prev !== !!device || !!prev?.mobile !== !!device?.mobile) {
			this._refreshMedia();
		}

		this._onDidChange.fire(device);
	}

	async setElementSelectionActive(active: boolean): Promise<void> {
		if (this._elementSelectionActive === active) {
			return;
		}
		this._elementSelectionActive = active;
		await this._applyTouch();
	}

	private get _shouldEmitTouchEventsForMouse(): boolean {
		return !!this._device?.mobile && !this._elementSelectionActive;
	}

	/**
	 * Update the cached layout (container size + scale + host zoom) and reapply
	 * emulation. The emulated viewport is derived from the current device's
	 * width / height; when those are undefined the viewport auto-fits to the
	 * container at the given scale. `hostZoom` is the host window's
	 * CSS-to-screen zoom factor — bounds in main are multiplied by it, so the
	 * emulation scale must be too or the emulated viewport won't fill the
	 * WebContentsView when the workbench is zoomed.
	 */
	applyScreenEmulation(containerWidth: number, containerHeight: number, scale: number, hostZoom: number): void {
		this._lastLayout = { containerWidth, containerHeight, scale, hostZoom };
		this._reapply();
	}

	private _reapply(): void {
		if (!this._device || !this.isSafeToApplyEmulation()) {
			return;
		}
		const { containerWidth, containerHeight, scale, hostZoom } = this._lastLayout;
		const s = Math.max(0.01, scale);
		const z = Math.max(0.01, hostZoom);
		const w = Math.max(1, Math.round(this._device.width || containerWidth / s));
		const h = Math.max(1, Math.round(this._device.height || containerHeight / s));
		const mobile = !!this._device.mobile;
		const last = this._lastApplied;
		if (last && last.viewportWidth === w && last.viewportHeight === h
			&& Math.abs(last.scale - s) < 0.0001 && Math.abs(last.hostZoom - z) < 0.0001
			&& last.mobile === mobile) {
			return;
		}
		this._lastApplied = { viewportWidth: w, viewportHeight: h, scale: s, hostZoom: z, mobile };
		const params: Electron.Parameters = {
			screenPosition: mobile ? 'mobile' : 'desktop',
			screenSize: { width: w, height: h },
			viewSize: { width: w, height: h },
			deviceScaleFactor: this._device.deviceScaleFactor ?? 0,
			viewPosition: { x: 0, y: 0 },
			scale: s * z,
		};

		// There's a bug where `screenPosition: 'mobile'` doesn't apply scaling correctly on the first call of enabling emulation,
		// so we have to first enable emulation in desktop mode and then switch it to mobile below.
		if (mobile && !last) {
			this.browser.webContents.enableDeviceEmulation({
				...params,
				screenPosition: 'desktop',
			});
		}

		this.browser.webContents.enableDeviceEmulation(params);

		if (mobile !== last?.mobile) {
			void this._applyTouch();
		}
	}

	private isSafeToApplyEmulation(): boolean {
		return !this.browser.webContents.isDestroyed() && !!this.browser.webContents.getURL();
	}

	private async _applyTouch(): Promise<void> {
		if (!this.isSafeToApplyEmulation()) {
			return;
		}
		const device = this._device;
		const mobile = !!this._device?.mobile;
		const emitTouchEventsForMouse = this._shouldEmitTouchEventsForMouse;
		try {
			await this.browser.debugger.sendCommandRaw('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
			if (this.device !== device || emitTouchEventsForMouse !== this._shouldEmitTouchEventsForMouse) { return; } // Bail if emulation changed while we were awaiting

			await this.browser.debugger.sendCommandRaw('Emulation.setEmitTouchEventsForMouse', { enabled: emitTouchEventsForMouse });
		} catch (err) {
			this.logService.error('[BrowserViewEmulator] _applyTouch failed', err);
		}
	}

	private _refreshMedia(): void {
		void this._applyMedia().catch(err => this.logService.error('[BrowserViewEmulator] _applyMedia failed', err));
	}

	private async _applyMedia(): Promise<void> {
		if (!this.isSafeToApplyEmulation()) {
			return;
		}
		const features = new Map<string, string>();
		if (this._device) {
			features.set('pointer', this._device.mobile ? 'coarse' : 'fine');
		}
		const { dark } = this.colorScheme;
		if (dark !== this._nativeColorScheme.shouldUseDarkColors) {
			features.set('prefers-color-scheme', dark ? 'dark' : 'light');
		}
		for (const { name, value } of this._externalMedia.features ?? []) {
			features.set(name, value);
		}
		const media = this._externalMedia.media ?? '';
		const hasEmulatedMedia = !!media || features.size > 0;
		if (!hasEmulatedMedia && !this._hasEmulatedMedia) {
			return;
		}
		this._hasEmulatedMedia = hasEmulatedMedia;
		try {
			await this.browser.debugger.sendCommandRaw('Emulation.setEmulatedMedia', {
				media,
				features: Array.from(features, ([name, value]) => ({ name, value })),
			});
		} catch (error) {
			// A failed clear may leave the old overrides in place.
			this._hasEmulatedMedia = true;
			throw error;
		}
	}

	private async _setExternalMedia(params: IEmulatedMedia): Promise<object> {
		const features = params.features ?? [];
		const scheme = features.find(feature => feature.name === 'prefers-color-scheme')?.value;
		this._externalMedia = {
			media: params.media,
			features: features.filter(({ name, value }) => name !== 'prefers-color-scheme' && value !== ''),
		};
		await this.setColorScheme(scheme === 'light' || scheme === 'dark' ? scheme : undefined);
		return {};
	}

	/**
	 * Intercept incoming CDP emulation commands and fold the ones that map onto
	 * {@link IBrowserDeviceProfile} into the device and media overrides into the view. Anything else
	 * (geolocation, timezone, CPU throttling, locale, vision deficiency, …)
	 * falls through to raw CDP. Only the root session is intercepted — worker
	 * and iframe sub-sessions get pass-through behavior.
	 */
	private _intercept(method: string, params: unknown, session: ICDPConnection | undefined): Promise<unknown> | undefined {
		if (session && session.targetId !== this.browser.debugger.targetId) {
			return undefined;
		}

		switch (method) {
			case 'Emulation.setDeviceMetricsOverride': {
				const p = (params ?? {}) as { width?: number; height?: number; mobile?: boolean; deviceScaleFactor?: number };
				const next: IBrowserDeviceProfile = {
					...this._device,
					// CDP uses 0 to disable the corresponding override.
					width: p.width || undefined,
					height: p.height || undefined,
					mobile: p.mobile ?? this._device?.mobile,
					deviceScaleFactor: p.deviceScaleFactor ?? this._device?.deviceScaleFactor,
				};
				return this.setDevice(next).then(() => ({}));
			}
			case 'Emulation.clearDeviceMetricsOverride': {
				if (!this._device) {
					return Promise.resolve({});
				}
				const { width, height, mobile, deviceScaleFactor, ...rest } = this._device;
				const hasRest = Object.values(rest).some(v => v !== undefined);
				return this.setDevice(hasRest ? rest : undefined).then(() => ({}));
			}
			case 'Emulation.setUserAgentOverride': {
				const p = (params ?? {}) as { userAgent?: string; acceptLanguage?: string; platform?: string; userAgentMetadata?: unknown };
				// Only fold the bare-string case; richer client-hint params would
				// not round-trip through our model, so let them go raw.
				if (p.acceptLanguage !== undefined || p.platform !== undefined || p.userAgentMetadata !== undefined) {
					return undefined;
				}
				const ua = p.userAgent || undefined;
				return this.setDevice({ ...this._device, userAgent: ua }).then(() => ({}));
			}
			case 'Emulation.setEmulatedMedia':
				return this._setExternalMedia((params ?? {}) as IEmulatedMedia);
			case 'Input.dispatchMouseEvent':
			case 'Input.dispatchDragEvent':
			case 'Input.synthesizeScrollGesture':
			case 'Input.synthesizePinchGesture':
			case 'Input.synthesizeTapGesture':
			case 'Input.dispatchTouchEvent':
				this._scaleInputCoordinates(params);
				return undefined; // let the event pass through with the modified parameters
			default:
				return undefined;
		}
	}

	/**
	 * Scale any coordinate-bearing fields on a CDP `Input.*` params object in
	 * place so screen-space coordinates map onto the emulated viewport. Handles
	 * point coordinates (`x` / `y`), mouse wheel deltas (`deltaX` / `deltaY`),
	 * scroll distances (`xDistance` / `yDistance`) and touch points.
	 */
	private _scaleInputCoordinates(params: unknown): void {
		const scale = this.emulatedScaleFactor;
		const p = (params ?? {}) as {
			x?: number;
			y?: number;
			deltaX?: number;
			deltaY?: number;
			xDistance?: number;
			yDistance?: number;
			touchPoints?: { x: number; y: number }[];
		};
		if (p.x) {
			p.x *= scale;
		}
		if (p.y) {
			p.y *= scale;
		}
		if (p.deltaX) {
			p.deltaX *= scale;
		}
		if (p.deltaY) {
			p.deltaY *= scale;
		}
		if (p.xDistance) {
			p.xDistance *= scale;
		}
		if (p.yDistance) {
			p.yDistance *= scale;
		}
		if (Array.isArray(p.touchPoints)) {
			p.touchPoints = p.touchPoints.map((t) => ({
				...t,
				x: t.x * scale,
				y: t.y * scale,
			}));
		}
	}
}
