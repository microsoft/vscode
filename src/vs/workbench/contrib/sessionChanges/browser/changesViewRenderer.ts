/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { ICompressedTreeElement, ICompressedTreeNode } from '../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { ICompressibleTreeRenderer } from '../../../../base/browser/ui/tree/objectTree.js';
import { ITreeNode } from '../../../../base/browser/ui/tree/tree.js';
import { ActionRunner } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { basename, dirname, extUriBiasedIgnorePathCase, isEqual, relativePath } from '../../../../base/common/resources.js';
import { IResourceNode, ResourceTree } from '../../../../base/common/resourceTree.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { FileKind } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { bindContextKey } from '../../../../platform/observable/common/platformObservableUtils.js';
import { defaultCountBadgeStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IResourceLabel, ResourceLabels } from '../../../browser/labels.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { ModifiedFileEntryState } from '../../chat/common/editing/chatEditingService.js';
import { GITHUB_REMOTE_FILE_SCHEME, ISessionChangesetFolderFailure, ISessionFileChange } from '../../../services/sessions/common/session.js';
import { ActiveSessionContextKeys, ChangesContextKeys, ChangesViewMode } from '../../sessions/common/changes.js';
import { IChangesSessionScope, IChangesViewService } from '../../sessions/common/changesViewService.js';
import { isIChatSessionFileChange2 } from '../../../common/chatSessionFileChange.js';
import { ISessionChangesByKind } from './sessionChangesTestFiles.js';

const $ = dom.$;

export function getChangesFileUri(change: ISessionFileChange): URI {
	return isIChatSessionFileChange2(change) ? change.uri : change.modifiedUri;
}

export function isChangesFileResource(change: ISessionFileChange, resource: URI): boolean {
	return isEqual(change.originalUri, resource)
		|| isEqual(change.modifiedUri, resource)
		|| isEqual(getChangesFileUri(change), resource);
}

export function toIChangesFileItem(changes: readonly ISessionFileChange[]): IChangesFileItem[] {
	return changes.map(change => {
		const isAddition = change.originalUri === undefined;
		const isDeletion = change.modifiedUri === undefined;
		const uri = getChangesFileUri(change);

		return {
			type: 'file',
			uri,
			originalUri: change.originalUri,
			isDeletion,
			state: ModifiedFileEntryState.Accepted,
			changeType: isAddition
				? 'added'
				: isDeletion
					? 'deleted'
					: 'modified',
			linesAdded: change.insertions,
			linesRemoved: change.deletions
		} satisfies IChangesFileItem;
	});
}

type ChangeType = 'added' | 'modified' | 'deleted' | 'none';

export interface IChangesFileItem {
	readonly type: 'file';
	readonly uri: URI;
	readonly originalUri?: URI;
	readonly state: ModifiedFileEntryState;
	readonly isDeletion: boolean;
	readonly changeType: ChangeType;
	readonly linesAdded: number;
	readonly linesRemoved: number;
	/** The root of the repository the file is listed under, which its path is shown relative to. */
	readonly root?: URI;
	/** Whether the file sits inside a collapsible section such as Test Files in list mode. */
	readonly inSection?: boolean;
}

export interface IChangesRootItem {
	readonly type: 'root';
	readonly uri: URI;
	readonly name: string;
	/** Such as the branch of a repository's root. */
	readonly description?: string;
	/** Why a repository's changes could not be computed. */
	readonly failure?: ISessionChangesetFolderFailure;
}

/** A collapsible group of files at the end of the Changes tree, such as separated test files. */
export interface IChangesSectionItem {
	readonly type: 'section';
	readonly uri: URI;
	readonly name: string;
	readonly fileCount: number;
}

export interface IChangesTreeRootInfo {
	readonly root: IChangesRootItem;
	readonly resourceTreeRootUri: URI;
}

/** A folder of the Changes tree; its context is the section that contains it, if any. */
export type ChangesFolderNode = IResourceNode<IChangesFileItem, IChangesSectionItem | undefined>;

export type ChangesTreeElement = IChangesRootItem | IChangesSectionItem | IChangesFileItem | ChangesFolderNode;

export function isChangesFileItem(element: ChangesTreeElement): element is IChangesFileItem {
	return !ResourceTree.isResourceNode(element) && element.type === 'file';
}

export function isChangesRootItem(element: ChangesTreeElement): element is IChangesRootItem {
	return !ResourceTree.isResourceNode(element) && element.type === 'root';
}

