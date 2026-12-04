/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#pragma once

#include <napi.h>

namespace browser_web_sso {

// Adds the operating system's web sign-in functions to the module exports. Implemented once per
// supported platform; other platforms export nothing.
void InitPlatform(Napi::Env env, Napi::Object exports);

} // namespace browser_web_sso
