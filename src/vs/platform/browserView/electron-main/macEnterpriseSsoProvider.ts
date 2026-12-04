/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type koffiModule from 'koffi';
import { MessageChannel } from 'worker_threads';
import { DeferredPromise, disposableTimeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { isObject } from '../../../base/common/types.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import { getEntraSsoCookieHeaders, IPlatformWebSsoOutcome, IPlatformWebSsoProvider } from '../common/browserWebSso.js';

type Koffi = typeof koffiModule;
type Id = bigint | null;

const requestTimeoutMs = 10000;

/** Credential-free fields of the Enterprise SSO plug-in response that explain its outcome. */
const brokerStatusHeaders = ['operation', 'success', 'broker_version', 'sso_extension_mode', 'platform_sso_status', 'wpj_status', 'device_mode', 'preferred_auth_config', 'operation_response_type'];

/** Credential-free `NSError.userInfo` keys that the Microsoft Enterprise SSO plug-in uses to explain failures. */
const msalErrorKeys = ['MSALErrorDescriptionKey', 'MSALInternalErrorCodeKey', 'MSALBrokerVersionKey', 'MSALOAuthErrorKey', 'MSALOAuthSubErrorKey'];

/** The result of an `ASAuthorizationController` request, read during its delegate callback. */
interface ICompletion {
	readonly delegate: string;
	readonly response?: { readonly statusCode: number; readonly status: string; readonly ssoCookies?: string };
	readonly error?: string;
}

interface IPendingRequest {
	readonly controller: bigint;
	readonly delegate: bigint;
	readonly provider: bigint;
	readonly started: number;
	readonly result: DeferredPromise<IPlatformWebSsoOutcome>;
	readonly store: DisposableStore;
}

/**
 * Minimal Objective-C runtime bindings. Every `objc_msgSend` signature is declared separately because
 * arm64 requires the exact, non-variadic prototype of each method.
 */
class ObjectiveCRuntime {

	private readonly selectors = new Map<string, bigint>();
	private readonly getClass: (name: string) => Id;
	private readonly registerName: (name: string) => bigint;
	private readonly getClassName: (object: Id) => string | null;
	private readonly poolPush: () => Id;
	private readonly poolPop: (pool: Id) => void;
	private readonly sendId: (target: Id, selector: bigint) => Id;
	private readonly sendIdId: (target: Id, selector: bigint, arg: Id) => Id;
	private readonly sendIdIdId: (target: Id, selector: bigint, arg1: Id, arg2: Id) => Id;
	private readonly sendIdString: (target: Id, selector: bigint, value: string) => Id;
	private readonly sendString: (target: Id, selector: bigint) => string | null;
	private readonly sendBool: (target: Id, selector: bigint) => boolean;
	private readonly sendBoolSelector: (target: Id, selector: bigint, arg: bigint) => boolean;
	private readonly sendInteger: (target: Id, selector: bigint) => number | bigint;
	private readonly sendVoid: (target: Id, selector: bigint) => void;
	private readonly sendVoidId: (target: Id, selector: bigint, arg: Id) => void;
	private readonly sendVoidBool: (target: Id, selector: bigint, arg: boolean) => void;

	readonly allocateClassPair: (superclass: bigint, name: string, extraBytes: number) => Id;
	readonly registerClassPair: (cls: bigint) => void;
	readonly addMethod: (cls: bigint, selector: bigint, implementation: bigint, types: string) => boolean;
	readonly getProtocol: (name: string) => Id;
	readonly addProtocol: (cls: bigint, protocol: bigint) => boolean;

	constructor(readonly koffi: Koffi) {
		const objc = koffi.load('/usr/lib/libobjc.A.dylib');
		koffi.load('/System/Library/Frameworks/Foundation.framework/Foundation');
		koffi.load('/System/Library/Frameworks/AuthenticationServices.framework/AuthenticationServices');
		this.getClass = objc.func('objc_getClass', 'void *', ['const char *']);
		this.registerName = objc.func('sel_registerName', 'void *', ['const char *']);
		this.getClassName = objc.func('object_getClassName', 'const char *', ['void *']);
		this.poolPush = objc.func('objc_autoreleasePoolPush', 'void *', []);
		this.poolPop = objc.func('objc_autoreleasePoolPop', 'void', ['void *']);
		this.allocateClassPair = objc.func('objc_allocateClassPair', 'void *', ['void *', 'const char *', 'size_t']);
		this.registerClassPair = objc.func('objc_registerClassPair', 'void', ['void *']);
		this.addMethod = objc.func('class_addMethod', 'bool', ['void *', 'void *', 'void *', 'const char *']);
		this.getProtocol = objc.func('objc_getProtocol', 'void *', ['const char *']);
		this.addProtocol = objc.func('class_addProtocol', 'bool', ['void *', 'void *']);
		this.sendId = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
		this.sendIdId = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
		this.sendIdIdId = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *', 'void *']);
		this.sendIdString = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'const char *']);
		this.sendString = objc.func('objc_msgSend', 'const char *', ['void *', 'void *']);
		this.sendBool = objc.func('objc_msgSend', 'bool', ['void *', 'void *']);
		this.sendBoolSelector = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *']);
		this.sendInteger = objc.func('objc_msgSend', 'int64_t', ['void *', 'void *']);
		this.sendVoid = objc.func('objc_msgSend', 'void', ['void *', 'void *']);
		this.sendVoidId = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'void *']);
		this.sendVoidBool = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'bool']);
	}

	cls(name: string): bigint {
		const cls = this.getClass(name);
		if (!cls) {
			throw new Error(`The Objective-C class ${name} is unavailable.`);
		}
		return cls;
	}

	sel(name: string): bigint {
		let selector = this.selectors.get(name);
		if (selector === undefined) {
			selector = this.registerName(name);
			this.selectors.set(name, selector);
		}
		return selector;
	}

	withAutoreleasePool<T>(callback: () => T): T {
		const pool = this.poolPush();
		try {
			return callback();
		} finally {
			this.poolPop(pool);
		}
	}

	object(target: Id, selector: string): Id {
		return target ? this.sendId(target, this.sel(selector)) : null;
	}

	object1(target: Id, selector: string, arg: Id): Id {
		return target ? this.sendIdId(target, this.sel(selector), arg) : null;
	}

	object2(target: Id, selector: string, arg1: Id, arg2: Id): Id {
		return target ? this.sendIdIdId(target, this.sel(selector), arg1, arg2) : null;
	}

	string(value: string): bigint {
		const result = this.sendIdString(this.cls('NSString'), this.sel('stringWithUTF8String:'), value);
		if (!result) {
			throw new Error('Unable to create an NSString.');
		}
		return result;
	}

	utf8(object: Id): string | undefined {
		return object ? this.sendString(object, this.sel('UTF8String')) ?? undefined : undefined;
	}

	describe(object: Id): string | undefined {
		return this.utf8(this.object(object, 'description'));
	}

	className(object: Id): string {
		return (object && this.getClassName(object)) || 'nil';
	}

	bool(target: Id, selector: string): boolean {
		return !!target && this.sendBool(target, this.sel(selector));
	}

	integer(target: Id, selector: string): number {
		return target ? Number(this.sendInteger(target, this.sel(selector))) : 0;
	}

	responds(target: Id, selector: string): boolean {
		return !!target && this.sendBoolSelector(target, this.sel('respondsToSelector:'), this.sel(selector));
	}

	call(target: Id, selector: string): void {
		if (target) {
			this.sendVoid(target, this.sel(selector));
		}
	}

	call1(target: Id, selector: string, arg: Id): void {
		if (target) {
			this.sendVoidId(target, this.sel(selector), arg);
		}
	}

	callBool(target: Id, selector: string, arg: boolean): void {
		if (target) {
			this.sendVoidBool(target, this.sel(selector), arg);
		}
	}

	release(object: Id): void {
		this.call(object, 'release');
	}
}

