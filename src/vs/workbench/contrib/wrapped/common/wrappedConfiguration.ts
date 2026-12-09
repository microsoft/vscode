/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';

export const wrappedEnabledSetting = 'workbench.wrapped.enabled';
export const WrappedEnabled = ContextKeyExpr.has(`config.${wrappedEnabledSetting}`);

export function isWrappedEnabled(configurationService: IConfigurationService): boolean {
	return !!configurationService.getValue<boolean>(wrappedEnabledSetting);
}
