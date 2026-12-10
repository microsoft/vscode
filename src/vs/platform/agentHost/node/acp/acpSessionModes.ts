/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import type { IAcpModeHint } from '../../common/agentHostSchema.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { ResolveSessionConfigResult } from '../../common/state/protocol/commands.js';
import type { IAcpSessionMode, IAcpSessionSetup } from './acpProtocol.js';

export interface IAcpModes {
	readonly choices: readonly IAcpSessionMode[];
	readonly current?: string;
	/** Absent for the legacy session/set_mode protocol. */
	readonly configId?: string;
}

export function readAcpModes(setup: IAcpSessionSetup | null | undefined): IAcpModes | undefined {
	const option = setup?.configOptions?.find(option => option.category === 'mode' && option.type === 'select');
	if (option) {
		const choices = (option.options ?? []).flatMap(entry => hasKey(entry, { options: true }) ? entry.options : [entry])
			.map(choice => ({ id: choice.value, name: choice.name }));
		return { choices: uniqueChoices(choices), current: typeof option.currentValue === 'string' ? option.currentValue : undefined, configId: option.id };
	}
	if (setup?.modes) {
		return { choices: uniqueChoices(setup.modes.availableModes), current: setup.modes.currentModeId };
	}
	return undefined;
}

function uniqueChoices(choices: readonly IAcpSessionMode[]): IAcpSessionMode[] {
	const seen = new Set<string>();
	return choices.filter(choice => {
		if (!choice.id || !choice.name || seen.has(choice.id)) {
			return false;
		}
		seen.add(choice.id);
		return true;
	});
}

/** Only explicitly mapped, one-to-one semantics may use the shared VS Code mode key. */
function roleMapping(choices: readonly IAcpSessionMode[], hints: readonly IAcpModeHint[]): Map<string, string> | undefined {
	const roles = new Map<string, string>();
	for (const choice of choices) {
		const role = hints.find(hint => hint.id === choice.id)?.role;
		if (!role || roles.has(role)) {
			return undefined;
		}
		roles.set(role, choice.id);
	}
	return roles.has('interactive') ? roles : undefined;
}

export function selectedAcpMode(config: Readonly<Record<string, unknown>> | undefined, hints: readonly IAcpModeHint[]): string | undefined {
	const native = config?.[SessionConfigKey.AcpMode];
	if (typeof native === 'string') {
		return native;
	}
	const role = config?.[SessionConfigKey.Mode];
	return role === undefined ? undefined : hints.find(hint => hint.role === role)?.id;
}

export function acpModeConfig(modes: IAcpModes | undefined, hints: readonly IAcpModeHint[], base?: ResolveSessionConfigResult): ResolveSessionConfigResult {
	const properties = { ...base?.schema.properties };
	const values = { ...base?.values };
	delete properties[SessionConfigKey.AcpMode];
	delete properties[SessionConfigKey.Mode];
	delete values[SessionConfigKey.AcpMode];
	delete values[SessionConfigKey.Mode];
	if (modes?.choices.length && modes.choices.some(choice => choice.id === modes.current)) {
		const roles = roleMapping(modes.choices, hints);
		const key = roles ? SessionConfigKey.Mode : SessionConfigKey.AcpMode;
		const ids = roles ? [...roles.keys()] : modes.choices.map(mode => mode.id);
		const current = modes.choices.findIndex(mode => mode.id === modes.current);
		properties[key] = {
			type: 'string', title: localize('acp.mode', "Mode"), enum: ids, enumLabels: modes.choices.map(mode => mode.name),
			chatMutable: true, sessionMutable: true, ...(current >= 0 ? { default: ids[current] } : {}),
		};
		if (current >= 0) {
			values[key] = ids[current];
		}
	}
	return { schema: { ...base?.schema, type: 'object', properties }, values };
}