let objectiveCRuntime: Promise<ObjectiveCRuntime> | undefined;

function getObjectiveCRuntime(): Promise<ObjectiveCRuntime> {
	objectiveCRuntime ??= import('koffi').then(koffi => new ObjectiveCRuntime(koffi.default));
	return objectiveCRuntime;
}

/** The Microsoft Enterprise SSO plug-in in Company Portal, as identified by Chromium's `extensible_enterprise_sso_metadata.cc`. */
const microsoftSsoExtension = { extensionIdentifier: 'com.microsoft.CompanyPortalMac.ssoextension', teamIdentifier: 'UBF8T346G9' };

/**
 * Reads the sign-in URLs from the MDM-managed single sign-on extension payload (`com.apple.extensiblesso`), like
 * Chromium's `ExtensibleEnterpriseSSOPrefsHandler`. Only a payload for the Microsoft Enterprise SSO plug-in counts.
 */
export async function readMacSsoUrls(): Promise<{ readonly urls: string[]; readonly details: string }> {
	const runtime = await getObjectiveCRuntime();
	const coreFoundation = runtime.koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
	const copyAppValue: (key: Id, application: Id) => Id = coreFoundation.func('CFPreferencesCopyAppValue', 'void *', ['void *', 'void *']);
	const release: (value: Id) => void = coreFoundation.func('CFRelease', 'void', ['void *']);
	return runtime.withAutoreleasePool(() => {
		const domain = runtime.string('com.apple.extensiblesso');
		const read = (key: string, convert: (value: bigint) => string | undefined) => {
			const value = copyAppValue(runtime.string(key), domain);
			if (!value) {
				return undefined;
			}
			try {
				return convert(value);
			} finally {
				release(value);
			}
		};
		const asString = (value: bigint) => runtime.responds(value, 'UTF8String') ? runtime.utf8(value) : undefined;
		const extensionIdentifier = read('ExtensionIdentifier', asString);
		const teamIdentifier = read('TeamIdentifier', asString);
		const urls = read('URLs', value => runtime.responds(value, 'componentsJoinedByString:') ? runtime.utf8(runtime.object1(value, 'componentsJoinedByString:', runtime.string('\n'))) : undefined)?.split('\n').filter(url => url) ?? [];
		const details = `com.apple.extensiblesso ExtensionIdentifier=${extensionIdentifier ?? 'none'}, TeamIdentifier=${teamIdentifier ?? 'none'}, ${urls.length} URL(s)`;
		const isMicrosoft = extensionIdentifier === microsoftSsoExtension.extensionIdentifier && teamIdentifier === microsoftSsoExtension.teamIdentifier;
		return { urls: isMicrosoft ? urls : [], details };
	});
}

