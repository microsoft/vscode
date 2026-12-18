/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vObj, vString } from '../../../base/common/validation.js';

export { agentHostRestartCapability, sandboxRequirementsCapability, supportsAgentHostRestart, supportsSandboxRequirements } from './meta/agentSandboxRequirements.js';

/** Lists the host's command-sandbox dependencies. Changes nothing on the host. */
export const CheckSandboxRequirementsExtensionMethod = 'vscode/checkSandboxRequirements';
/** Runs the host's command sandbox for real to check its dependencies. */
export const VerifySandboxRequirementsExtensionMethod = 'vscode/verifySandboxRequirements';
/** Restarts the agent host: it shuts down and its launcher starts it again. */
export const RestartAgentHostExtensionMethod = 'vscode/restartAgentHost';
export const sandboxRequirementsParamsValidator = vObj({ provider: vString() });
