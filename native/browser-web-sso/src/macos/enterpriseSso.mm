/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Requests single sign-on credentials from an Enterprise SSO extension through AuthenticationServices,
// like Chromium's ExtensibleEnterpriseSSOProvider, and reads the MDM payload that configures it.
// Compiled with ARC. AuthenticationServices requests and their delegate callbacks run on the main
// thread, which is the JavaScript thread of the Electron main process. The `canPerformAuthorization`
// capability check can block, so like Chromium it runs on a background queue first.

#include "../browserWebSso.h"

#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>

#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace browser_web_sso {

namespace {

using StringPairs = std::vector<std::pair<std::string, std::string>>;

struct SsoError {
	std::string domain;
	int64_t code = 0;
	std::string description;
	StringPairs userInfo;
	std::unique_ptr<SsoError> underlying;
};

struct SsoCompletion {
	bool hasResponse = false;
	int64_t statusCode = 0;
	StringPairs headers;
	std::unique_ptr<SsoError> error;
	bool canPerformAuthorization = false;
	bool presentationRequested = false;
};

std::string ToString(NSString *value) {
	const char *utf8 = value.UTF8String;
	return utf8 ? std::string(utf8) : std::string();
}

std::unique_ptr<SsoError> ReadError(NSError *error, int depth) {
	auto result = std::make_unique<SsoError>();
	result->domain = ToString(error.domain);
	result->code = error.code;
	result->description = ToString(error.localizedDescription);
	for (id key in error.userInfo) {
		id value = error.userInfo[key];
		if ([key isKindOfClass:NSString.class] && ([value isKindOfClass:NSString.class] || [value isKindOfClass:NSNumber.class])) {
			result->userInfo.emplace_back(ToString(key), ToString([value description]));
		}
	}
	id underlying = error.userInfo[NSUnderlyingErrorKey];
	if (depth < 3 && [underlying isKindOfClass:NSError.class]) {
		result->underlying = ReadError(underlying, depth + 1);
	}
	return result;
}

Napi::Object ToObject(Napi::Env env, const StringPairs &pairs) {
	Napi::Object object = Napi::Object::New(env);
	for (const auto &[name, value] : pairs) {
		object.Set(name, value);
	}
	return object;
}

Napi::Object ToObject(Napi::Env env, const SsoError &error) {
	Napi::Object object = Napi::Object::New(env);
	object.Set("domain", error.domain);
	object.Set("code", Napi::Number::New(env, static_cast<double>(error.code)));
	object.Set("description", error.description);
	object.Set("userInfo", ToObject(env, error.userInfo));
	if (error.underlying) {
		object.Set("underlying", ToObject(env, *error.underlying));
	}
	return object;
}

void CallCompletion(Napi::Env env, Napi::Function callback, std::nullptr_t *, SsoCompletion *data) {
	std::unique_ptr<SsoCompletion> completion(data);
	if (!env || !callback) {
		return;
	}
	Napi::Object result = Napi::Object::New(env);
	if (completion->hasResponse) {
		Napi::Object response = Napi::Object::New(env);
		response.Set("statusCode", Napi::Number::New(env, static_cast<double>(completion->statusCode)));
		response.Set("headers", ToObject(env, completion->headers));
		result.Set("response", response);
	}
	if (completion->error) {
		result.Set("error", ToObject(env, *completion->error));
	}
	result.Set("canPerformAuthorization", Napi::Boolean::New(env, completion->canPerformAuthorization));
	result.Set("presentationRequested", Napi::Boolean::New(env, completion->presentationRequested));
	callback.Call({result});
}

using CompletionFunction = Napi::TypedThreadSafeFunction<std::nullptr_t, SsoCompletion, CallCompletion>;

} // namespace

} // namespace browser_web_sso

@interface VSCodeBrowserWebSsoDelegate : NSObject <ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding>
@end

