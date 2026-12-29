/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { Disposable } from '../../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../../../platform/opener/browser/link.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../../../common/editor.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../../../common/languageModels.js';
import { IAgentModelPreferences, resolveAgentModelPreferences } from '../../../../common/promptSyntax/languageProviders/promptModelResolver.js';
import { ILanguageModelPickerInput } from '../../../languageModels/languageModelPicker.js';

/** Marks the models that the chat's agent prefers or requires, and says who chose them when it requires them. */
export function getAgentModelPickerInput(
	preferences: IAgentModelPreferences | undefined,
	instantiationService: IInstantiationService,
): Pick<ILanguageModelPickerInput, 'getModelBadges' | 'listsEveryModel' | 'renderFooter'> {
	if (!preferences) {
		return {};
	}
	const { models: names, required, source } = preferences;
	const badge = { label: required ? localize('chat.modelPicker.agentRequired', "Agent Required") : localize('chat.modelPicker.agentPreferred', "Agent Preferred") };
	let resolved: { readonly among: readonly ILanguageModelChatMetadataAndIdentifier[]; readonly identifiers: ReadonlySet<string> } | undefined;
	return {
		getModelBadges: (model, models) => {
			// Asked for every row of a list, which all share its models.
			if (resolved?.among !== models) {
				resolved = { among: models, identifiers: new Set(resolveAgentModelPreferences(names, models).map(candidate => candidate.identifier)) };
			}
			return resolved.identifiers.has(model.identifier) ? [badge] : [];
		},
		// An agent that requires models has already narrowed the list to the ones it allows.
		listsEveryModel: required,
		renderFooter: required ? (container, hidePicker) => instantiationService.createInstance(RequiredModelsNotice, container, source, hidePicker) : undefined,
	};
}

/** Says below the list which agent its models come from, and opens that agent's definition. */
class RequiredModelsNotice extends Disposable {
	constructor(
		container: HTMLElement,
		source: IAgentModelPreferences['source'],
		hidePicker: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IEditorService editorService: IEditorService,
	) {
		super();
		const notice = dom.append(container, dom.$('.chat-model-picker-agent-notice'));
		if (!source) {
			notice.textContent = localize('chat.modelPicker.agentModels', "Models defined by the current agent");
			return;
		}
		this._register(instantiationService.createInstance(Link, notice, {
			label: localize('chat.modelPicker.agentModelsSource', "Models defined by {0}", source.name),
			href: source.uri.toString(),
		}, {
			opener: () => {
				hidePicker();
				editorService.openEditor({ resource: source.uri, options: { override: DEFAULT_EDITOR_ASSOCIATION.id } }).catch(onUnexpectedError);
			},
		}));
	}
}
