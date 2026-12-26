/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent, observableFromPromise } from '../../../../base/common/observable.js';
import { win32 } from '../../../../base/common/path.js';
import { resolvePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as JSONExtensions, IJSONContributionRegistry } from '../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IPathService } from '../../../../platform/path/common/pathService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { IWorkbenchContribution } from '../../../common/contributions.js';

const schemaId = 'vscode://schemas/emmet-snippets';

// Markup and stylesheet syntaxes supported by @vscode/emmet-helper.
const syntaxes = ['html', 'xml', 'xsl', 'jsx', 'js', 'pug', 'slim', 'haml', 'vue', 'css', 'sass', 'scss', 'less', 'sss', 'stylus'];
const syntaxSchema: IJSONSchema = {
	type: 'object',
	required: ['snippets'],
	properties: {
		snippets: {
			type: 'object',
			description: localize('emmet.snippets', "Maps Emmet abbreviations to their expansions."),
			additionalProperties: { type: 'string' }
		}
	}
};

const schema: IJSONSchema = {
	type: 'object',
	allowComments: true,
	properties: {
		...Object.fromEntries(syntaxes.map(name => [name, syntaxSchema])),
		variables: {
			type: 'object',
			description: localize('emmet.variables', "Variables available in Emmet snippets."),
			properties: {
				lang: { type: 'string', default: 'en' },
				charset: { type: 'string', default: 'UTF-8' }
			},
			additionalProperties: { type: 'string' }
		}
	},
	additionalProperties: syntaxSchema
};

export class EmmetSnippetsSchema extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.emmetSnippetsSchema';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkspaceContextService workspaceService: IWorkspaceContextService,
		@IPathService pathService: IPathService
	) {
		super();
		const registry = Registry.as<IJSONContributionRegistry>(JSONExtensions.JSONContribution);
		const paths = observableConfigValue<string[]>('emmet.extensionsPath', [], configurationService);
		const folders = observableFromEvent(this, workspaceService.onDidChangeWorkspaceFolders,
			() => workspaceService.getWorkspace().folders.map(folder => folder.uri));
		const home = new Lazy(() => observableFromPromise(pathService.userHome()));

		this._register(autorun(reader => {
			const configuredPaths = paths.read(reader);
			if (!Array.isArray(configuredPaths) || !configuredPaths.length) {
				return;
			}

			const userHome = home.value.read(reader).value;
			if (!userHome) {
				return;
			}

			registry.registerSchema(schemaId, schema, reader.store);
			for (const entry of configuredPaths) {
				const path = typeof entry === 'string' ? entry.trim() : '';
				if (!path) {
					continue;
				}

				let directories: URI[];
				if (path.startsWith('~')) {
					directories = [URI.joinPath(userHome, path.slice(1))];
				} else if (win32.isAbsolute(path)) {
					directories = [resolvePath(userHome, path)];
				} else {
					// Emmet resolves relative paths against every workspace folder.
					directories = folders.read(reader).map(folder => URI.joinPath(folder, path));
				}

				for (const directory of directories) {
					// The JSON language service matches globs against decoded resource URIs.
					const resource = URI.joinPath(directory, 'snippets.json').toString(true);
					const pattern = resource.replace(/[\\*?[\]{}]/g, char => '\\x' + char.charCodeAt(0).toString(16));
					reader.store.add(registry.registerSchemaAssociation(schemaId, pattern));
				}
			}
		}));
	}
}