@implementation VSCodeBrowserWebSsoDelegate {
	// Set on the main thread once the capability check passed.
	ASAuthorizationController *_controller;
	browser_web_sso::CompletionFunction _completion;
	BOOL _completed;
	BOOL _presentationRequested;
}

// Delegates that are waiting for their controller. The controller only holds its delegate weakly.
+ (NSMutableSet<VSCodeBrowserWebSsoDelegate *> *)pending {
	static NSMutableSet<VSCodeBrowserWebSsoDelegate *> *pending = [NSMutableSet set];
	return pending;
}

- (instancetype)initWithCompletion:(browser_web_sso::CompletionFunction)completion {
	if ((self = [super init])) {
		_completion = completion;
	}
	return self;
}

- (void)startWithIdentityProviderURL:(NSURL *)url operation:(NSString *)operation authorizationOptions:(NSArray<NSURLQueryItem *> *)authorizationOptions {
	[VSCodeBrowserWebSsoDelegate.pending addObject:self];
	dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
		@autoreleasepool {
			ASAuthorizationSingleSignOnProvider *provider = [ASAuthorizationSingleSignOnProvider authorizationProviderWithIdentityProviderURL:url];
			BOOL canPerformAuthorization = provider.canPerformAuthorization;
			dispatch_async(dispatch_get_main_queue(), ^{
				[self performRequestWithProvider:canPerformAuthorization ? provider : nil operation:operation authorizationOptions:authorizationOptions];
			});
		}
	});
}

- (void)performRequestWithProvider:(ASAuthorizationSingleSignOnProvider *)provider operation:(NSString *)operation authorizationOptions:(NSArray<NSURLQueryItem *> *)authorizationOptions {
	// Cancelled while the capability check ran.
	if (_completed) {
		return;
	}
	if (!provider) {
		[self complete:new browser_web_sso::SsoCompletion()];
		return;
	}
	ASAuthorizationSingleSignOnRequest *request = [provider createRequest];
	request.requestedOperation = operation;
	request.userInterfaceEnabled = NO;
	request.authorizationOptions = authorizationOptions;
	_controller = [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[request]];
	_controller.delegate = self;
	_controller.presentationContextProvider = self;
	[_controller performRequests];
}

- (void)cancel {
	if (_completed) {
		return;
	}
	if (_controller) {
		if (@available(macOS 13.0, *)) {
			[_controller cancel];
			return;
		}
	}
	// Before the capability check returns, or before macOS 13, the request can't be cancelled, so abandon it;
	// `_completed` makes a late check result or delegate callback a no-op.
	_completed = YES;
	_completion.Release();
	[VSCodeBrowserWebSsoDelegate.pending removeObject:self];
}

- (void)complete:(browser_web_sso::SsoCompletion *)data {
	std::unique_ptr<browser_web_sso::SsoCompletion> completion(data);
	if (_completed) {
		return;
	}
	_completed = YES;
	// Only requests that passed the capability check have a controller.
	completion->canPerformAuthorization = _controller != nil;
	completion->presentationRequested = _presentationRequested;
	// Continue through the event loop so promise reactions run in a JavaScript callback scope.
	if (_completion.NonBlockingCall(completion.get()) == napi_ok) {
		completion.release();
	}
	_completion.Release();
	[VSCodeBrowserWebSsoDelegate.pending removeObject:self];
}

- (void)authorizationController:(ASAuthorizationController *)controller didCompleteWithAuthorization:(ASAuthorization *)authorization {
	auto completion = std::make_unique<browser_web_sso::SsoCompletion>();
	id credential = authorization.credential;
	NSHTTPURLResponse *response = [credential isKindOfClass:ASAuthorizationSingleSignOnCredential.class] ? ((ASAuthorizationSingleSignOnCredential *)credential).authenticatedResponse : nil;
	if (response) {
		completion->hasResponse = true;
		completion->statusCode = response.statusCode;
		browser_web_sso::StringPairs *headers = &completion->headers;
		[response.allHeaderFields enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *) {
			if ([key isKindOfClass:NSString.class] && [value isKindOfClass:NSString.class]) {
				headers->emplace_back(browser_web_sso::ToString(key), browser_web_sso::ToString(value));
			}
		}];
	} else {
		completion->error = std::make_unique<browser_web_sso::SsoError>();
		completion->error->domain = "VSCodeBrowserWebSso";
		completion->error->description = std::string("The SSO extension returned no HTTP response (credential ") + browser_web_sso::ToString(NSStringFromClass([credential class])) + ").";
	}
	[self complete:completion.release()];
}

