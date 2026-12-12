/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

const native = require('./build/Release/vscode-browser-web-sso.node');

// Assign each export by name so that ESM named imports work.
exports.getProofOfPossessionCookies = native.getProofOfPossessionCookies;
exports.readExtensibleSsoConfiguration = native.readExtensibleSsoConfiguration;
exports.describeProcess = native.describeProcess;
exports.performSingleSignOnRequest = native.performSingleSignOnRequest;
