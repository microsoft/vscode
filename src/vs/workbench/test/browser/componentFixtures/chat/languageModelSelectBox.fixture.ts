/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { Event } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ILanguageModelSelectBoxOptions, LanguageModelSelectBox } from '../../../../contrib/chat/browser/widget/input/modelPicker/languageModelSelectBox.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../../contrib/chat/common/languageModels.js';
import { NullLanguageModelsService } from '../../../../contrib/chat/test/common/languageModels.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureDomCondition } from '../fixtureUtils.js';

function model(id: string, name: string, configurationSchema?: ILanguageModelChatMetadata['configurationSchema']): ILanguageModelChatMetadataAndIdentifier {
	return {
		identifier: `copilot/${id}`,
		metadata: {
			extension: new ExtensionIdentifier('fixture.models'), id, name, vendor: 'copilot', version: '1', family: id,
			maxInputTokens: 0, maxOutputTokens: 0, isDefaultForLocation: {}, isUserSelectable: true, configurationSchema,
		},
	};
}

const effort = { type: 'string', group: 'navigation', enum: ['low', 'medium', 'high'], enumItemLabels: ['Low', 'Medium', 'High'], default: 'medium' } as const;
const opus = model('claude-opus-5.5', 'Claude Opus 5.5', { properties: { reasoningEffort: { ...effort, enum: [...effort.enum], enumItemLabels: [...effort.enumItemLabels] }, contextSize: { type: 'number', group: 'tokens', enum: [200_000, 1_000_000], default: 200_000 } } });
// A host's own choice before a model's levels, which together don't fit in one row.
const manyLevels = model('claude-opus-5.6', 'Claude Opus 5.6', {
	properties: {
		reasoningEffort: { type: 'string', group: 'navigation', enum: ['unset', 'low', 'medium', 'high', 'xhigh', 'max'], enumItemLabels: ['Default', 'Low', 'Medium', 'High', 'Extra High', 'Max'], default: 'unset' },
		contextSize: { type: 'number', group: 'tokens', enum: ['unset', 200_000, 1_000_000], enumItemLabels: ['Default', '200K', '1M'], default: 'unset' },
	},
});
const haiku = model('claude-haiku-5.5', 'Claude Haiku 5.5');
const longName = model('claude-opus-5.5-preview', 'Claude Opus 5.5 with a Name Too Long for the Field', opus.metadata.configurationSchema);
const models = [opus, haiku, longName];

interface IRenderOptions {
	readonly height: number;
	readonly fields: readonly (Partial<ILanguageModelSelectBoxOptions> & { readonly disabled?: boolean })[];
	/** Drives the first field the way a user would, and resolves once it shows what the fixture is of. */
	readonly interact?: (field: LanguageModelSelectBox, context: ComponentFixtureContext) => void | Promise<void>;
}

async function renderFields(context: ComponentFixtureContext, options: IRenderOptions): Promise<void> {
	const { container, disposableStore, theme } = context;
	container.classList.add('monaco-workbench');
	container.style.position = 'relative';
	container.style.boxSizing = 'border-box';
	container.style.width = '400px';
	container.style.height = `${options.height}px`;
	container.style.padding = '16px';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registerWorkbenchServices(registration);
			registration.define(IListService, ListService);
			registration.defineInstance(IEditorService, new class extends mock<IEditorService>() { }());
			registration.defineInstance(IProductService, upcastPartial<IProductService>({ version: '1.140.0' }));
			registration.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer(): HTMLElement { return container; }
			}());
			registration.define(IContextViewService, ContextViewService);
			registration.defineInstance(ILanguageModelsService, new NullLanguageModelsService());
			registration.defineInstance(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
				entitlement: ChatEntitlement.Pro,
				onDidChangeEntitlement: Event.None,
				quotas: {},
			}));
		},
	});
	const fields = options.fields.map(({ disabled, ...field }) => {
		const parent = dom.append(container, dom.$('div'));
		parent.style.marginBottom = '12px';
		const select = disposableStore.add(instantiationService.createInstance(LanguageModelSelectBox, parent, { models: constObservable(models), selectedModel: constObservable(undefined), ariaLabel: 'Model', ...field }));
		select.setEnabled(!disabled);
		return select;
	});
	await options.interact?.(fields[0], context);
}

export default defineThemedFixtureGroup({ path: 'chat/languageModelSelectBox/' }, {
	/** With and without settings to show, a name that does not fit, no model, and turned off. */
	States: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderFields(context, {
			height: 212,
			fields: [
				{ selectedModel: constObservable(opus) },
				{ selectedModel: constObservable(haiku) },
				{ selectedModel: constObservable(longName) },
				{},
				{ selectedModel: constObservable(opus), disabled: true },
			],
		}),
	}),
	Focused: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => renderFields(context, { height: 60, fields: [{ selectedModel: constObservable(opus) }], interact: field => context.focus(field) }),
	}),
	/** The list opens below the field. */
	Open: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderFields(context, {
			height: 360,
			fields: [{ selectedModel: constObservable(opus) }],
			interact: async (field, { container, disposableStore }) => {
				field.open();
				await waitForFixtureDomCondition(container, () => !!container.querySelector('.action-widget .monaco-list-row'), disposableStore);
			},
		}),
	}),
	/** The chosen model's effort and context, with more levels than fit in a row. */
	Details: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: context => renderFields(context, {
			height: 360,
			fields: [{ models: constObservable([manyLevels, haiku]), selectedModel: constObservable(manyLevels) }],
			interact: async (field, { container, disposableStore }) => {
				field.open();
				await waitForFixtureDomCondition(container, () => !!container.querySelector('[aria-label^="Claude Opus 5.6 Details"]'), disposableStore);
				container.querySelector<HTMLElement>('[aria-label^="Claude Opus 5.6 Details"]')!.click();
				await waitForFixtureDomCondition(container, () => !!container.querySelector('.chat-model-card [role="radio"]'), disposableStore);
			},
		}),
	}),
});
