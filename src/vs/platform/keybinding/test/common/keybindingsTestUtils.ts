/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode } from '../../../../base/common/keyCodes.js';
import { KeybindingParser } from '../../../../base/common/keybindingParser.js';
import { createSimpleKeybinding, decodeKeybinding, Keybinding, KeyCodeChord, ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { OperatingSystem, OS } from '../../../../base/common/platform.js';
import { ICommandService } from '../../../commands/common/commands.js';
import { IContextKeyService } from '../../../contextkey/common/contextkey.js';
import { NullLogService } from '../../../log/common/log.js';
import { INotificationService } from '../../../notification/common/notification.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AbstractKeybindingService } from '../../common/abstractKeybindingService.js';
import { IKeyboardEvent } from '../../common/keybinding.js';
import { KeybindingResolver, ResolutionResult } from '../../common/keybindingResolver.js';
import { USLayoutResolvedKeybinding } from '../../common/usLayoutResolvedKeybinding.js';

export function createUSLayoutResolvedKeybinding(encodedKeybinding: number | number[], OS: OperatingSystem): ResolvedKeybinding | undefined {
	if (encodedKeybinding === 0) {
		return undefined;
	}
	const keybinding = decodeKeybinding(encodedKeybinding, OS);
	if (!keybinding) {
		return undefined;
	}
	const result = USLayoutResolvedKeybinding.resolveKeybinding(keybinding, OS);
	if (result.length > 0) {
		return result[0];
	}
	return undefined;
}

/** A keybinding service that dispatches the keys that a test presses through `resolver`, on the US layout of `os`. */
export class TestKeybindingService extends AbstractKeybindingService {
	private _resolver: KeybindingResolver;
	/** The time of the clock that ends repeats. */
	public time = 0;

	constructor(
		resolver: KeybindingResolver,
		contextKeyService: IContextKeyService,
		commandService: ICommandService,
		notificationService: INotificationService,
		private readonly _os: OperatingSystem = OS,
	) {
		super(contextKeyService, commandService, NullTelemetryService, notificationService, new NullLogService());
		this._resolver = resolver;
	}

	protected _getResolver(): KeybindingResolver {
		return this._resolver;
	}

	protected _documentHasFocus(): boolean {
		return true;
	}

	protected override _now(): number {
		return this.time;
	}

	public resolveKeybinding(kb: Keybinding): ResolvedKeybinding[] {
		return USLayoutResolvedKeybinding.resolveKeybinding(kb, this._os);
	}

	public resolveKeyboardEvent(keyboardEvent: IKeyboardEvent): ResolvedKeybinding {
		const chord = new KeyCodeChord(
			keyboardEvent.ctrlKey,
			keyboardEvent.shiftKey,
			keyboardEvent.altKey,
			keyboardEvent.metaKey,
			keyboardEvent.keyCode
		).toKeybinding();
		return this.resolveKeybinding(chord)[0];
	}

	public resolveUserBinding(userBinding: string): ResolvedKeybinding[] {
		const keybinding = KeybindingParser.parseKeybinding(userBinding);
		return keybinding ? this.resolveKeybinding(keybinding) : [];
	}

	public testDispatch(kb: number, isComposing: boolean = false): boolean {
		return this._dispatch(this._toKeyboardEvent(kb, isComposing), null!);
	}

	public testSoftDispatch(kb: number, isComposing: boolean = false): ResolutionResult {
		return this.softDispatch(this._toKeyboardEvent(kb, isComposing), null!);
	}

	public testKeyUp(kb: number): boolean {
		return this._singleModifierDispatch(this._toKeyboardEvent(kb, false), null!);
	}

	public testCancelRepeat(): void {
		this._cancelRepeat();
	}

	private _toKeyboardEvent(kb: number, isComposing: boolean): IKeyboardEvent {
		const keybinding = createSimpleKeybinding(kb, this._os);
		return {
			_standardKeyboardEventBrand: true,
			ctrlKey: keybinding.ctrlKey,
			shiftKey: keybinding.shiftKey,
			altKey: keybinding.altKey,
			metaKey: keybinding.metaKey,
			altGraphKey: false,
			// `StandardKeyboardEvent` normalizes composing keystrokes to KEY_IN_COMPOSITION.
			keyCode: isComposing ? KeyCode.KEY_IN_COMPOSITION : keybinding.keyCode,
			code: null!
		};
	}

	public _dumpDebugInfo(): string {
		return '';
	}

	public _dumpDebugInfoJSON(): string {
		return '';
	}

	public registerSchemaContribution(): IDisposable {
		return Disposable.None;
	}

	public enableKeybindingHoldMode() {
		return undefined;
	}
}
