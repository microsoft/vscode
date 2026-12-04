/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Reads Microsoft Entra proof-of-possession cookies from the Windows web account manager,
// like Chromium's chrome/browser/enterprise/platform_auth/cloud_ap_provider_win.cc.

#include "../browserWebSso.h"

#include <windows.h>
#include <objbase.h>
#include <proofofpossessioncookieinfo.h>
#include <wrl/client.h>

#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace browser_web_sso {

namespace {

// CLSID_ProofOfPossessionCookieInfoManager from proofofpossessioncookieinfo.h.
constexpr CLSID kClsidProofOfPossessionCookieInfoManager = {
	0xA9927F85,
	0xA304,
	0x4390,
	{0x8B, 0x23, 0xA7, 0x5F, 0x1C, 0x66, 0x86, 0x00}};

struct Cookie {
	std::u16string name;
	std::u16string data;
};

struct CookieResult {
	const char *stage = "CoInitializeEx";
	HRESULT hresult = S_OK;
	std::vector<Cookie> cookies;
};

std::u16string ToU16String(LPCWSTR value) {
	return value ? std::u16string(reinterpret_cast<const char16_t *>(value)) : std::u16string();
}

// Must run on a thread in a single-threaded COM apartment, as Chromium does.
void ReadCookies(const std::u16string &uri, CookieResult &result) {
	Microsoft::WRL::ComPtr<IProofOfPossessionCookieInfoManager> manager;
	result.stage = "CoCreateInstance";
	result.hresult = ::CoCreateInstance(kClsidProofOfPossessionCookieInfoManager, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&manager));
	if (FAILED(result.hresult)) {
		return;
	}

	DWORD count = 0;
	ProofOfPossessionCookieInfo *info = nullptr;
	result.stage = "GetCookieInfoForUri";
	result.hresult = manager->GetCookieInfoForUri(reinterpret_cast<LPCWSTR>(uri.c_str()), &count, &info);
	if (FAILED(result.hresult) || !info) {
		return;
	}
	for (DWORD i = 0; i < count; i++) {
		if (info[i].name && info[i].data) {
			result.cookies.push_back({ToU16String(info[i].name), ToU16String(info[i].data)});
		}
	}
	FreeProofOfPossessionCookieInfoArray(info, count);
}

class ProofOfPossessionCookiesWorker : public Napi::AsyncWorker {
public:
	ProofOfPossessionCookiesWorker(Napi::Env env, std::u16string uri)
		: Napi::AsyncWorker(env), deferred_(Napi::Promise::Deferred::New(env)), uri_(std::move(uri)) {}

	Napi::Promise Promise() { return deferred_.Promise(); }

protected:
	void Execute() override {
		// Thread pool threads may already belong to another COM apartment, so use a dedicated
		// thread that initializes a single-threaded apartment, like Chromium's COM STA task runner.
		std::thread thread([this]() {
			result_.stage = "CoInitializeEx";
			result_.hresult = ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
			if (FAILED(result_.hresult)) {
				return;
			}
			ReadCookies(uri_, result_);
			::CoUninitialize();
		});
		thread.join();
	}

	void OnOK() override {
		Napi::Env env = Env();
		Napi::Object result = Napi::Object::New(env);
		result.Set("stage", Napi::String::New(env, result_.stage));
		result.Set("hresult", Napi::Number::New(env, static_cast<int32_t>(result_.hresult)));
		Napi::Array cookies = Napi::Array::New(env, result_.cookies.size());
		for (size_t i = 0; i < result_.cookies.size(); i++) {
			Napi::Object cookie = Napi::Object::New(env);
			cookie.Set("name", Napi::String::New(env, result_.cookies[i].name));
			cookie.Set("data", Napi::String::New(env, result_.cookies[i].data));
			cookies.Set(static_cast<uint32_t>(i), cookie);
		}
		result.Set("cookies", cookies);
		deferred_.Resolve(result);
	}

	void OnError(const Napi::Error &error) override {
		deferred_.Reject(error.Value());
	}

private:
	Napi::Promise::Deferred deferred_;
	std::u16string uri_;
	CookieResult result_;
};

Napi::Value GetProofOfPossessionCookies(const Napi::CallbackInfo &info) {
	Napi::Env env = info.Env();
	if (info.Length() < 1 || !info[0].IsString()) {
		Napi::TypeError::New(env, "Expected a URI string.").ThrowAsJavaScriptException();
		return env.Undefined();
	}
	auto *worker = new ProofOfPossessionCookiesWorker(env, info[0].As<Napi::String>().Utf16Value());
	Napi::Promise promise = worker->Promise();
	worker->Queue();
	return promise;
}

} // namespace

void InitPlatform(Napi::Env env, Napi::Object exports) {
	exports.Set("getProofOfPossessionCookies", Napi::Function::New(env, GetProofOfPossessionCookies, "getProofOfPossessionCookies"));
}

} // namespace browser_web_sso