export function isChangesSectionItem(element: ChangesTreeElement): element is IChangesSectionItem {
	return !ResourceTree.isResourceNode(element) && element.type === 'section';
}

/** The identity of a Changes tree element, which distinguishes folders of the same path in different sections. */
export function getChangesTreeElementId(element: ChangesTreeElement): string {
	const section = ResourceTree.isResourceNode<IChangesFileItem, IChangesSectionItem | undefined>(element) ? element.context : undefined;
	return section ? `${section.uri.toString()}#${element.uri.toString()}` : element.uri.toString();
}

export function getChangesSectionAriaLabel(section: IChangesSectionItem): string {
	return section.fileCount === 1
		? localize('changesSection.oneFile', "{0}, 1 file", section.name)
		: localize('changesSection.files', "{0}, {1} files", section.name, section.fileCount);
}

const TEST_FILES_SECTION_URI = URI.from({ scheme: 'sessions-changes-section', path: '/testFiles' });

function getResourceTreeRootUri(items: readonly IChangesFileItem[], treeRootInfo: IChangesTreeRootInfo | undefined): URI {
	if (treeRootInfo) {
		return treeRootInfo.resourceTreeRootUri;
	}

	// For github-remote-file URIs, set the root to /{owner}/{repo}/{ref}
	// so the tree shows repo-relative paths instead of internal URI segments.
	if (items[0].uri.scheme === GITHUB_REMOTE_FILE_SCHEME) {
		const parts = items[0].uri.path.split('/').filter(Boolean);
		if (parts.length >= 3) {
			return items[0].uri.with({ path: '/' + parts.slice(0, 3).join('/') });
		}
	}
	return URI.file('/');
}

function buildFolderChildren(items: readonly IChangesFileItem[], rootUri: URI, section: IChangesSectionItem | undefined): ICompressedTreeElement<ChangesTreeElement>[] {
	const resourceTree = new ResourceTree<IChangesFileItem, IChangesSectionItem | undefined>(section, rootUri, extUriBiasedIgnorePathCase);
	for (const item of items) {
		resourceTree.add(item.uri, item);
	}

	function convertChildren(parent: ChangesFolderNode): ICompressedTreeElement<ChangesTreeElement>[] {
		const result: ICompressedTreeElement<ChangesTreeElement>[] = [];
		for (const child of parent.children) {
			if (child.element && child.childrenCount === 0) {
				// Leaf node — just the file item
				result.push({
					element: child.element,
					collapsible: false,
					incompressible: true,
				});
			} else {
				// Folder node. Ensure that the first level of folders is not
				// collapsed with its parent, which is either the root folder
				// (showing the workspace folder and branch information) or a section.
				result.push({
					element: child,
					children: convertChildren(child),
					incompressible: parent === resourceTree.root,
					collapsible: true,
					collapsed: false,
				});
			}
		}
		return result;
	}

	return convertChildren(resourceTree.root);
}

/** Builds the Changes list or tree, followed by a Test Files section when test files are separated. */
export function buildChangesTreeChildren(
	changes: ISessionChangesByKind<IChangesFileItem>,
	viewMode: ChangesViewMode,
	treeRootInfo: IChangesTreeRootInfo | undefined,
	sectionScopeUri?: URI,
): ICompressedTreeElement<ChangesTreeElement>[] {
	if (changes.files.length === 0 && changes.testFiles.length === 0) {
		return [];
	}

	let sectionElement: ICompressedTreeElement<ChangesTreeElement> | undefined;
	if (changes.testFiles.length > 0) {
		const section: IChangesSectionItem = {
			type: 'section',
			uri: sectionScopeUri ? TEST_FILES_SECTION_URI.with({ query: sectionScopeUri.toString() }) : TEST_FILES_SECTION_URI,
			name: localize('changesTestFilesSection', "Test Files"),
			fileCount: changes.testFiles.length,
		};
		const sectionChildren = viewMode === ChangesViewMode.Tree
			? buildFolderChildren(changes.testFiles, getResourceTreeRootUri(changes.testFiles, treeRootInfo), section)
			: changes.testFiles.map(item => ({ element: { ...item, inSection: true }, collapsible: false, incompressible: true }));
		sectionElement = {
			element: section,
			children: sectionChildren,
			collapsible: true,
			collapsed: false,
			incompressible: true,
		};
	}

	if (viewMode !== ChangesViewMode.Tree) {
		const listChildren: ICompressedTreeElement<ChangesTreeElement>[] = changes.files.map(item => ({ element: item, collapsible: false, incompressible: true }));
		return sectionElement ? [...listChildren, sectionElement] : listChildren;
	}

	const regularChildren = changes.files.length > 0
		? buildFolderChildren(changes.files, getResourceTreeRootUri(changes.files, treeRootInfo), undefined)
		: [];
	const children = sectionElement ? [...regularChildren, sectionElement] : regularChildren;
	if (!treeRootInfo) {
		return children;
	}

	return [{
		element: treeRootInfo.root,
		children,
		collapsible: true,
		collapsed: false,
		incompressible: true,
	}];
}

