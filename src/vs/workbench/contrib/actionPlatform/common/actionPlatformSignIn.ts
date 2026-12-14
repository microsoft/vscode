/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { normalizeServerUrl } from './actionPlatform.js';

export const ACTION_PLATFORM_DEFAULT_SERVER = 'https://cloud.actionplatform.io';
export const ACTION_PLATFORM_WELCOME_DISMISSED_KEY = 'actionPlatform.welcome.dismissed';

export type ActionPlatformSignInState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'waitingForCode' }
	| { readonly kind: 'awaitingApproval'; readonly userCode: string; readonly verificationUri: string }
	| { readonly kind: 'success'; readonly account: string; readonly organization?: string }
	| { readonly kind: 'error'; readonly message: string }
	| { readonly kind: 'cancelled' };

export class ActionPlatformSignInModel extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<ActionPlatformSignInState>());
	readonly onDidChange = this._onDidChange.event;

	private _state: ActionPlatformSignInState = { kind: 'idle' };

	get state(): ActionPlatformSignInState {
		return this._state;
	}

	get isBusy(): boolean {
		return this._state.kind === 'waitingForCode' || this._state.kind === 'awaitingApproval';
	}

	start(): boolean {
		if (this.isBusy || this._state.kind === 'success') {
			return false;
		}

		this.set({ kind: 'waitingForCode' });

		return true;
	}

	codeReceived(userCode: string, verificationUri: string): void {
		if (this._state.kind === 'waitingForCode') {
			this.set({ kind: 'awaitingApproval', userCode, verificationUri });
		}
	}

	succeed(account: string, organization: string | undefined): void {
		if (this.isBusy) {
			this.set({ kind: 'success', account, organization });
		}
	}

	fail(message: string): void {
		if (this.isBusy) {
			this.set({ kind: 'error', message });
		}
	}

	cancel(): void {
		if (this.isBusy) {
			this.set({ kind: 'cancelled' });
		}
	}

	reset(): void {
		if (!this.isBusy) {
			this.set({ kind: 'idle' });
		}
	}

	private set(state: ActionPlatformSignInState): void {
		this._state = state;
		this._onDidChange.fire(state);
	}
}

export interface IWelcomeVisibilityInput {
	readonly signedIn: boolean;
	readonly dismissed: boolean;
	readonly isWeb: boolean;
	readonly explicit: boolean;
}

export function shouldShowWelcome(input: IWelcomeVisibilityInput): boolean {
	if (input.explicit) {
		return true;
	}

	return !input.isWeb && !input.signedIn && !input.dismissed;
}

export function shouldRememberDismissal(state: ActionPlatformSignInState): boolean {
	return state.kind !== 'waitingForCode' && state.kind !== 'awaitingApproval';
}

export function resolveSignInServer(typed: string | undefined, configured: string | undefined): string | undefined {
	if (typed?.trim()) {
		return normalizeServerUrl(typed);
	}

	return normalizeServerUrl(configured) ?? ACTION_PLATFORM_DEFAULT_SERVER;
}