/**
 * Obtains Microsoft Entra web SSO headers on macOS from the Microsoft Enterprise SSO plug-in, through Apple's
 * `ASAuthorizationSingleSignOnProvider`, like Chromium's `ExtensibleEnterpriseSSOProvider`. Requests and their
 * delegate callbacks run on the main thread, so this provider must run in the main process.
 */
export class MacEnterpriseSsoProvider extends Disposable implements IPlatformWebSsoProvider {

	static async create(logService: ILogService): Promise<MacEnterpriseSsoProvider> {
		const provider = new MacEnterpriseSsoProvider(await getObjectiveCRuntime(), logService);
		logService.info(`[BrowserWebSso] macOS Enterprise SSO ready (${provider.describeProcess()}).`);
		return provider;
	}

	private readonly pending = new Map<string, IPendingRequest>();
	private readonly delegateClass: bigint;
	private readonly completions = new MessageChannel();

	constructor(
		private readonly runtime: ObjectiveCRuntime,
		private readonly logService: ILogService,
	) {
		super();
		if (!runtime.bool(runtime.cls('NSThread'), 'isMainThread')) {
			throw new Error('macOS Enterprise SSO requests must start on the main thread.');
		}
		this.delegateClass = this.createDelegateClass();
		// Delegate callbacks run outside a Node callback scope. Continuing through a message port lets promise
		// reactions run promptly from the event loop instead of waiting for unrelated activity.
		this.completions.port2.on('message', (completion: unknown) => {
			if (isCompletion(completion)) {
				this.onCompletion(completion);
			}
		});
		this.completions.port1.unref();
		this.completions.port2.unref();
		this._register(toDisposable(() => {
			this.completions.port1.close();
			this.completions.port2.close();
			for (const request of this.pending.values()) {
				this.finish(request, new Error('The web SSO provider was disposed.'));
			}
		}));
	}

