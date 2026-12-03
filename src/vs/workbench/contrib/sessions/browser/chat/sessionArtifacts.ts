/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CopyFeedback } from '../../../../../base/browser/ui/button/copyFeedback.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { getMediaMime } from '../../../../../base/common/mime.js';
import { matchesSomeScheme, Schemas } from '../../../../../base/common/network.js';
import { autorun, derived, IObservable, IReader, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { isMacintosh, isWeb, isWindows } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { Action, IAction, toAction } from '../../../../../base/common/actions.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri, LOCAL_AGENT_HOST_AUTHORITY } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { ArtifactIntegrationsSettingId } from '../../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { WebFileSystemAccess } from '../../../../../platform/files/browser/webFileSystemAccess.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { GitHubCommit } from '../../../../../platform/github/common/githubQueryService.js';
import { RequestError } from '../../../../../platform/github/common/types.js';
import { parseGitHubCommitTarget, type IGitHubCommitTarget } from '../../../../../platform/github/common/githubUrls.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ISharedWebContentExtractorService } from '../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { chatPillCopyHashHoverLabel, chatPillCopyUrlHoverLabel, chatPillRemoveArtifactHoverLabel, chatPillRemoveReferenceHoverLabel, getChatPillLocationHover, type IChatPillAction, type IChatPillEntry, type IChatPillSection, withChatPillHoverLabel } from '../../../../browser/chatPills.js';
import { downloadFile } from '../../../../browser/download.js';
import { FileDownload } from '../../../files/browser/fileImportExport.js';
import { openChatTurnFile, previewKind } from '../../../chat/browser/widget/chatTurnPills.js';
import { IChatImageCarouselService } from '../../../chat/browser/chatImageCarouselService.js';
import { getChatImageResourceComparisonKey, getGeneratedImageResources } from '../../../chat/common/chatImageExtraction.js';
import type { IChatResponseModel } from '../../../chat/common/model/chatModel.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { createCommitResourceHover } from '../../../github/browser/githubResourceHover.js';
import { getGitHubResourcePresentation, GitHubResourceDetailsResolver } from '../../../github/browser/githubResourceDetails.js';
import { ChatPillHoverCache, createChatPillHover } from '../../../../browser/chatPillHover.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';
import { linkKey } from '../../common/sessionLinks.js';
import { getChatSessionArtifacts, getSessionArtifactKey, SessionArtifactKind, type IChat, type IGitHubPullRequestRef, type ISessionArtifact, ISession } from '../../../../services/sessions/common/session.js';
import { ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { ISessionsService } from '../sessionsService.js';
import { ArtifactIntegrationPresentation, IArtifactDetailsHost } from './artifactIntegrationPresentation.js';
import { collapseArtifactIntegrationAliases, getArtifactIntegrationAliasCandidate, getArtifactIntegrationGroupId } from './artifactIntegrationPillSources.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { logSessionArtifactOpen } from '../../common/sessionsTelemetry.js';
import { ISessionGitHubReferences, parseGitHubArtifactLink } from '../../common/github/sessionGitHubReferences.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { getActiveWindow } from '../../../../../base/browser/dom.js';
import { IGitHubService as ISessionsGitHubService } from '../github/githubService.js';
import { OPEN_PULL_REQUEST_CHANGES_ACTION_ID } from '../../common/github/types.js';
import { activateHostPane } from '../sessionActionRunner.js';

/** Action id of the references pill. */
export const SESSION_REFERENCES_PILL_ID = 'sessions.chatPills.references';

class CopyFeedbackAction extends Action {
	private _copyVersion = 0;
	private readonly _feedback = this._register(new CopyFeedback(copied => {
		this.label = copied ? localize('sessionChatPills.copied', "Copied") : this._copyLabel;
		this.class = ThemeIcon.asClassName(copied ? Codicon.check : Codicon.copy);
	}));

	constructor(id: string, private _copyLabel: string, private _copy: () => Promise<void>, private _copyValue: string) {
		super(id, _copyLabel, ThemeIcon.asClassName(Codicon.copy));
	}

	update(copyLabel: string, copy: () => Promise<void>, copyValue: string): void {
		this._copyLabel = copyLabel;
		this._copy = copy;
		if (this._copyValue !== copyValue) {
			this._copyValue = copyValue;
			this._copyVersion++;
			this._feedback.clear();
		}
		if (!this._feedback.copied) {
			this.label = copyLabel;
		}
	}

	override async run(): Promise<void> {
		const version = ++this._copyVersion;
		this._feedback.clear();
		await this._copy();
		if (version === this._copyVersion) {
			this._feedback.show();
		}
	}
}

export class CopyFeedbackActionCache extends Disposable {
	private readonly _actions = this._register(new DisposableMap<string, CopyFeedbackAction>());

	get(key: string, label: string, copy: () => Promise<void>, copyValue: string, id: string): IAction {
		let action = this._actions.get(key);
		if (!action) {
			action = new CopyFeedbackAction(id, label, copy, copyValue);
			this._actions.set(key, action);
		} else {
			action.update(label, copy, copyValue);
		}
		return action;
	}

	retain(keys: ReadonlySet<string>): void {
		for (const key of this._actions.keys()) {
			if (!keys.has(key)) {
				this._actions.deleteAndDispose(key);
			}
		}
	}
}

const artifactIcons: ReadonlyMap<SessionArtifactKind, ThemeIcon> = new Map([
	[SessionArtifactKind.PullRequest, Codicon.gitPullRequest],
	[SessionArtifactKind.Issue, Codicon.issues],
	[SessionArtifactKind.Commit, Codicon.gitCommit],
	[SessionArtifactKind.Website, Codicon.globe],
	[SessionArtifactKind.Resource, Codicon.link],
]);

/** Section order and titles, matching the order artifacts are offered in. */
const sectionOrder: readonly { readonly kind: SessionArtifactKind; readonly title: string }[] = [
	{ kind: SessionArtifactKind.PullRequest, title: localize('sessionArtifacts.pullRequests', "Pull Requests") },
	{ kind: SessionArtifactKind.Issue, title: localize('sessionArtifacts.issues', "Issues") },
	{ kind: SessionArtifactKind.Commit, title: localize('sessionArtifacts.commits', "Commits") },
	{ kind: SessionArtifactKind.Website, title: localize('sessionArtifacts.websites', "Websites") },
	{ kind: SessionArtifactKind.File, title: localize('sessionArtifacts.files', "Files") },
	{ kind: SessionArtifactKind.Resource, title: localize('sessionArtifacts.resources', "Resources") },
];

/** What an artifact entry needs from the surrounding surface to be activated. */
export interface ISessionArtifactActions {
	recordOpen(artifact: ISessionArtifactPresentation): void;
	openExternal(link: URI): void;
	openResource(uri: URI): void;
	openImages(images: readonly ISessionArtifactImage[], startIndex: number): void;
	downloadImage(uri: URI, name: string): Promise<void>;
	/** Reveals a file or folder on this device in the OS file manager; absent where that is unsupported. */
	revealInOS?(uri: URI): void;
	/** Downloads a remote file or folder to this device. */
	downloadResource?(uri: URI, name: string): Promise<void>;
	copy(text: string): void;
	createCopyAction?(artifactId: string, id: string, label: string, text: string): IAction;
	/** Opens a GitHub pull request's changes in a multi-file diff editor. */
	openPullRequestChanges(pullRequest: IGitHubPullRequestRef): void;
	/**
	 * Deletes the session's record of an artifact or reference by its stable id.
	 * Never mutates or deletes the underlying file, resource, PR, issue or other
	 * external target — only the session's own bookkeeping entry.
	 */
	remove?(id: string, label: string): Promise<void>;
}

export interface ISessionArtifactImage {
	readonly artifact: ISessionArtifactPresentation;
	readonly uri: URI;
	readonly mimeType: string;
	readonly name: string;
}

interface ISessionArtifactPresentation extends ISessionArtifact {
	readonly generatedImageMimeType?: string;
	/** An integration presents the record, whose entry alone reaches its details, so a browser showing its page never replaces it. */
	readonly integrated?: boolean;
}

function copyArtifactAction(artifact: ISessionArtifact, actions: ISessionArtifactActions, id: string, label: string, text: string): IChatPillAction {
	return actions.createCopyAction?.(artifact.id, id, label, text) ?? toAction({
		id,
		label,
		class: ThemeIcon.asClassName(Codicon.copy),
		run: () => actions.copy(text),
	});
}

function artifactValueKey(artifact: ISessionArtifact): string {
	if (artifact.uri) {
		return getChatImageResourceComparisonKey(artifact.uri);
	}
	return getSessionArtifactKey(artifact) ?? artifact.id;
}

/**
 * Schemes naming a file on a file system. Their URIs read as paths, while
 * everything else — a web link, a scheme an agent made up — keeps its URI,
 * since a path label drops the scheme, authority and query and would leave
 * such a location reading like a file that is nowhere to be found.
 */
const pathSchemes = [Schemas.file, Schemas.vscodeRemote, Schemas.vscodeUserData, AGENT_HOST_SCHEME];

/**
 * How an artifact's location reads: a link keeps its URL, while a file reads as
 * a path — no scheme, tildified when it is under the user home, and relative to
 * the workspace folder holding it. A folder that is itself the workspace root
 * has no relative path, so it falls back to its full path.
 */
export function sessionArtifactLocationText(uri: URI, labelService: Pick<ILabelService, 'getUriLabel'>): string {
	if (!matchesSomeScheme(uri, ...pathSchemes)) {
		return uri.toString(true);
	}
	return labelService.getUriLabel(uri, { relative: true }) || labelService.getUriLabel(uri);
}

/**
 * The location details shown for an artifact: its path/link as the hover beside
 * the dropdown row, the plain-text screen reader description, and the tooltip,
 * while the accessible name stays the action the entry performs.
 */
export function sessionArtifactLocation(location: string, label: string): Pick<IChatPillEntry, 'ariaDescription' | 'ariaLabel' | 'hover' | 'tooltip'> {
	return {
		ariaDescription: location === label ? undefined : location,
		ariaLabel: localize('sessionArtifacts.open', "Open {0}", label),
		hover: getChatPillLocationHover(location),
		tooltip: location,
	};
}

/** Downloads ask where to save, so the label ends with an ellipsis. */
const downloadLabel = localize('sessionArtifacts.download', "Download...");

const revealInOSLabel = isWindows
	? localize('sessionArtifacts.revealInWindows', "Reveal in File Explorer")
	: isMacintosh
		? localize('sessionArtifacts.revealInMac', "Reveal in Finder")
		: localize('sessionArtifacts.openContainer', "Open Containing Folder");

/**
 * The file on this device an artifact points at, if any. The local agent host
 * wraps its files in agent host URIs, which still name files on this device.
 */
function toLocalFileUri(uri: URI): URI | undefined {
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- unwraps only legacy local artifact filesystem URIs for OS reveal actions
	const resource = uri.scheme === AGENT_HOST_SCHEME && uri.authority === LOCAL_AGENT_HOST_AUTHORITY ? fromAgentHostUri(uri) : uri;
	return resource.scheme === Schemas.file ? resource : undefined;
}

/** Whether an artifact points at a file on another device, such as over SSH, a dev tunnel or a remote agent host. */
function isRemoteFileUri(uri: URI): boolean {
	return matchesSomeScheme(uri, AGENT_HOST_SCHEME, Schemas.vscodeRemote) && !toLocalFileUri(uri);
}

/**
 * The action that takes a file or folder artifact into the OS: revealing it
 * when it is on this device, or downloading it when it lives on a remote one.
 */
function getFileLocationAction(uri: URI, name: string, actions: ISessionArtifactActions): IChatPillAction | undefined {
	const localUri = toLocalFileUri(uri);
	const revealInOS = actions.revealInOS;
	if (localUri && revealInOS) {
		return toAction({
			id: 'sessions.artifacts.revealInOS',
			label: revealInOSLabel,
			class: ThemeIcon.asClassName(Codicon.folderOpened),
			run: () => revealInOS(localUri),
		});
	}
	const downloadResource = actions.downloadResource;
	if (downloadResource && isRemoteFileUri(uri)) {
		return toAction({
			id: 'sessions.artifacts.download',
			label: downloadLabel,
			class: ThemeIcon.asClassName(Codicon.cloudDownload),
			run: () => downloadResource(uri, name),
		});
	}
	return undefined;
}

function getImageMimeType(uri: URI): string | undefined {
	const mimeType = getMediaMime(uri.path);
	return mimeType?.startsWith('image/') ? mimeType : undefined;
}

function getVideoMimeType(uri: URI): string | undefined {
	const mimeType = getMediaMime(uri.path);
	return mimeType?.startsWith('video/') ? mimeType : undefined;
}

/**
 * A comparison key for a website URL that ignores origin casing and a trailing
 * slash, so an artifact and the browser showing it are recognized as the same page.
 */
function websiteKey(url: string): string | undefined {
	const parsed = URL.parse(url);
	if (!parsed) {
		return undefined;
	}
	const path = parsed.pathname.length > 1 && parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
	return `${parsed.protocol}//${parsed.host}${path}${parsed.search}${parsed.hash}`;
}

/** Whether a website artifact points at a page one of the listed browsers shows. */
function isShownInBrowser(link: URI | undefined, browserKeys: ReadonlySet<string>): boolean {
	if (!link || browserKeys.size === 0) {
		return false;
	}
	const key = websiteKey(link.toString());
	return !!key && browserKeys.has(key);
}

/**
 * Attaches a remove action to an entry, when the surface supports it. Applies
 * equally to durable artifacts and mere references — both are removable by
 * their stable id, since removal only ever deletes the session's own record,
 * never the underlying file, resource, PR, issue or other external target. The
 * action names which of the two it removes.
 */
function withRemoveAction(artifact: ISessionArtifactPresentation, entry: IChatPillEntry, actions: ISessionArtifactActions): IChatPillEntry {
	const remove = actions.remove;
	if (!remove || artifact.generatedImageMimeType) {
		return entry;
	}
	return {
		...entry,
		promotedAction: withChatPillHoverLabel(toAction({
			id: 'sessions.artifacts.remove',
			label: artifact.isArtifact
				? localize('sessionArtifacts.removeArtifact', "Remove \"{0}\" Artifact", artifact.label)
				: localize('sessionArtifacts.removeReference', "Remove \"{0}\" Reference", artifact.label),
			class: ThemeIcon.asClassName(Codicon.close),
			run: () => remove(artifact.id, artifact.label),
		}), artifact.isArtifact ? chatPillRemoveArtifactHoverLabel : chatPillRemoveReferenceHoverLabel),
	};
}

function openArtifact(artifact: ISessionArtifactPresentation, actions: ISessionArtifactActions, open: () => void): void {
	open();
	actions.recordOpen(artifact);
}

/** The row action opening a pull request's changes, shared by the pull requests pill and recorded pull request rows. */
export function createOpenPullRequestChangesAction(run: () => unknown): IChatPillAction {
	return withChatPillHoverLabel(toAction({
		id: 'sessionChatPills.openPullRequestChanges',
		label: localize('sessionChatPills.openPullRequestChanges', "Open Pull Request Changes"),
		class: ThemeIcon.asClassName(Codicon.diffMultiple),
		run,
	}), localize('sessionChatPills.openChanges', "Open Changes"));
}

function toEntry(artifact: ISessionArtifact, actions: ISessionArtifactActions, labelService: Pick<ILabelService, 'getUriLabel'>, commit?: GitHubCommit, gitHubResolver?: GitHubResourceDetailsResolver, reader?: IReader, commitHoverCache?: ChatPillHoverCache): IChatPillEntry | undefined {
	if (artifact.kind === SessionArtifactKind.File) {
		if (!artifact.uri) {
			return undefined;
		}
		const uri = artifact.uri;
		const label = basename(uri);
		const fullPath = labelService.getUriLabel(uri, { noPrefix: true });
		const relativePath = labelService.getUriLabel(uri, { relative: true, noPrefix: true });
		const locationAction = getFileLocationAction(uri, label, actions);
		const videoMimeType = getVideoMimeType(uri);
		return withRemoveAction(artifact, {
			id: artifact.id,
			label,
			resource: uri,
			...(videoMimeType ? { videoPreview: { resource: uri, mimeType: videoMimeType } } : {}),
			toolbarActions: [...(locationAction ? [locationAction] : []), copyArtifactAction(artifact, actions, 'sessions.artifacts.copyFilePath', localize('sessionArtifacts.copyFilePath', "Copy Path"), fullPath)],
			hoverActions: [toAction({
				id: 'sessions.artifacts.copyFileRelativePath',
				label: localize('sessionArtifacts.copyFileRelativePath', "Copy Relative Path"),
				class: ThemeIcon.asClassName(Codicon.copy),
				run: () => actions.copy(relativePath),
			})],
			...sessionArtifactLocation(sessionArtifactLocationText(uri, labelService), label),
			open: () => openArtifact(artifact, actions, () => actions.openResource(uri)),
		}, actions);
	}

	const icon = artifactIcons.get(artifact.kind) ?? Codicon.archive;
	if (artifact.kind === SessionArtifactKind.Commit) {
		if (!artifact.link) {
			return undefined;
		}
		const link = artifact.link;
		const target = parseGitHubCommitTarget(link);
		const label = commit?.message.split(/\r?\n/, 1)[0] || artifact.label;
		const createHover = target && commit ? (density: 'default' | 'compact') => createCommitResourceHover({
			owner: target.owner,
			repo: target.repo,
			repositoryHref: `https://github.com/${target.owner}/${target.repo}`,
			referenceHref: link.toString(true),
			commit,
			density,
			onDidClickRepository: () => actions.openExternal(URI.parse(`https://github.com/${target.owner}/${target.repo}`)),
			onDidClickReference: () => openArtifact(artifact, actions, () => actions.openExternal(link)),
		}) : undefined;
		const entry = withRemoveAction(artifact, {
			id: artifact.id,
			label,
			icon,
			toolbarActions: [withChatPillHoverLabel(copyArtifactAction(artifact, actions, 'sessions.artifacts.copyCommitUrl', localize('sessionArtifacts.copyCommitUrl', "Copy Commit URL"), link.toString(true)), chatPillCopyUrlHoverLabel)],
			...((artifact.commitHash || commit?.sha) ? {
				hoverActions: [withChatPillHoverLabel(toAction({
					id: 'sessions.artifacts.copyCommitHash',
					label: localize('sessionArtifacts.copyCommitHash', "Copy Commit Hash"),
					class: ThemeIcon.asClassName(Codicon.copy),
					run: () => actions.copy(artifact.commitHash ?? commit!.sha),
				}), chatPillCopyHashHoverLabel)],
			} : {}),
			...sessionArtifactLocation(sessionArtifactLocationText(link, labelService), label),
			...(createHover && !commitHoverCache ? createChatPillHover({ fallback: label, createContent: createHover }) : {}),
			open: () => openArtifact(artifact, actions, () => actions.openExternal(link)),
		}, actions);
		return commitHoverCache ? { ...entry, ...commitHoverCache.get(artifact.id, entry, createHover, target ? 'preview' : 'content') } : entry;
	}

	if (artifact.kind === SessionArtifactKind.Resource) {
		if (!artifact.uri) {
			return undefined;
		}
		const uri = artifact.uri;
		const locationAction = getFileLocationAction(uri, basename(uri) || artifact.label, actions);
		return withRemoveAction(artifact, {
			id: artifact.id,
			label: artifact.label,
			icon,
			toolbarActions: [...(locationAction ? [locationAction] : []), withChatPillHoverLabel(copyArtifactAction(artifact, actions, 'sessions.artifacts.copyResourceUri', localize('sessionArtifacts.copyResourceUri', "Copy URI"), uri.toString(true)), chatPillCopyUrlHoverLabel)],
			...sessionArtifactLocation(sessionArtifactLocationText(uri, labelService), artifact.label),
			open: () => openArtifact(artifact, actions, () => actions.openResource(uri)),
		}, actions);
	}

	if (!artifact.link) {
		return undefined;
	}
	const link = artifact.link;
	const copyLinkLabel = artifact.kind === SessionArtifactKind.PullRequest
		? localize('sessionArtifacts.copyPullRequestLink', "Copy Pull Request Link")
		: artifact.kind === SessionArtifactKind.Issue
			? localize('sessionArtifacts.copyIssueLink', "Copy Issue Link")
			: artifact.kind === SessionArtifactKind.Website
				? localize('sessionArtifacts.copyWebsiteUrl', "Copy Website URL")
				: undefined;
	const copyLinkAction = copyLinkLabel
		? [withChatPillHoverLabel(copyArtifactAction(artifact, actions, 'sessions.artifacts.copyLink', copyLinkLabel, link.toString(true)), chatPillCopyUrlHoverLabel)]
		: [];
	const gitHubKind = artifact.isGitHub === true
		? artifact.kind === SessionArtifactKind.PullRequest
			? 'pullRequest'
			: artifact.kind === SessionArtifactKind.Issue
				? 'issue'
				: undefined
		: undefined;
	const gitHubDetails = gitHubKind && gitHubResolver ? gitHubResolver.resolveReference(artifact, {
		kind: gitHubKind,
		resource: link,
		fallbackLabel: artifact.label,
		enrich: !artifact.isArtifact,
		onDidClickRepository: actions.openExternal,
		onDidClickReference: () => openArtifact(artifact, actions, () => actions.openExternal(link)),
		onDidClickBranch: actions.copy,
	}) : undefined;
	const gitHubPresentation = gitHubDetails
		? gitHubDetails.presentation.read(reader)
		: gitHubKind
			? getGitHubResourcePresentation(link, gitHubKind, undefined, artifact.label)
			: undefined;
	const gitHubHover = gitHubDetails?.hover.read(reader);
	const displayLabel = gitHubPresentation?.label ?? artifact.label;
	const location = sessionArtifactLocationText(link, labelService);
	const pullRequest = artifact.kind === SessionArtifactKind.PullRequest ? parseGitHubArtifactLink(artifact) : undefined;
	const pullRequestChangesAction = pullRequest
		? [createOpenPullRequestChangesAction(() => actions.openPullRequestChanges({
			...pullRequest,
			uri: link,
			...(artifact.label ? { title: artifact.label } : {}),
			recordedReferenceId: artifact.id,
		}))]
		: [];
	return withRemoveAction(artifact, {
		id: artifact.id,
		label: displayLabel,
		icon,
		toolbarActions: [...pullRequestChangesAction, ...copyLinkAction],
		...sessionArtifactLocation(location, displayLabel),
		...gitHubPresentation,
		...gitHubHover,
		...(gitHubDetails ? { prefetch: gitHubDetails.prefetch } : {}),
		...(gitHubDetails && !gitHubHover ? { ariaDescription: location === displayLabel ? undefined : location } : {}),
		open: () => openArtifact(artifact, actions, () => actions.openExternal(link)),
	}, actions);
}

/**
 * Builds the sections shown in a pill from one group of agent-set entries —
 * the artifacts pill and the references pill each build their own. Entries keep
 * the order they arrive in, which is newest first, so each section opens on
 * what the session recorded last. Websites the browsers pill already lists are
 * left out, so the same page is offered once across the pills, unless an
 * integration presents them.
 */
export function buildSessionArtifactSections(artifacts: readonly ISessionArtifactPresentation[], actions: ISessionArtifactActions, labelService: Pick<ILabelService, 'getUriLabel'>, imageCarouselEnabled: boolean, browserUrls: ReadonlySet<string>, commits: ReadonlyMap<string, GitHubCommit> = new Map(), gitHubResolver?: GitHubResourceDetailsResolver, reader?: IReader, commitHoverCache?: ChatPillHoverCache): readonly IChatPillSection[] {
	const entriesByKind = new Map<SessionArtifactKind, IChatPillEntry[]>();
	const images: ISessionArtifactImage[] = [];
	const generatedImages = new Map(artifacts.flatMap(artifact => artifact.generatedImageMimeType
		? [[artifactValueKey(artifact), artifact] as const]
		: []));
	const seen = new Set<string>();
	const browserKeys = new Set<string>();
	for (const url of browserUrls) {
		const key = websiteKey(url);
		if (key) {
			browserKeys.add(key);
		}
	}

	for (const artifact of artifacts) {
		if (artifact.kind === SessionArtifactKind.Website && !artifact.integrated && isShownInBrowser(artifact.link, browserKeys)) {
			continue;
		}
		const generatedImage = generatedImages.get(artifactValueKey(artifact));
		const imageMimeType = generatedImage?.generatedImageMimeType ?? (artifact.uri ? getImageMimeType(artifact.uri) : undefined);
		if (artifact.kind === SessionArtifactKind.File && artifact.uri && imageMimeType) {
			if (!artifact.isArtifact || !seen.has(artifactValueKey(artifact))) {
				seen.add(artifactValueKey(artifact));
				images.push({ artifact, uri: artifact.uri, mimeType: imageMimeType, name: generatedImage?.label ?? basename(artifact.uri) });
			}
			continue;
		}
		const entry = toEntry(artifact, actions, labelService, commits.get(artifact.id), gitHubResolver, reader, commitHoverCache);
		if (!entry || (artifact.isArtifact && seen.has(artifactValueKey(artifact)))) {
			continue;
		}
		seen.add(artifactValueKey(artifact));
		const entries = entriesByKind.get(artifact.kind) ?? [];
		entries.push(entry);
		entriesByKind.set(artifact.kind, entries);
	}

	const sections: IChatPillSection[] = [];
	for (const { kind, title } of sectionOrder) {
		if (kind === SessionArtifactKind.File && images.length) {
			const generatedEntries: IChatPillEntry[] = [];
			const imageEntries: IChatPillEntry[] = [];
			for (const [index, { artifact, uri, mimeType, name: label }] of images.entries()) {
				const fullPath = labelService.getUriLabel(uri, { noPrefix: true });
				const relativePath = labelService.getUriLabel(uri, { relative: true, noPrefix: true });
				// Images on this device are revealed like other files; anywhere else they download, including web and generated images.
				const localImageAction = toLocalFileUri(uri) ? getFileLocationAction(uri, label, actions) : undefined;
				const entry = withRemoveAction(artifact, {
					id: artifact.id,
					label,
					resource: uri,
					toolbarActions: [localImageAction ?? toAction({
						id: 'sessions.artifacts.downloadImage',
						label: downloadLabel,
						class: ThemeIcon.asClassName(Codicon.cloudDownload),
						run: () => actions.downloadImage(uri, label),
					}), copyArtifactAction(artifact, actions, 'sessions.artifacts.copyFilePath', localize('sessionArtifacts.copyFilePath', "Copy Path"), fullPath)],
					hoverActions: [toAction({
						id: 'sessions.artifacts.copyFileRelativePath',
						label: localize('sessionArtifacts.copyFileRelativePath', "Copy Relative Path"),
						class: ThemeIcon.asClassName(Codicon.copy),
						run: () => actions.copy(relativePath),
					})],
					imagePreview: { resource: uri, mimeType },
					...sessionArtifactLocation(sessionArtifactLocationText(uri, labelService), label),
					...(imageCarouselEnabled
						? {
							ariaLabel: localize('sessionArtifacts.openImage', "Open {0} in Images Preview", label),
							open: () => openArtifact(artifact, actions, () => actions.openImages(images, index)),
						}
						: { open: () => openArtifact(artifact, actions, () => actions.openResource(uri)) }),
				}, actions);
				(generatedImages.has(artifactValueKey(artifact)) ? generatedEntries : imageEntries).push(entry);
			}
			if (generatedEntries.length) {
				sections.push({ title: localize('sessionArtifacts.generatedImages', "Generated Images"), entries: generatedEntries });
			}
			if (imageEntries.length) {
				sections.push({ title: localize('sessionArtifacts.images', "Images"), entries: imageEntries });
			}
		}
		const entries = entriesByKind.get(kind);
		if (entries?.length) {
			sections.push({ title, entries });
		}
	}
	return sections;
}

interface ISessionGitHubCommitEntry {
	readonly target: IGitHubCommitTarget;
	readonly value: ReturnType<typeof observableValue<GitHubCommit | undefined>>;
	store: DisposableStore | undefined;
	/** Consecutive lookups that failed in a way an immediate retry cannot fix. */
	persistentFailures: number;
	/** When `Date.now()` may look the commit up again after a persistent failure. */
	retryAfter: number;
}

/** The first delay before a commit lookup that GitHub refused or could not find is retried; it doubles per failure. */
const commitLookupRetryDelay = 30 * 1000;
const commitLookupMaxRetryDelay = 10 * 60 * 1000;

/**
 * Whether a failed commit lookup will fail the same way until the commit, the repository's access, or the account
 * changes: a missing or invalid commit, or a repository the account cannot read.
 */
function isPersistentCommitLookupFailure(error: unknown): boolean {
	return error instanceof RequestError && (error.kind === 'notFound' || error.kind === 'authorization' || error.kind === 'authentication' || error.kind === 'validation');
}

class SessionGitHubCommitResolver extends Disposable {

	private readonly _entries = new Map<string, ISessionGitHubCommitEntry>();
	private readonly _retryScheduler = this._register(new RunOnceScheduler(() => this._resolveUnresolved(), 0));

	constructor(
		private readonly _gitHubService: ISessionsGitHubService,
		workbenchGitHubService: IWorkbenchGitHubService,
		private readonly _logService: ILogService,
	) {
		super();
		// Another account, or a refreshed grant, may read what the previous one could not.
		this._register(workbenchGitHubService.onDidChangeDefaultClient(() => this._retryUnresolved()));
	}

	get(target: IGitHubCommitTarget): IObservable<GitHubCommit | undefined> {
		const key = this._key(target);
		let entry = this._entries.get(key);
		if (!entry) {
			entry = {
				target,
				value: observableValue<GitHubCommit | undefined>(this, undefined),
				store: undefined,
				persistentFailures: 0,
				retryAfter: 0,
			};
			this._entries.set(key, entry);
		}
		// Artifact updates read every commit again; a lookup GitHub refused waits for its retry delay instead of repeating.
		if (!entry.store && Date.now() >= entry.retryAfter) {
			this._resolve(entry);
		}
		return entry.value;
	}

	private _resolve(entry: ISessionGitHubCommitEntry): void {
		const store = entry.store = new DisposableStore();
		const token = cancelOnDispose(store);
		const { owner, repo, sha } = entry.target;
		void this._gitHubService.getCommit(owner, repo, sha, token).then(commit => {
			if (!store.isDisposed) {
				entry.persistentFailures = 0;
				entry.retryAfter = 0;
				entry.value.set(commit, undefined);
			}
		}, error => {
			if (!token.isCancellationRequested) {
				this._logService.warn('[SessionGitHubCommitResolver] Failed to resolve GitHub commit', error);
				if (isPersistentCommitLookupFailure(error)) {
					entry.retryAfter = Date.now() + Math.min(commitLookupRetryDelay * 2 ** entry.persistentFailures, commitLookupMaxRetryDelay);
					entry.persistentFailures++;
				}
				store.dispose();
				if (entry.store === store) {
					entry.store = undefined;
				}
			}
		});
	}

	private _retryUnresolved(): void {
		for (const entry of this._entries.values()) {
			if (entry.value.get() === undefined) {
				entry.persistentFailures = 0;
				entry.retryAfter = 0;
				// The account change aborts a lookup in flight; cancel it so its failure is not logged or counted.
				entry.store?.dispose();
				entry.store = undefined;
			}
		}
		// Look up again only after every listener of the account change ran, so the request uses the new client.
		this._retryScheduler.schedule();
	}

	private _resolveUnresolved(): void {
		for (const entry of this._entries.values()) {
			if (!entry.store && entry.value.get() === undefined) {
				this._resolve(entry);
			}
		}
	}

	retain(targets: readonly IGitHubCommitTarget[]): void {
		const retained = new Set(targets.map(target => this._key(target)));
		for (const [key, entry] of this._entries) {
			if (!retained.has(key)) {
				entry.store?.dispose();
				this._entries.delete(key);
			}
		}
	}

	override dispose(): void {
		for (const entry of this._entries.values()) {
			entry.store?.dispose();
		}
		this._entries.clear();
		super.dispose();
	}

	private _key(target: IGitHubCommitTarget): string {
		return `${target.owner.toLowerCase()}/${target.repo.toLowerCase()}@${target.sha.toLowerCase()}`;
	}
}

/** Publishes a session's artifact and reference sections for the chat input pills. */
export class SessionArtifacts extends Disposable {
	private readonly presentations = observableValue<ReadonlyMap<string, ArtifactIntegrationPresentation>>(this, new Map());
	private readonly _copyActions = this._register(new DisposableMap<string, CopyFeedbackActionCache>());
	/** The IDs of the focused chat's records that are artifacts rather than references. */
	private readonly _artifactIds: IObservable<ReadonlySet<string>>;

	/** Sections for the artifacts pill: what the session produced. */
	readonly sections: IObservable<readonly IChatPillSection[]>;
	/** Sections for the references pill: what the session points the user at. */
	readonly referenceSections: IObservable<readonly IChatPillSection[]>;
	/**
	 * Undecorated entries of the artifacts an integration presents in pills of their own, because their main integration
	 * assigns them a group ID; see {@link getPresentation}. The sections list the other integrated records, including
	 * every reference.
	 */
	readonly integratedEntries: IObservable<readonly IChatPillEntry[]>;

	constructor(
		session: IObservable<ISession | undefined>,
		chat: IObservable<IChat | undefined>,
		/** The URLs the browsers pill lists; website entries for them are left out. */
		private readonly _browserUrls: IObservable<ReadonlySet<string>>,
		private readonly _gitHubReferences: IObservable<ISessionGitHubReferences>,
		detailsHost: IArtifactDetailsHost,
		@IClipboardService private readonly _clipboardService: IClipboardService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILabelService private readonly _labelService: ILabelService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@ISessionsGitHubService gitHubService: ISessionsGitHubService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IWorkbenchGitHubService workbenchGitHubService: IWorkbenchGitHubService,
		@ILogService logService: ILogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IChatService chatService: IChatService,
		@IChatImageCarouselService private readonly _chatImageCarouselService: IChatImageCarouselService,
		@IFileService private readonly _fileService: IFileService,
		@IFileDialogService private readonly _fileDialogService: IFileDialogService,
		@ISharedWebContentExtractorService private readonly _webContentExtractorService: ISharedWebContentExtractorService,
		@ICommandService private readonly _commandService: ICommandService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@ISessionHost private readonly _sessionHost: ISessionHost,
	) {
		super();

		const commitResolver = this._register(new SessionGitHubCommitResolver(gitHubService, workbenchGitHubService, logService));
		const commitHoverCache = this._register(new ChatPillHoverCache());
		const gitHubResolver = this._register(new GitHubResourceDetailsResolver(workbenchGitHubService, logService));
		// The session publishes every chat's records; this surface shows only the focused chat's, like the GitHub pills.
		const chatArtifacts = derived(this, reader => getChatSessionArtifacts(session.read(reader), chat.read(reader), reader));
		this._artifactIds = derived(this, reader => new Set(chatArtifacts.read(reader).filter(artifact => artifact.isArtifact).map(artifact => artifact.id)));
		let copyActionOwner: string | undefined;
		this._register(autorun(reader => {
			const current = session.read(reader);
			const artifacts = chatArtifacts.read(reader);
			const currentCopyActionOwner = current
				? JSON.stringify([current.providerId, current.sessionId, (chat.read(reader)?.resource ?? current.resource).toString()])
				: undefined;
			if (currentCopyActionOwner !== copyActionOwner) {
				this._copyActions.clearAndDisposeAll();
				copyActionOwner = currentCopyActionOwner;
			}
			const artifactIds = new Set(artifacts.map(artifact => artifact.id));
			for (const id of this._copyActions.keys()) {
				if (!artifactIds.has(id)) {
					this._copyActions.deleteAndDispose(id);
				}
			}
			commitHoverCache.retain(new Set(artifacts.filter(artifact => artifact.kind === SessionArtifactKind.Commit).map(artifact => artifact.id)), current?.sessionId);
			gitHubResolver.retain(artifacts.flatMap(artifact =>
				!artifact.isArtifact && artifact.isGitHub === true && artifact.link ? [{ identity: artifact, resource: artifact.link }] : []), current && !current.loading.read(reader) ? current.sessionId : undefined);
			const commitTargets = artifacts
				.flatMap(artifact => artifact.kind === SessionArtifactKind.Commit && artifact.link ? [parseGitHubCommitTarget(artifact.link)] : [])
				.filter(isDefined);
			if (commitTargets.length === 0) {
				commitResolver.retain([]);
				return;
			}
			commitResolver.retain(commitTargets);
		}));

		const lifetimes = this._register(new DisposableMap<string, DisposableStore>());
		const presentations = this.presentations;
		const sessionChanges = observableSignalFromEvent(this, this._sessionsManagementService.onDidChangeSessions);
		const integrationsEnabled = observableConfigValue(ArtifactIntegrationsSettingId, false, this._configurationService);
		let owner: ISession | undefined;
		this._register(autorun(reader => {
			const current = session.read(reader);
			if (current !== owner) {
				lifetimes.clearAndDisposeAll();
				presentations.set(new Map(), undefined);
				owner = current;
			}
			const artifacts = chatArtifacts.read(reader);
			const ids = new Set(artifacts.map(artifact => artifact.id));
			for (const id of lifetimes.keys()) {
				if (!ids.has(id)) {
					lifetimes.deleteAndDispose(id);
					const next = new Map(presentations.read(undefined));
					next.delete(id);
					presentations.set(next, undefined);
				}
			}
			if (!current) {
				return;
			}
			if (!integrationsEnabled.read(reader) || !current.capabilities.read(reader).supportsArtifactIntegrations) {
				lifetimes.clearAndDisposeAll();
				presentations.set(new Map(), undefined);
				return;
			}
			sessionChanges.read(reader);
			for (const artifact of artifacts) {
				if (lifetimes.has(artifact.id) || (!artifact.link && !artifact.uri)) {
					continue;
				}
				const lifetime = new DisposableStore();
				lifetimes.set(artifact.id, lifetime);
				void this._sessionsManagementService.acquireArtifactIntegration(current, artifact.id).then(reference => {
					if (!reference) {
						return;
					}
					lifetime.add(reference);
					if (lifetime.isDisposed) {
						return;
					}
					const presentation = lifetime.add(this._instantiationService.createInstance(ArtifactIntegrationPresentation, reference.object, reader => {
						const invokingChat = chat.read(reader);
						return session.read(reader) === current ? invokingChat?.resource.toString() : undefined;
					}, detailsHost));
					presentations.set(new Map(presentations.read(undefined)).set(artifact.id, presentation), undefined);
				}).catch(error => {
					if (!lifetime.isDisposed) {
						logService.error('[ArtifactIntegrations] Could not acquire artifact presentation', error);
						lifetimes.deleteAndDispose(artifact.id);
					}
				});
			}
		}));

		const imageCarouselEnabled = observableConfigValue<boolean>(ChatConfiguration.ImageCarouselEnabled, true, this._configurationService);
		const generatedImageModel = derived(this, reader => {
			const resource = chat.read(reader)?.resource;
			return resource && [...chatService.chatModels.read(reader)].find(model => isEqual(model.sessionResource, resource));
		});
		// Restored history mutates the model and its responses synchronously and repeatedly; coalesce
		// those bursts so the transcript is scanned once afterwards rather than once per mutation.
		const generatedImageChanges = derived(this, reader => {
			const model = generatedImageModel.read(reader);
			if (!model) {
				return undefined;
			}
			const store = reader.store;
			const raw = store.add(new Emitter<void>());
			const responseListeners = store.add(new DisposableMap<IChatResponseModel, IDisposable>());
			const track = () => {
				const current = new Set<IChatResponseModel>();
				for (const request of model.getRequests()) {
					if (request.response) {
						current.add(request.response);
						if (!responseListeners.has(request.response)) {
							responseListeners.set(request.response, request.response.onDidChange(() => raw.fire()));
						}
					}
				}
				for (const response of [...responseListeners.keys()]) {
					if (!current.has(response)) {
						responseListeners.deleteAndDispose(response);
					}
				}
			};
			track();
			store.add(model.onDidChange(() => raw.fire()));
			const coalesced = Event.map(Event.accumulate(raw.event, 0, false, store), () => {
				track();
			});
			return observableSignalFromEvent(this, coalesced);
		});
		const generatedImages = derived(this, reader => {
			const model = generatedImageModel.read(reader);
			if (!model) {
				return [];
			}
			generatedImageChanges.read(reader)?.read(reader);
			const images: ISessionArtifactPresentation[] = [];
			for (const request of model.getRequests().slice().reverse()) {
				const response = request.response;
				if (!response) {
					continue;
				}
				for (const image of getGeneratedImageResources(response.response, model.sessionResource, reader)) {
					images.push({
						id: `generated-image:${getChatImageResourceComparisonKey(image.uri)}`,
						kind: SessionArtifactKind.File,
						label: image.name,
						uri: image.uri,
						chat: model.sessionResource,
						isArtifact: true,
						generatedImageMimeType: image.mimeType,
					});
				}
			}
			return images;
		});
		let copyOwner: ISession | undefined;
		this._register(autorun(reader => {
			const current = session.read(reader);
			if (current !== copyOwner) {
				this._copyActions.clearAndDisposeAll();
				copyOwner = current;
			}
			const ids = new Set([...chatArtifacts.read(reader), ...generatedImages.read(reader)].map(artifact => artifact.id));
			for (const id of this._copyActions.keys()) {
				if (!ids.has(id)) {
					this._copyActions.deleteAndDispose(id);
				}
			}
		}));
		// Rebuild after formatter/folder changes because the session folder mounts after activation.
		const locationFormatting = observableSignalFromEvent(this, Event.any<unknown>(this._labelService.onDidChangeFormatters, workspaceContextService.onDidChangeWorkspaceFolders));

		this.integratedEntries = derived(this, reader => {
			const current = session.read(reader);
			if (!current) {
				return [];
			}
			locationFormatting.read(reader);
			const actions = this._actions(current, chat.read(reader)?.resource ?? current.resource, reader);
			return chatArtifacts.read(reader).flatMap(artifact => {
				if (!this.hasOwnPill(artifact.id, reader)) {
					return [];
				}
				const target = artifact.kind === SessionArtifactKind.Commit && artifact.link ? parseGitHubCommitTarget(artifact.link) : undefined;
				const entry = toEntry(artifact, actions, this._labelService, target ? commitResolver.get(target).read(reader) : undefined);
				return entry ? [entry] : [];
			});
		});

		// Integrated records listed in the pills for their kind show once per resource, like those in pills of their own.
		// An artifact with a pill of its own never stands in for them: the pill's filters can hide it, and its pins are
		// kept apart, so a reference to its resource stays listed with the other references.
		const hiddenAliases = derived(this, reader => {
			const integrated = presentations.read(reader);
			const candidates = chatArtifacts.read(reader).flatMap(artifact => {
				const snapshot = integrated.get(artifact.id)?.snapshot.read(reader);
				return snapshot && snapshot.contributions.length > 0 && !this.hasOwnPill(artifact.id, reader)
					? [{ id: artifact.id, isArtifact: artifact.isArtifact, ...getArtifactIntegrationAliasCandidate(snapshot) }] : [];
			});
			const kept = new Set(collapseArtifactIntegrationAliases(candidates).map(candidate => candidate.id));
			return new Set(candidates.filter(candidate => !kept.has(candidate.id)).map(candidate => candidate.id));
		});

		const sectionsFor = (isArtifact: boolean) => derived(this, reader => {
			const current = session.read(reader);
			if (!current) {
				return [];
			}
			locationFormatting.read(reader);
			// Only artifacts are promoted into the pull request and issue pills; references always stay in the references pill.
			const gitHubReferences = isArtifact ? this._gitHubReferences.read(reader) : undefined;
			const surfacedIds = new Set([
				...gitHubReferences?.pullRequests ?? [],
				...gitHubReferences?.issues ?? [],
			].map(ref => ref.recordedReferenceId));
			const surfacedLinks = new Set([
				...gitHubReferences?.pullRequests ?? [],
				...gitHubReferences?.issues ?? [],
			].map(ref => linkKey(ref.uri.toString())));
			const hidden = hiddenAliases.read(reader);
			const integrated = presentations.read(reader);
			const artifacts: ISessionArtifactPresentation[] = chatArtifacts.read(reader).filter(artifact =>
				artifact.isArtifact === isArtifact
				&& !surfacedIds.has(artifact.id)
				&& !this.hasOwnPill(artifact.id, reader)
				&& !hidden.has(artifact.id)
				&& !(artifact.link && parseGitHubArtifactLink(artifact) && surfacedLinks.has(linkKey(artifact.link.toString())))
			).map(artifact => (integrated.get(artifact.id)?.snapshot.read(reader).contributions.length ?? 0) > 0 ? { ...artifact, integrated: true } : artifact);
			if (isArtifact) {
				artifacts.push(...generatedImages.read(reader));
			}
			const commits = new Map(artifacts.flatMap(artifact => {
				const target = artifact.kind === SessionArtifactKind.Commit && artifact.link ? parseGitHubCommitTarget(artifact.link) : undefined;
				const commit = target ? commitResolver.get(target).read(reader) : undefined;
				return commit ? [[artifact.id, commit] as const] : [];
			}));
			return buildSessionArtifactSections(
				artifacts,
				this._actions(current, chat.read(reader)?.resource ?? current.resource, reader),
				this._labelService,
				imageCarouselEnabled.read(reader),
				this._browserUrls.read(reader),
				commits,
				gitHubResolver,
				reader,
				commitHoverCache,
			).map(section => ({ ...section, entries: section.entries.map(entry => integrated.get(entry.id)?.decorate(entry, reader) ?? entry) }));
		});

		this.sections = sectionsFor(true);
		this.referenceSections = sectionsFor(false);
	}

	decorateEntry<T extends IChatPillEntry>(entry: T, reader: IReader): T {
		return this.presentations.read(reader).get(entry.id)?.decorate(entry, reader) ?? entry;
	}

	getPresentation(id: string, reader: IReader): ArtifactIntegrationPresentation | undefined {
		return this.presentations.read(reader).get(id);
	}

	/**
	 * Whether an integration presents the record in a pill of its own, rather than in the pill for its kind. Only artifacts
	 * do; references stay in the References pill with the other references, whatever their group ID.
	 */
	hasOwnPill(id: string, reader: IReader): boolean {
		if (!this._artifactIds.read(reader).has(id)) {
			return false;
		}
		const snapshot = this.presentations.read(reader).get(id)?.snapshot.read(reader);
		return !!snapshot && getArtifactIntegrationGroupId(snapshot) !== undefined;
	}

	private _actions(session: ISession, chatResource: URI, reader: IReader): ISessionArtifactActions {
		return {
			recordOpen: artifact => logSessionArtifactOpen(this._telemetryService, session.sessionId, artifact.kind, artifact.isArtifact, artifact.generatedImageMimeType ? 'generatedImage' : 'recorded'),
			// Contributed openers make a link behave the same here as in the response
			// markdown it came from, so a localhost page lands in the integrated
			// browser rather than the system one.
			openExternal: link => { void this._openerService.open(link, { openExternal: true, allowContributedOpeners: true, fromUserGesture: true }); },
			openResource: uri => {
				if (previewKind(uri)) {
					void openChatTurnFile({ uri, kind: previewKind(uri)!, created: false }, this._openerService, this._configurationService);
					return;
				}
				void this._openerService.open(uri, { fromUserGesture: true });
			},
			openImages: (images, startIndex) => {
				void this._chatImageCarouselService.openCarouselAtResource(images[startIndex].uri, undefined, {
					sessionResource: chatResource,
					additionalImages: images,
				}).catch(error => {
					this._notificationService.error(localize('sessionArtifacts.openImageFailed', "Could not open image: {0}", toErrorMessage(error)));
				});
			},
			downloadImage: async (uri, name) => {
				try {
					await downloadFile(uri, name, this._fileService, this._fileDialogService, this._webContentExtractorService);
				} catch (error) {
					this._notificationService.error(localize('sessionArtifacts.downloadImageFailed', "Failed to download {0}: {1}", name, toErrorMessage(error)));
				}
			},
			// The OS file manager is only reachable from the desktop app.
			...(!isWeb ? {
				revealInOS: (uri: URI) => { void this._commandService.executeCommand('revealFileInOS', uri); },
			} : {}),
			downloadResource: async (uri, name) => {
				try {
					const stat = await this._fileService.resolve(uri);
					// Browsers can only save a folder through the File System Access API; without it the download would silently do nothing.
					if (isWeb && stat.isDirectory && !WebFileSystemAccess.supported(getActiveWindow())) {
						this._notificationService.error(localize('sessionArtifacts.downloadFolderUnsupported', "Could not download {0}: this browser does not support downloading folders.", name));
						return;
					}
					await this._instantiationService.createInstance(FileDownload).download([{ resource: stat.resource, name: stat.name, isDirectory: stat.isDirectory }]);
				} catch (error) {
					this._notificationService.error(localize('sessionArtifacts.downloadFailed', "Failed to download {0}: {1}", name, toErrorMessage(error)));
				}
			},
			copy: text => { void this._clipboardService.writeText(text); },
			createCopyAction: (artifactId, id, label, text) => {
				let cache = this._copyActions.get(artifactId);
				if (!cache) {
					cache = new CopyFeedbackActionCache();
					this._copyActions.set(artifactId, cache);
				}
				return cache.get(id, label, async () => {
					try {
						await this._clipboardService.writeText(text);
					} catch (error) {
						this._notificationService.error(localize('sessionArtifacts.copyFailed', "Could not copy to clipboard: {0}", toErrorMessage(error)));
						throw error;
					}
				}, text, id);
			},
			openPullRequestChanges: pullRequest => {
				activateHostPane(this._sessionsService, this._sessionHost, { session, chatResource });
				void this._commandService.executeCommand(OPEN_PULL_REQUEST_CHANGES_ACTION_ID, { pullRequest });
			},
			...(session.capabilities.read(reader).supportsRemoveArtifacts ? {
				remove: async (id: string, label: string) => {
					try {
						await this._sessionsManagementService.removeSessionArtifact(session, id);
						status(localize('sessionArtifacts.artifactRemoved', "{0} removed from session.", label));
					} catch (error) {
						this._notificationService.error(localize('sessionArtifacts.removeArtifactFailed', "Could not remove {0} from this session: {1}", label, toErrorMessage(error)));
					}
				},
			} : {}),
		};
	}
}
