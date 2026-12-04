/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Windows

export interface IProofOfPossessionCookie {
	readonly name: string;
	readonly data: string;
}

export interface IProofOfPossessionCookieResult {
	/** The last step attempted. A failed `hresult` refers to this step. */
	readonly stage: 'CoInitializeEx' | 'CoCreateInstance' | 'GetCookieInfoForUri';
	readonly hresult: number;
	readonly cookies: readonly IProofOfPossessionCookie[];
}

/**
 * Windows only. Calls `IProofOfPossessionCookieInfoManager::GetCookieInfoForUri` on a dedicated
 * thread in a single-threaded COM apartment.
 */
export function getProofOfPossessionCookies(uri: string): Promise<IProofOfPossessionCookieResult>;

// macOS

export interface IExtensibleSsoConfiguration {
	readonly extensionIdentifier?: string;
	readonly teamIdentifier?: string;
	readonly urls: readonly string[];
}

/** macOS only. Reads the managed `com.apple.extensiblesso` preferences. */
export function readExtensibleSsoConfiguration(): IExtensibleSsoConfiguration;

export interface IProcessIdentity {
	readonly bundleIdentifier?: string;
	readonly operatingSystemVersion: string;
	/** The `OSStatus` of reading the code signing information. */
	readonly signingStatus: number;
	readonly teamIdentifier?: string;
	readonly signingIdentifier?: string;
}

/** macOS only. Describes the process identity that single sign-on extensions check. */
export function describeProcess(): IProcessIdentity;

export interface ISingleSignOnError {
	readonly domain: string;
	readonly code: number;
	readonly description: string;
	/** The `userInfo` entries with string or number values, as strings. */
	readonly userInfo: Readonly<Record<string, string>>;
	readonly underlying?: ISingleSignOnError;
}

export interface ISingleSignOnCompletion {
	readonly response?: { readonly statusCode: number; readonly headers: Readonly<Record<string, string>> };
	readonly error?: ISingleSignOnError;
	/** Read when the request completed. */
	readonly canPerformAuthorization: boolean;
	/** Whether AuthenticationServices asked for a presentation window. */
	readonly presentationRequested: boolean;
}

export interface ISingleSignOnRequestOptions {
	readonly url: string;
	readonly operation: string;
	readonly authorizationOptions: readonly (readonly [name: string, value: string])[];
}

export interface ISingleSignOnRequest {
	/** Cancels the request on macOS 13 and later. The callback still runs, with an error. Earlier versions wait for the extension. */
	cancel(): void;
}

/**
 * macOS only. Performs an `ASAuthorizationSingleSignOnRequest` without user interface. Must be called
 * on the main thread. Returns `undefined` without a request when no single sign-on extension can
 * perform authorization for the URL. Otherwise, calls `callback` exactly once, unless the process exits.
 */
export function performSingleSignOnRequest(options: ISingleSignOnRequestOptions, callback: (completion: ISingleSignOnCompletion) => void): ISingleSignOnRequest | undefined;
