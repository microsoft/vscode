/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#include "browserWebSso.h"

#if !defined(_WIN32) && !defined(__APPLE__)
namespace browser_web_sso {
void InitPlatform(Napi::Env, Napi::Object) {}
} // namespace browser_web_sso
#endif

Napi::Object Init(Napi::Env env, Napi::Object exports) {
	browser_web_sso::InitPlatform(env, exports);
	return exports;
}

NODE_API_MODULE(NODE_GYP_MODULE_NAME, Init)
