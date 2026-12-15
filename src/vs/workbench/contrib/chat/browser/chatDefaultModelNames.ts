/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ChatConfiguration } from '../common/constants.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../common/languageModels.js';
import { ConfiguredModelNamer, getConfiguredModelDisplayName, getRegisteredLanguageModels } from '../common/modelSelection.js';

let publishedModels: readonly ILanguageModelChatMetadataAndIdentifier[] = [];

/**
 * Lets the `chat.defaultModel` Settings text name the model a configured value selects, rather than
 * repeat the value. The setting's description callbacks run without access to services, so they read
 * the models this keeps, and the Settings editor refreshes whenever those names could change.
 */
export class ChatDefaultModelNames extends Disposable {
	static readonly ID = 'workbench.contrib.chatDefaultModelNames';

	static readonly nameModel: ConfiguredModelNamer = value => getConfiguredModelDisplayName(value, publishedModels);

	private _namesKey = '';

	constructor(
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
	) {
		super();
		this._register(this._languageModelsService.onDidChangeLanguageModels(() => this._update()));
		this._register(toDisposable(() => publishedModels = []));
		this._update();
	}

	private _update(): void {
		publishedModels = getRegisteredLanguageModels(this._languageModelsService);
		// Only what naming reads, so republishing the same models does not refresh Settings.
		const namesKey = publishedModels
			.map(({ metadata }) => [metadata.targetChatSessionType, metadata.id, metadata.family, metadata.version, metadata.name, metadata.autoModelFusion].join('\u0000'))
			.sort()
			.join('\u0001');
		if (namesKey === this._namesKey) {
			return;
		}
		this._namesKey = namesKey;
		Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).notifyConfigurationSchemaUpdated({
			id: 'chatSidebar',
			properties: { [ChatConfiguration.DefaultModel]: {} },
		});
	}
}

registerWorkbenchContribution2(ChatDefaultModelNames.ID, ChatDefaultModelNames, WorkbenchPhase.AfterRestored);
