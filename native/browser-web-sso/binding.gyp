# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.
{
	"targets": [
		{
			"target_name": "vscode-browser-web-sso",
			"sources": [
				"src/main.cc"
			],
			"include_dirs": [
				"<!(node -p \"require('node-addon-api').include_dir\")"
			],
			"defines": [
				"NAPI_VERSION=8",
				"NAPI_DISABLE_CPP_EXCEPTIONS",
				"NODE_ADDON_API_DISABLE_DEPRECATED"
			],
			"conditions": [
				["OS=='mac'", {
					"sources": [
						"src/macos/enterpriseSso.mm"
					],
					"link_settings": {
						"libraries": [
							"$(SDKROOT)/System/Library/Frameworks/AppKit.framework",
							"$(SDKROOT)/System/Library/Frameworks/AuthenticationServices.framework",
							"$(SDKROOT)/System/Library/Frameworks/CoreFoundation.framework",
							"$(SDKROOT)/System/Library/Frameworks/Foundation.framework",
							"$(SDKROOT)/System/Library/Frameworks/Security.framework"
						]
					},
					"xcode_settings": {
						"CLANG_CXX_LANGUAGE_STANDARD": "c++20",
						"CLANG_ENABLE_OBJC_ARC": "YES",
						"MACOSX_DEPLOYMENT_TARGET": "12.0",
						"OTHER_CFLAGS": [
							"-fstack-protector-strong"
						]
					}
				}],
				["OS=='mac' and target_arch=='arm64'", {
					"xcode_settings": {
						"ARCHS": ["arm64"]
					}
				}],
				["OS=='win'", {
					"sources": [
						"src/windows/proofOfPossessionCookies.cc"
					],
					"libraries": [
						"-lole32.lib"
					],
					"msvs_configuration_attributes": {
						"SpectreMitigation": "Spectre"
					},
					"msvs_settings": {
						"VCCLCompilerTool": {
							"AdditionalOptions": [
								"/std:c++20",
								"/guard:cf",
								"/W3",
								"/we4146",
								"/we4244",
								"/we4267",
								"/sdl",
								"/ZH:SHA_256"
							]
						},
						"VCLinkerTool": {
							"AdditionalOptions": [
								"/DYNAMICBASE",
								"/guard:cf"
							]
						}
					}
				}],
				["OS=='linux'", {
					"cflags_cc": [
						"-std=c++20",
						"-fstack-protector-strong"
					]
				}]
			]
		}
	]
}