	async acquire(url: string, token: CancellationToken): Promise<IPlatformWebSsoOutcome> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const runtime = this.runtime;
		const request = runtime.withAutoreleasePool(() => {
			const nsUrl = runtime.object1(runtime.cls('NSURL'), 'URLWithString:', runtime.string(url));
			const provider = runtime.object1(runtime.cls('ASAuthorizationSingleSignOnProvider'), 'authorizationProviderWithIdentityProviderURL:', nsUrl);
			if (provider && !runtime.bool(provider, 'canPerformAuthorization')) {
				return undefined;
			}
			const ssoRequest = runtime.object(provider, 'createRequest');
			if (!provider || !ssoRequest) {
				throw new Error(`AuthenticationServices did not create a single sign-on request (provider ${runtime.className(provider)}).`);
			}
			runtime.call1(ssoRequest, 'setRequestedOperation:', runtime.string('get_sso_cookies'));
			runtime.callBool(ssoRequest, 'setUserInterfaceEnabled:', false);
			const options = runtime.object(runtime.cls('NSMutableArray'), 'array');
			for (const [name, value] of [['sso_url', url], ['types_of_header', '0'], ['msg_protocol_ver', '4']]) {
				runtime.call1(options, 'addObject:', runtime.object2(runtime.cls('NSURLQueryItem'), 'queryItemWithName:value:', runtime.string(name), runtime.string(value)));
			}
			runtime.call1(ssoRequest, 'setAuthorizationOptions:', options);
			const controller = runtime.object1(runtime.object(runtime.cls('ASAuthorizationController'), 'alloc'), 'initWithAuthorizationRequests:', runtime.object1(runtime.cls('NSArray'), 'arrayWithObject:', ssoRequest));
			const delegate = runtime.object(runtime.object(this.delegateClass, 'alloc'), 'init');
			if (!controller || !delegate) {
				runtime.release(controller);
				runtime.release(delegate);
				throw new Error('AuthenticationServices did not create an authorization controller.');
			}
			runtime.call(provider, 'retain');
			runtime.call1(controller, 'setDelegate:', delegate);
			runtime.call1(controller, 'setPresentationContextProvider:', delegate);
			return { controller, delegate, provider };
		});
		if (!request) {
			return { result: { headers: {}, cookies: {}, rejected: [] }, details: 'No macOS SSO extension can perform authorization for this URL' };
		}
		const pending: IPendingRequest = { ...request, started: Date.now(), result: new DeferredPromise(), store: new DisposableStore() };
		this.pending.set(String(request.delegate), pending);
		pending.store.add(token.onCancellationRequested(() => this.abandon(pending, new CancellationError())));
		pending.store.add(disposableTimeout(() => this.abandon(pending, new Error(`The macOS SSO extension did not respond within ${requestTimeoutMs}ms.`)), requestTimeoutMs));
		runtime.withAutoreleasePool(() => runtime.call(request.controller, 'performRequests'));
		return pending.result.p;
	}

	private createDelegateClass(): bigint {
		const runtime = this.runtime;
		const koffi = runtime.koffi;
		const cls = runtime.allocateClassPair(runtime.cls('NSObject'), `VSCodeBrowserWebSsoDelegate_${generateUuid().replace(/-/g, '')}`, 0);
		if (!cls) {
			throw new Error('Unable to create the authorization delegate class.');
		}
		const completionType = koffi.pointer(koffi.proto(null, 'void', ['void *', 'void *', 'void *', 'void *']));
		const anchorType = koffi.pointer(koffi.proto(null, 'void *', ['void *', 'void *', 'void *']));
		const methods: [string, bigint, string][] = [
			['authorizationController:didCompleteWithAuthorization:', koffi.register((self: Id, _cmd: Id, _controller: Id, authorization: Id) => this.onNativeCompletion(self, () => this.readAuthorization(authorization)), completionType), 'v@:@@'],
			['authorizationController:didCompleteWithError:', koffi.register((self: Id, _cmd: Id, _controller: Id, error: Id) => this.onNativeCompletion(self, () => ({ error: this.describeError(error) })), completionType), 'v@:@@'],
			['presentationAnchorForAuthorizationController:', koffi.register(() => this.presentationAnchor(), anchorType), '@@:@'],
		];
		for (const [selector, implementation, types] of methods) {
			if (!runtime.addMethod(cls, runtime.sel(selector), implementation, types)) {
				throw new Error(`Unable to add ${selector} to the authorization delegate class.`);
			}
		}
		for (const name of ['ASAuthorizationControllerDelegate', 'ASAuthorizationControllerPresentationContextProviding']) {
			const protocol = runtime.getProtocol(name);
			if (protocol) {
				runtime.addProtocol(cls, protocol);
			}
		}
		runtime.registerClassPair(cls);
		return cls;
	}

	private onNativeCompletion(self: Id, read: () => Omit<ICompletion, 'delegate'>): void {
		let completion: ICompletion;
		try {
			completion = { delegate: String(self), ...this.runtime.withAutoreleasePool(read) };
		} catch (error) {
			completion = { delegate: String(self), error: `Unable to read the SSO extension result: ${toErrorMessage(error)}` };
		}
		this.completions.port1.postMessage(completion);
	}

	private readAuthorization(authorization: Id): Omit<ICompletion, 'delegate'> {
		const runtime = this.runtime;
		const credential = runtime.object(authorization, 'credential');
		if (!runtime.responds(credential, 'authenticatedResponse')) {
			return { error: `The SSO extension returned an unexpected credential (${runtime.className(credential)}).` };
		}
		const response = runtime.object(credential, 'authenticatedResponse');
		if (!response) {
			return { error: 'The SSO extension returned no HTTP response.' };
		}
		const header = (name: string) => runtime.utf8(runtime.object1(response, 'valueForHTTPHeaderField:', runtime.string(name)));
		const status = brokerStatusHeaders.map(name => [name, header(name)]).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}=${value}`).join(', ');
		return { response: { statusCode: runtime.integer(response, 'statusCode'), status, ssoCookies: header('sso_cookies') } };
	}

	private describeError(error: Id, depth = 0): string {
		const runtime = this.runtime;
		if (!error) {
			return 'unknown error';
		}
		const userInfo = runtime.object(error, 'userInfo');
		const lookup = (key: string) => runtime.object1(userInfo, 'objectForKey:', runtime.string(key));
		const details = msalErrorKeys.map(key => [key, runtime.describe(lookup(key))]).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`);
		let text = `${runtime.utf8(runtime.object(error, 'domain'))} ${runtime.integer(error, 'code')}: ${runtime.utf8(runtime.object(error, 'localizedDescription'))}`;
		if (details.length) {
			text += ` (${details.join(', ')})`;
		}
		const underlying = lookup('NSUnderlyingError');
		if (underlying && depth < 3 && runtime.responds(underlying, 'domain')) {
			text += `; underlying ${this.describeError(underlying, depth + 1)}`;
		}
		return text;
	}

	private presentationAnchor(): Id {
		const runtime = this.runtime;
		this.logService.info('[BrowserWebSso] The macOS SSO extension requested a presentation window.');
		const app = runtime.object(runtime.cls('NSApplication'), 'sharedApplication');
		return runtime.object(app, 'keyWindow') ?? runtime.object(app, 'mainWindow') ?? runtime.object(runtime.object(app, 'windows'), 'firstObject');
	}

	private onCompletion(completion: ICompletion): void {
		const request = this.pending.get(completion.delegate);
		if (!request) {
			return;
		}
		const durationMs = Date.now() - request.started;
		if (request.result.isSettled) {
			this.logService.info(`[BrowserWebSso] The macOS SSO extension completed after the request ended (${durationMs}ms).`);
			this.finish(request);
		} else if (completion.response) {
			const { statusCode, status, ssoCookies } = completion.response;
			const details = `SSO extension responded in ${durationMs}ms (HTTP ${statusCode}${status ? `, ${status}` : ''}${ssoCookies === undefined ? ', no sso_cookies' : ''})`;
			this.finish(request, { result: getEntraSsoCookieHeaders(ssoCookies ?? '{}'), details });
		} else {
			const canPerform = this.runtime.withAutoreleasePool(() => this.runtime.bool(request.provider, 'canPerformAuthorization'));
			this.finish(request, new Error(`The macOS SSO extension failed after ${durationMs}ms: ${completion.error ?? 'unknown error'} (canPerformAuthorization=${canPerform}).`));
		}
	}

	private abandon(request: IPendingRequest, error: Error): void {
		if (request.result.isSettled) {
			return;
		}
		void request.result.error(error);
		request.store.dispose();
		// The controller still owns the request. Cancel it if supported and release it when it completes.
		if (this.runtime.responds(request.controller, 'cancel')) {
			this.runtime.withAutoreleasePool(() => this.runtime.call(request.controller, 'cancel'));
		}
	}

	private finish(request: IPendingRequest, value?: IPlatformWebSsoOutcome | Error): void {
		this.pending.delete(String(request.delegate));
		request.store.dispose();
		if (value instanceof Error) {
			void request.result.error(value);
		} else if (value) {
			void request.result.complete(value);
		}
		this.runtime.release(request.controller);
		this.runtime.release(request.delegate);
		this.runtime.release(request.provider);
	}

	/** Describes the process identity that the SSO extension checks, for diagnostics. */
	private describeProcess(): string {
		const runtime = this.runtime;
		const koffi = runtime.koffi;
		return runtime.withAutoreleasePool(() => {
			const parts = [
				`bundleId=${runtime.utf8(runtime.object(runtime.object(runtime.cls('NSBundle'), 'mainBundle'), 'bundleIdentifier')) ?? 'none'}`,
				`macOS=${runtime.utf8(runtime.object(runtime.object(runtime.cls('NSProcessInfo'), 'processInfo'), 'operatingSystemVersionString')) ?? 'unknown'}`,
			];
			try {
				const security = koffi.load('/System/Library/Frameworks/Security.framework/Security');
				const coreFoundation = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
				const copySelf = security.func('SecCodeCopySelf', 'int32_t', ['uint32_t', koffi.out(koffi.pointer('void *'))]);
				const copySigningInformation = security.func('SecCodeCopySigningInformation', 'int32_t', ['void *', 'uint32_t', koffi.out(koffi.pointer('void *'))]);
				const release = coreFoundation.func('CFRelease', 'void', ['void *']);
				const code: Id[] = [null];
				const information: Id[] = [null];
				const copyStatus = copySelf(0, code);
				// kSecCSSigningInformation
				const informationStatus = code[0] ? copySigningInformation(code[0], 1 << 1, information) : copyStatus;
				if (informationStatus === 0 && information[0]) {
					const lookup = (key: string) => runtime.utf8(runtime.object1(information[0], 'objectForKey:', runtime.string(key)));
					parts.push(`teamId=${lookup('teamid') ?? 'none'}`, `signingId=${lookup('identifier') ?? 'none'}`);
				} else {
					parts.push(`signingInformation=OSStatus ${informationStatus}`);
				}
				for (const value of [information[0], code[0]]) {
					if (value) {
						release(value);
					}
				}
			} catch (error) {
				parts.push(`signingInformation=${toErrorMessage(error)}`);
			}
			return parts.join(', ');
		});
	}
}

function isCompletion(value: unknown): value is ICompletion {
	return isObject(value) && typeof (value as Partial<ICompletion>).delegate === 'string';
}
