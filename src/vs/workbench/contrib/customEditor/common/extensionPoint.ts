/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { coalesce } from '../../../../base/common/arrays.js';
import { TypeFromJsonSchema, IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import * as nls from '../../../../nls.js';
import { IExtensionManifest } from '../../../../platform/extensions/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CustomEditorPriority } from './customEditor.js';
import { Extensions, IExtensionFeatureTableRenderer, IExtensionFeaturesRegistry, IRenderedData, IRowData, ITableData } from '../../../services/extensionManagement/common/extensionFeatures.js';
import { ExtensionsRegistry } from '../../../services/extensions/common/extensionsRegistry.js';
import { languagesExtPoint } from '../../../services/language/common/languageService.js';

const Fields = Object.freeze({
	viewType: 'viewType',
	displayName: 'displayName',
	selector: 'selector',
	priority: 'priority',
	when: 'when',
	maxFileSize: 'maxFileSize',
	accessibilityHelpContent: 'accessibilityHelpContent',
});

const PriorityFields = Object.freeze({
	textEditor: 'textEditor',
	diffEditor: 'diffEditor',
});

const customEditorPrioritySchema = {
	type: 'string',
	enum: [
		CustomEditorPriority.default,
		CustomEditorPriority.option,
		CustomEditorPriority.explicit,
	],
	markdownEnumDescriptions: [
		nls.localize('contributes.priority.default', 'The editor is automatically used when the user opens a resource, provided that no other default custom editors are registered for that resource.'),
		nls.localize('contributes.priority.option', 'The editor is not automatically used when the user opens a resource, but a user can switch to the editor using the `Reopen With` command.'),
		nls.localize('contributes.priority.explicit', 'The editor is not automatically used or opted into by an association from another editor mode. It can still be opened using the `Reopen With` command or an association configured specifically for this editor mode.'),
	],
} as const satisfies IJSONSchema;

const customEditorsContributionSchema = {
	type: 'object',
	required: [
		Fields.viewType,
		Fields.displayName,
		Fields.selector,
	],
	additionalProperties: false,
	properties: {
		[Fields.viewType]: {
			type: 'string',
			markdownDescription: nls.localize('contributes.viewType', 'Identifier for the custom editor. This must be unique across all custom editors, so we recommend including your extension id as part of `viewType`. The `viewType` is used when registering custom editors with `vscode.registerCustomEditorProvider` and in the `onCustomEditor:${id}` [activation event](https://code.visualstudio.com/api/references/activation-events).'),
		},
		[Fields.displayName]: {
			type: 'string',
			description: nls.localize('contributes.displayName', 'Human readable name of the custom editor. This is displayed to users when selecting which editor to use.'),
		},
		[Fields.selector]: {
			type: 'array',
			description: nls.localize('contributes.selector', 'Set of globs that the custom editor is enabled for.'),
			items: {
				type: 'object',
				defaultSnippets: [{
					body: {
						filenamePattern: '$1',
					}
				}],
				additionalProperties: false,
				properties: {
					filenamePattern: {
						type: 'string',
						description: nls.localize('contributes.selector.filenamePattern', 'Glob that the custom editor is enabled for.'),
					},
				}
			}
		},
		[Fields.priority]: {
			markdownDescription: nls.localize('contributes.priority', 'Controls if the custom editor is enabled automatically when the user opens a file or diff editor. This may be overridden by users using the `workbench.editorAssociations` or `workbench.diffEditorAssociations` setting. When omitted, the custom editor defaults to `default` for the normal editor and `explicit` for diff editors, so it is not used for diffs unless it opts in.'),
			anyOf: [
				customEditorPrioritySchema,
				{
					type: 'object',
					required: [PriorityFields.textEditor],
					additionalProperties: false,
					properties: {
						[PriorityFields.textEditor]: {
							...customEditorPrioritySchema,
							markdownDescription: nls.localize('contributes.priority.textEditor', 'Controls if the custom editor is enabled automatically when the user opens a file. `diffEditor` does not inherit this value; when it is not specified it defaults to `explicit`.'),
						},
						[PriorityFields.diffEditor]: {
							...customEditorPrioritySchema,
							markdownDescription: nls.localize('contributes.priority.diffEditor', 'Controls if the custom editor is enabled automatically when the user opens a diff. When not specified this defaults to `explicit`, so the custom editor is not used for diffs unless it opts in.'),
						},
					}
				}
			],
			default: CustomEditorPriority.default
		},
		[Fields.when]: {
			type: 'string',
			markdownDescription: nls.localize('contributes.when', 'Condition which must be true to enable the custom editor. When it is false, the custom editor is not offered, and resources associated with it open in the text editor.'),
		},
		[Fields.maxFileSize]: {
			type: 'number',
			minimum: 0,
			markdownDescription: nls.localize('contributes.maxFileSize', 'Maximum size in bytes of files the custom editor is used for automatically. Larger files open in the text editor unless the user explicitly picks the custom editor with `Reopen Editor With`.'),
		},
		[Fields.accessibilityHelpContent]: {
			type: 'string',
			markdownDescription: nls.localize('contributes.accessibilityHelpContent', "When the accessibility help dialog is invoked in the custom editor, this content will be presented to the user as a markdown string. Keybindings will be resolved when provided in the format of <keybinding:commandId>. Requires the `contribAccessibilityHelpContent` API proposal."),
		}
	}
} as const satisfies IJSONSchema;

export type ICustomEditorsExtensionPoint = TypeFromJsonSchema<typeof customEditorsContributionSchema>;

export const customEditorsExtensionPoint = ExtensionsRegistry.registerExtensionPoint<ICustomEditorsExtensionPoint[]>({
	extensionPoint: 'customEditors',
	deps: [languagesExtPoint],
	jsonSchema: {
		description: nls.localize('contributes.customEditors', 'Contributed custom editors.'),
		type: 'array',
		defaultSnippets: [{
			body: [{
				[Fields.viewType]: '$1',
				[Fields.displayName]: '$2',
				[Fields.selector]: [{
					filenamePattern: '$3'
				}],
			}]
		}],
		items: customEditorsContributionSchema
	},
	activationEventsGenerator: function* (contribs: readonly ICustomEditorsExtensionPoint[]) {
		for (const contrib of contribs) {
			const viewType = contrib[Fields.viewType];
			if (viewType) {
				yield `onCustomEditor:${viewType}`;
			}
		}
	},
});

class CustomEditorsDataRenderer extends Disposable implements IExtensionFeatureTableRenderer {

	readonly type = 'table';

	shouldRender(manifest: IExtensionManifest): boolean {
		return !!manifest.contributes?.customEditors;
	}

	render(manifest: IExtensionManifest): IRenderedData<ITableData> {
		const customEditors = manifest.contributes?.customEditors || [];
		if (!customEditors.length) {
			return { data: { headers: [], rows: [] }, dispose: () => { } };
		}

		const headers = [
			nls.localize('customEditors view type', "View Type"),
			nls.localize('customEditors priority', "Priority"),
			nls.localize('customEditors filenamePattern', "Filename Pattern"),
		];

		const rows: IRowData[][] = customEditors
			.map(customEditor => {
				return [
					customEditor.viewType,
					renderPriority(customEditor.priority),
					coalesce(customEditor.selector.map(x => x.filenamePattern)).join(', ')
				];
			});

		return {
			data: {
				headers,
				rows
			},
			dispose: () => { }
		};
	}
}

function renderPriority(priority: ICustomEditorsExtensionPoint['priority'] | string | undefined): string {
	if (!priority) {
		return '';
	}
	if (typeof priority === 'string') {
		return priority;
	}
	return coalesce([
		priority.textEditor ? `textEditor: ${priority.textEditor}` : undefined,
		priority.diffEditor ? `diffEditor: ${priority.diffEditor}` : undefined,
	]).join(', ');
}

Registry.as<IExtensionFeaturesRegistry>(Extensions.ExtensionFeaturesRegistry).registerExtensionFeature({
	id: 'customEditors',
	label: nls.localize('customEditors', "Custom Editors"),
	access: {
		canToggle: false
	},
	renderer: new SyncDescriptor(CustomEditorsDataRenderer),
});