- (void)authorizationController:(ASAuthorizationController *)controller didCompleteWithError:(NSError *)error {
	auto completion = std::make_unique<browser_web_sso::SsoCompletion>();
	completion->error = browser_web_sso::ReadError(error, 0);
	[self complete:completion.release()];
}

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(ASAuthorizationController *)controller {
	_presentationRequested = YES;
	NSApplication *app = NSApplication.sharedApplication;
	return app.keyWindow ?: app.mainWindow ?: app.windows.firstObject;
}

@end

namespace browser_web_sso {

namespace {

struct RequestHandle {
	VSCodeBrowserWebSsoDelegate *delegate;
};

id CopyPreference(NSString *key) {
	return CFBridgingRelease(CFPreferencesCopyAppValue((__bridge CFStringRef)key, CFSTR("com.apple.extensiblesso")));
}

Napi::Value ReadExtensibleSsoConfiguration(const Napi::CallbackInfo &info) {
	Napi::Env env = info.Env();
	@autoreleasepool {
		Napi::Object result = Napi::Object::New(env);
		for (NSString *key in @[@"ExtensionIdentifier", @"TeamIdentifier"]) {
			id value = CopyPreference(key);
			if ([value isKindOfClass:NSString.class]) {
				NSString *name = [key isEqualToString:@"ExtensionIdentifier"] ? @"extensionIdentifier" : @"teamIdentifier";
				result.Set(ToString(name), ToString(value));
			}
		}
		Napi::Array urls = Napi::Array::New(env);
		id value = CopyPreference(@"URLs");
		if ([value isKindOfClass:NSArray.class]) {
			for (id url in (NSArray *)value) {
				if ([url isKindOfClass:NSString.class]) {
					urls.Set(urls.Length(), ToString(url));
				}
			}
		}
		result.Set("urls", urls);
		return result;
	}
}

Napi::Value DescribeProcess(const Napi::CallbackInfo &info) {
	Napi::Env env = info.Env();
	@autoreleasepool {
		Napi::Object result = Napi::Object::New(env);
		NSString *bundleIdentifier = NSBundle.mainBundle.bundleIdentifier;
		if (bundleIdentifier) {
			result.Set("bundleIdentifier", ToString(bundleIdentifier));
		}
		result.Set("operatingSystemVersion", ToString(NSProcessInfo.processInfo.operatingSystemVersionString));

		SecCodeRef code = nullptr;
		CFDictionaryRef information = nullptr;
		OSStatus status = SecCodeCopySelf(kSecCSDefaultFlags, &code);
		if (status == errSecSuccess) {
			status = SecCodeCopySigningInformation(code, kSecCSSigningInformation, &information);
		}
		result.Set("signingStatus", Napi::Number::New(env, status));
		if (status == errSecSuccess && information) {
			NSDictionary *signing = (__bridge NSDictionary *)information;
			id teamIdentifier = signing[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
			id signingIdentifier = signing[(__bridge NSString *)kSecCodeInfoIdentifier];
			if ([teamIdentifier isKindOfClass:NSString.class]) {
				result.Set("teamIdentifier", ToString(teamIdentifier));
			}
			if ([signingIdentifier isKindOfClass:NSString.class]) {
				result.Set("signingIdentifier", ToString(signingIdentifier));
			}
		}
		if (information) {
			CFRelease(information);
		}
		if (code) {
			CFRelease(code);
		}
		return result;
	}
}

Napi::Value CancelRequest(const Napi::CallbackInfo &info) {
	auto *handle = static_cast<RequestHandle *>(info.Data());
	@autoreleasepool {
		[handle->delegate cancel];
	}
	return info.Env().Undefined();
}

Napi::Value PerformSingleSignOnRequest(const Napi::CallbackInfo &info) {
	Napi::Env env = info.Env();
	if (info.Length() < 2 || !info[0].IsObject() || !info[1].IsFunction()) {
		Napi::TypeError::New(env, "Expected request options and a completion callback.").ThrowAsJavaScriptException();
		return env.Undefined();
	}
	if (!NSThread.isMainThread) {
		Napi::Error::New(env, "Single sign-on requests must start on the main thread.").ThrowAsJavaScriptException();
		return env.Undefined();
	}
	Napi::Object options = info[0].As<Napi::Object>();
	Napi::Value url = options.Get("url");
	Napi::Value operation = options.Get("operation");
	Napi::Value parameters = options.Get("authorizationOptions");
	if (!url.IsString() || !operation.IsString() || !parameters.IsArray()) {
		Napi::TypeError::New(env, "Expected url, operation and authorizationOptions.").ThrowAsJavaScriptException();
		return env.Undefined();
	}
	@autoreleasepool {
		NSMutableArray<NSURLQueryItem *> *queryItems = [NSMutableArray array];
		Napi::Array entries = parameters.As<Napi::Array>();
		for (uint32_t i = 0; i < entries.Length(); i++) {
			Napi::Value entry = entries.Get(i);
			Napi::Value name = entry.IsArray() ? entry.As<Napi::Array>().Get(0u) : env.Undefined();
			Napi::Value value = entry.IsArray() ? entry.As<Napi::Array>().Get(1u) : env.Undefined();
			if (!name.IsString() || !value.IsString()) {
				Napi::TypeError::New(env, "Expected authorizationOptions to contain [name, value] string pairs.").ThrowAsJavaScriptException();
				return env.Undefined();
			}
			[queryItems addObject:[NSURLQueryItem queryItemWithName:@(name.As<Napi::String>().Utf8Value().c_str()) value:@(value.As<Napi::String>().Utf8Value().c_str())]];
		}

		NSURL *identityProviderUrl = [NSURL URLWithString:@(url.As<Napi::String>().Utf8Value().c_str())];
		if (!identityProviderUrl) {
			Napi::TypeError::New(env, "Expected a valid identity provider URL.").ThrowAsJavaScriptException();
			return env.Undefined();
		}

		CompletionFunction completion = CompletionFunction::New(env, info[1].As<Napi::Function>(), "browserWebSsoCompletion", 0, 1);
		// A pending request must not keep the process alive.
		completion.Unref(env);
		VSCodeBrowserWebSsoDelegate *delegate = [[VSCodeBrowserWebSsoDelegate alloc] initWithCompletion:completion];

		auto *handle = new RequestHandle{delegate};
		Napi::Function cancel = Napi::Function::New(env, CancelRequest, "cancel", handle);
		cancel.AddFinalizer([](Napi::Env, RequestHandle *data) { delete data; }, handle);
		Napi::Object result = Napi::Object::New(env);
		result.Set("cancel", cancel);
		[delegate startWithIdentityProviderURL:identityProviderUrl operation:@(operation.As<Napi::String>().Utf8Value().c_str()) authorizationOptions:queryItems];
		return result;
	}
}

} // namespace

void InitPlatform(Napi::Env env, Napi::Object exports) {
	exports.Set("readExtensibleSsoConfiguration", Napi::Function::New(env, ReadExtensibleSsoConfiguration, "readExtensibleSsoConfiguration"));
	exports.Set("describeProcess", Napi::Function::New(env, DescribeProcess, "describeProcess"));
	exports.Set("performSingleSignOnRequest", Napi::Function::New(env, PerformSingleSignOnRequest, "performSingleSignOnRequest"));
}

} // namespace browser_web_sso
