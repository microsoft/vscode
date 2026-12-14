/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { Position } from '../../../../editor/common/core/position.js';
import { CompletionItemKind, CompletionList } from '../../../../editor/common/languages.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ITreeItem, TreeItemCollapsibleState } from '../../../common/views.js';
import { contextDocument, IActionPlatformContextEntries, IActionPlatformContextEntry } from '../common/actionPlatformContextEntries.js';
import { keysForSection, PLATFORM_TOML_FILENAME, sectionAt, sectionHeaders, validatePlatformToml } from '../common/actionPlatformToml.js';
import { IActionPlatformDocuments } from './actionPlatformDocuments.js';
import { appPath } from './actionPlatformPipelines.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';
import { appHandle, appTreeContributors } from './actionPlatformWorkspacesView.js';

const CONTEXT = '#context';
const MARKER_OWNER = 'actionPlatform.platformToml';
const OPEN_CONTEXT_ENTRY = 'actionPlatform.context.openEntry';

class ActionPlatformContextContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformContext';

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
	) {
		super();
		this._register(appTreeContributors.register({ children: (app, handle) => this.children(app, handle) }));
	}

	private async children(app: IWorkspaceApp, handle: string): Promise<ITreeItem[]> {
		const root = appHandle(app);

		if (handle === root) {
			return [{ handle: `${root}${CONTEXT}`, label: { label: localize('actionPlatform.context', "Context") }, themeIcon: Codicon.book, collapsibleState: TreeItemCollapsibleState.Collapsed, contextValue: 'context' }];
		}

		if (handle !== `${root}${CONTEXT}`) {
			return [];
		}

		try {
			const entries = await this.platform.request<IActionPlatformContextEntries>(`${appPath(app)}/context`, { organization: app.organization.id }, CancellationToken.None);

			if (!entries.items.length) {
				return [{ handle: `${handle}#message`, label: { label: localize('actionPlatform.noContext', "No context entries") }, collapsibleState: TreeItemCollapsibleState.None }];
			}

			return entries.items.map(entry => ({
				handle: `${handle}/${entry.id}`,
				label: { label: entry.title },
				description: entry.tags.join(', '),
				tooltip: localize('actionPlatform.contextTooltip', "Updated {0}", entry.updated_at.slice(0, 10)),
				themeIcon: Codicon.note,
				collapsibleState: TreeItemCollapsibleState.None,
				contextValue: 'contextEntry',
				command: { id: OPEN_CONTEXT_ENTRY, title: '', arguments: [app.key, entry] }
			}));
		} catch (err) {
			return [{ handle: `${handle}#message`, label: { label: toErrorMessage(err) }, collapsibleState: TreeItemCollapsibleState.None }];
		}
	}
}

registerWorkbenchContribution2(ActionPlatformContextContribution.ID, ActionPlatformContextContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_CONTEXT_ENTRY, title: localize2('actionPlatform.openContextEntry', "Open Context Entry") });
	}

	async run(accessor: ServicesAccessor, key: string, entry: IActionPlatformContextEntry): Promise<void> {
		const app = accessor.get(IActionPlatformWorkspaces).find(key);

		if (!app || !entry?.id) {
			accessor.get(INotificationService).info(localize('actionPlatform.contextMissing', "Select a context entry in the Action Platform view."));

			return;
		}

		await accessor.get(IActionPlatformDocuments).open(`${app.app.name}/context/${entry.id}.md`, contextDocument(entry), 'markdown');
	}
});

const tomlMessages = {
	unknownSection: (name: string) => localize('actionPlatform.toml.unknownSection', "Unknown platform.toml section [{0}].", name),
	unknownKey: (key: string, section: string) => localize('actionPlatform.toml.unknownKey', "Unknown key \"{0}\" in [{1}].", key, section),
	arrayMismatch: (name: string, array: boolean) => array
		? localize('actionPlatform.toml.expectArray', "[{0}] is a list: write it as [[{0}]].", name)
		: localize('actionPlatform.toml.expectTable', "[{0}] is a table: write it as [{0}].", name),
};

function isPlatformToml(model: ITextModel): boolean {
	return basename(model.uri) === PLATFORM_TOML_FILENAME;
}

class PlatformTomlContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformToml';

	private readonly listeners = this._register(new DisposableMap<string>());

	constructor(
		@IModelService modelService: IModelService,
		@IMarkerService private readonly markerService: IMarkerService,
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
	) {
		super();

		for (const model of modelService.getModels()) {
			this.track(model);
		}

		this._register(modelService.onModelAdded(model => this.track(model)));
		this._register(modelService.onModelRemoved(model => {
			if (this.listeners.has(model.uri.toString())) {
				this.listeners.deleteAndDispose(model.uri.toString());
				this.markerService.changeOne(MARKER_OWNER, model.uri, []);
			}
		}));
		this._register(languageFeaturesService.completionProvider.register({ pattern: `**/${PLATFORM_TOML_FILENAME}` }, {
			_debugDisplayName: 'actionPlatform.platformToml',
			triggerCharacters: ['['],
			provideCompletionItems: (model: ITextModel, position: Position): CompletionList => this.complete(model, position)
		}));
	}

	private track(model: ITextModel): void {
		if (!isPlatformToml(model)) {
			return;
		}

		this.validate(model);
		this.listeners.set(model.uri.toString(), model.onDidChangeContent(() => this.validate(model)));
	}

	private validate(model: ITextModel): void {
		const problems = validatePlatformToml(model.getValue(), tomlMessages);

		this.markerService.changeOne(MARKER_OWNER, model.uri, problems.map(problem => ({
			severity: MarkerSeverity.Warning,
			message: problem.message,
			source: PLATFORM_TOML_FILENAME,
			startLineNumber: problem.line,
			startColumn: problem.startColumn,
			endLineNumber: problem.line,
			endColumn: problem.endColumn
		})));
	}

	private complete(model: ITextModel, position: Position): CompletionList {
		const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
		const word = model.getWordUntilPosition(position);
		const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };

		if (/^\s*\[/.test(line)) {
			const start = line.indexOf('[') + 1;

			return {
				suggestions: sectionHeaders().map(header => ({
					label: header,
					kind: CompletionItemKind.Module,
					insertText: header,
					range: { ...range, startColumn: start }
				}))
			};
		}

		if (line.includes('=')) {
			return { suggestions: [] };
		}

		return {
			suggestions: keysForSection(sectionAt(model.getValue(), position.lineNumber)).map(key => ({
				label: key,
				kind: CompletionItemKind.Property,
				insertText: `${key} = `,
				range
			}))
		};
	}
}

registerWorkbenchContribution2(PlatformTomlContribution.ID, PlatformTomlContribution, WorkbenchPhase.Eventually);
