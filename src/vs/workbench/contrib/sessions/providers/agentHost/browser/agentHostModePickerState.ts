/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isString } from '../../../../../../base/common/types.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { getSessionModeProperty, type ISessionConfigProperty } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import type { ResolveSessionConfigResult, SessionConfigSchema } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';

export function getModePickerProperty(schema: SessionConfigSchema | undefined): ISessionConfigProperty | undefined {
	const semantic = getSessionModeProperty(schema);
	if (semantic) {
		return semantic;
	}
	const native = schema?.properties[SessionConfigKey.AcpMode];
	return native?.type === 'string' && native.enum?.length && native.enum.every(isString)
		? { key: SessionConfigKey.AcpMode, schema: native } : undefined;
}

export function getModePickerState(config: ResolveSessionConfigResult | undefined) {
	const property = getModePickerProperty(config?.schema);
	if (!property || !config) {
		return undefined;
	}
	const { key, schema } = property;
	const items = (schema.enum ?? []).map((value, index) => ({
		value: String(value),
		label: schema.enumLabels?.[index] ?? String(value),
		description: schema.enumDescriptions?.[index],
	}));
	const configured = config.values[key] ?? schema.default;
	const current = items.find(item => item.value === configured)?.value ?? items[0]?.value;
	return { key, schema, items, current };
}