interface IChangesTreeTemplate {
	readonly label: IResourceLabel;
	readonly toolbar: MenuWorkbenchToolBar;
	readonly changeKindContextKey: IContextKey<'root' | 'folder' | 'file'>;
	readonly reviewCommentsBadge: HTMLElement;
	readonly agentFeedbackBadge: HTMLElement;
	readonly decorationBadge: HTMLElement;
	readonly addedSpan: HTMLElement;
	readonly removedSpan: HTMLElement;
	readonly lineCountsContainer: HTMLElement;
	readonly elementDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
}

export class ChangesTreeRenderer implements ICompressibleTreeRenderer<ChangesTreeElement, void, IChangesTreeTemplate> {
	static TEMPLATE_ID = 'changesTreeRenderer';
	readonly templateId: string = ChangesTreeRenderer.TEMPLATE_ID;

	constructor(
		private labels: ResourceLabels,
		private actionRunner: ActionRunner | undefined,
		private getRootUri: () => URI | undefined,
		private readonly scope: IChangesSessionScope,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChangesViewService private readonly changesViewService: IChangesViewService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILabelService private readonly labelService: ILabelService,
	) { }

	renderTemplate(container: HTMLElement): IChangesTreeTemplate {
		const templateDisposables = new DisposableStore();
		const label = templateDisposables.add(this.labels.create(container, { supportHighlights: true, supportIcons: true }));

		const reviewCommentsBadge = dom.$('.changes-review-comments-badge');
		label.element.appendChild(reviewCommentsBadge);

		const agentFeedbackBadge = dom.$('.changes-agent-feedback-badge');
		label.element.appendChild(agentFeedbackBadge);

		const lineCountsContainer = $('.working-set-line-counts');
		const addedSpan = dom.$('.working-set-lines-added');
		const removedSpan = dom.$('.working-set-lines-removed');
		lineCountsContainer.appendChild(addedSpan);
		lineCountsContainer.appendChild(removedSpan);
		label.element.appendChild(lineCountsContainer);

		const actionBarContainer = $('.chat-collapsible-list-action-bar');
		const contextKeyService = templateDisposables.add(this.contextKeyService.createScoped(actionBarContainer));
		const scopedInstantiationService = templateDisposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const toolbar = templateDisposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, actionBarContainer, MenuId.AgentsChangeInlineToolbar, {
			menuOptions: { shouldForwardArgs: true, arg: undefined }, actionRunner: this.actionRunner
		}));
		label.element.appendChild(actionBarContainer);

		templateDisposables.add(bindContextKey(ChatContextKeys.agentSessionType, contextKeyService, reader => {
			const activeSession = this.scope.session.read(reader);
			return activeSession?.sessionType ?? '';
		}));

		templateDisposables.add(bindContextKey(ActiveSessionContextKeys.HasGitRepository, contextKeyService, reader => {
			return this.scope.changes.hasGitRepositoryObs.read(reader);
		}));

		templateDisposables.add(bindContextKey(ChangesContextKeys.VersionMode, contextKeyService, reader => {
			return this.scope.changes.changesetObs.read(reader)?.id ?? '';
		}));

		const changeKindContextKey = ChangesContextKeys.ChangeKind.bindTo(contextKeyService);

		const decorationBadge = dom.$('.changes-decoration-badge');
		label.element.appendChild(decorationBadge);

		return { label, toolbar, changeKindContextKey, reviewCommentsBadge, agentFeedbackBadge, decorationBadge, addedSpan, removedSpan, lineCountsContainer, elementDisposables: new DisposableStore(), templateDisposables };
	}

	renderElement(node: ITreeNode<ChangesTreeElement, void>, _index: number, templateData: IChangesTreeTemplate): void {
		const element = node.element;
		templateData.label.element.style.display = 'flex';
		templateData.label.element.classList.toggle('changes-section-item', isChangesFileItem(element) && !!element.inSection);

		if (isChangesRootItem(element)) {
			// Root element
			this.renderRootElement(element, templateData);
		} else if (ResourceTree.isResourceNode<IChangesFileItem, IChangesSectionItem | undefined>(element)) {
			// Folder element
			this.renderFolderElement(element, templateData);
		} else if (isChangesFileItem(element)) {
			// File element
			this.renderFileElement(element, templateData);
		}
	}

	renderCompressedElements(node: ITreeNode<ICompressedTreeNode<ChangesTreeElement>, void>, _index: number, templateData: IChangesTreeTemplate): void {
		const compressed = node.element as ICompressedTreeNode<ChangesFolderNode>;
		const folder = compressed.elements[compressed.elements.length - 1];

		templateData.label.element.style.display = 'flex';
		templateData.label.element.classList.remove('changes-section-item');

		const label = compressed.elements.map(e => e.name);
		templateData.label.setResource({ resource: folder.uri, name: label }, {
			fileKind: FileKind.FOLDER,
			separator: this.labelService.getSeparator(folder.uri.scheme),
		});

		// Hide file-specific decorations for folders
		templateData.reviewCommentsBadge.style.display = 'none';
		templateData.agentFeedbackBadge.style.display = 'none';
		templateData.decorationBadge.style.display = 'none';
		templateData.lineCountsContainer.style.display = 'none';

		if (templateData.toolbar) {
			templateData.toolbar.context = folder;
		}

		templateData.changeKindContextKey.set('folder');
	}

	private renderFileElement(data: IChangesFileItem, templateData: IChangesTreeTemplate): void {
		const root = data.root ?? this.getRootUri();
		const viewMode = this.changesViewService.viewModeObs.get();

		templateData.label.setResource({
			resource: data.uri,
			name: basename(data.uri),
			description: viewMode === ChangesViewMode.List
				? root
					? relativePath(root, dirname(data.uri))
					: undefined
				: undefined,
		}, {
			fileKind: FileKind.FILE,
			fileDecorations: undefined,
			strikethrough: data.changeType === 'deleted'
		});

		const showChangeDecorations = data.changeType !== 'none';

		// Show file-specific decorations for changed files only
		templateData.lineCountsContainer.style.display = showChangeDecorations ? '' : 'none';
		templateData.decorationBadge.style.display = showChangeDecorations ? '' : 'none';

		// Review comments
		templateData.elementDisposables.add(autorun(reader => {
			const reviewCommentByFile = this.scope.changes.reviewCommentCountByFileObs.read(reader);
			const reviewCommentCount = reviewCommentByFile?.get(data.uri.fsPath) ?? 0;

			if (reviewCommentCount > 0) {
				templateData.reviewCommentsBadge.style.display = '';
				templateData.reviewCommentsBadge.className = 'changes-review-comments-badge';
				templateData.reviewCommentsBadge.replaceChildren(
					dom.$('.codicon.codicon-comment-unresolved'),
					dom.$('span', undefined, `${reviewCommentCount}`)
				);
			} else {
				templateData.reviewCommentsBadge.style.display = 'none';
				templateData.reviewCommentsBadge.replaceChildren();
			}
		}));

		// Agent feedback
		templateData.elementDisposables.add(autorun(reader => {
			const agentFeedbackByFile = this.scope.changes.agentFeedbackCountByFileObs.read(reader);
			const agentFeedbackCount = agentFeedbackByFile?.get(data.uri.fsPath) ?? 0;

			if (agentFeedbackCount > 0) {
				templateData.agentFeedbackBadge.style.display = '';
				templateData.agentFeedbackBadge.className = 'changes-agent-feedback-badge';
				templateData.agentFeedbackBadge.replaceChildren(
					dom.$('.codicon.codicon-comment'),
					dom.$('span', undefined, `${agentFeedbackCount}`)
				);
			} else {
				templateData.agentFeedbackBadge.style.display = 'none';
				templateData.agentFeedbackBadge.replaceChildren();
			}
		}));

		const badge = templateData.decorationBadge;
		badge.className = 'changes-decoration-badge';
		if (showChangeDecorations) {
			// Update decoration badge (A/M/D)
			switch (data.changeType) {
				case 'added':
					badge.textContent = 'A';
					badge.classList.add('added');
					break;
				case 'deleted':
					badge.textContent = 'D';
					badge.classList.add('deleted');
					break;
				case 'modified':
				default:
					badge.textContent = 'M';
					badge.classList.add('modified');
					break;
			}

			templateData.addedSpan.textContent = `+${data.linesAdded}`;
			templateData.removedSpan.textContent = `-${data.linesRemoved}`;

			// eslint-disable-next-line eslint-js/no-restricted-syntax
			templateData.label.element.querySelector('.monaco-icon-name-container')?.classList.add('modified');
		} else {
			badge.textContent = '';
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			templateData.label.element.querySelector('.monaco-icon-name-container')?.classList.remove('modified');
		}

		templateData.toolbar.context = data;
		templateData.changeKindContextKey.set('file');
	}

	private renderRootElement(data: IChangesRootItem, templateData: IChangesTreeTemplate): void {
		templateData.label.setResource({
			resource: data.uri,
			name: data.name,
			description: data.failure?.message ?? data.description,
		}, {
			fileKind: FileKind.ROOT_FOLDER,
			separator: this.labelService.getSeparator(data.uri.scheme, data.uri.authority),
			extraClasses: data.failure ? ['changes-repository-failed'] : undefined,
			title: data.failure ? data.failure.detail ?? data.failure.message : undefined,
		});

		templateData.reviewCommentsBadge.style.display = 'none';
		templateData.agentFeedbackBadge.style.display = 'none';
		templateData.decorationBadge.style.display = 'none';
		templateData.lineCountsContainer.style.display = 'none';

		templateData.toolbar.context = data.uri;
		templateData.changeKindContextKey.set('root');
	}

	private renderFolderElement(node: ChangesFolderNode, templateData: IChangesTreeTemplate): void {
		templateData.label.setFile(node.uri, {
			fileKind: FileKind.FOLDER,
			hidePath: true,
		});

		// Hide file-specific decorations for folders
		templateData.reviewCommentsBadge.style.display = 'none';
		templateData.agentFeedbackBadge.style.display = 'none';
		templateData.decorationBadge.style.display = 'none';
		templateData.lineCountsContainer.style.display = 'none';

		templateData.toolbar.context = node;
		templateData.changeKindContextKey.set('folder');
	}

	disposeElement(_element: ITreeNode<ChangesTreeElement, void>, _index: number, templateData: IChangesTreeTemplate): void {
		templateData.elementDisposables.clear();
	}

	disposeCompressedElements(_element: ITreeNode<ICompressedTreeNode<ChangesTreeElement>, void>, _index: number, templateData: IChangesTreeTemplate): void {
		templateData.elementDisposables.clear();
	}

	disposeTemplate(templateData: IChangesTreeTemplate): void {
		templateData.elementDisposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

interface IChangesSectionTemplate {
	readonly name: HTMLElement;
	readonly count: CountBadge;
}

/** Renders the header row of a {@link IChangesSectionItem} with its file count. */
export class ChangesSectionRenderer implements ICompressibleTreeRenderer<ChangesTreeElement, void, IChangesSectionTemplate> {
	static readonly TEMPLATE_ID = 'changesSectionRenderer';
	readonly templateId: string = ChangesSectionRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IChangesSectionTemplate {
		const row = dom.append(container, $('.changes-section'));
		const name = dom.append(row, $('span.changes-section-name'));
		const count = new CountBadge(dom.append(row, $('.changes-section-count')), {}, defaultCountBadgeStyles);
		return { name, count };
	}

	renderElement(node: ITreeNode<ChangesTreeElement, void>, _index: number, templateData: IChangesSectionTemplate): void {
		this.renderSection(node.element as IChangesSectionItem, templateData);
	}

	renderCompressedElements(node: ITreeNode<ICompressedTreeNode<ChangesTreeElement>, void>, _index: number, templateData: IChangesSectionTemplate): void {
		this.renderSection(node.element.elements[0] as IChangesSectionItem, templateData);
	}

	private renderSection(section: IChangesSectionItem, templateData: IChangesSectionTemplate): void {
		templateData.name.textContent = section.name;
		templateData.count.setCount(section.fileCount);
	}

	disposeTemplate(templateData: IChangesSectionTemplate): void {
		templateData.count.dispose();
	}
}
