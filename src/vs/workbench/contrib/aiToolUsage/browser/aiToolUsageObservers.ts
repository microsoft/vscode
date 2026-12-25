/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { isDefined } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { DiffEditorInput } from '../../../common/editor/diffEditorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IChatService } from '../../chat/common/chatService/chatService.js';
import { MultiDiffEditorInput } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { ISCMRepository, ISCMService } from '../../scm/common/scm.js';
import { ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';
import { getTerminalShellTypeTool } from '../common/aiToolFingerprints.js';
import { AiTool, AiToolSignal } from '../common/aiToolUsage.js';
import { AiToolUsagePeriod } from '../common/aiToolUsagePeriod.js';

/**
 * Counts runs of agent CLIs in integrated terminals and knows which are running now.
 */
export class TerminalAgentObserver extends Disposable {

	private readonly _running = new Map<number, AiTool>();

	constructor(
		private readonly _period: AiToolUsagePeriod,
		@ITerminalService terminalService: ITerminalService,
	) {
		super();
		for (const instance of terminalService.instances) {
			this._update(instance);
		}
		this._register(terminalService.onAnyInstanceShellTypeChanged(instance => this._update(instance)));
		this._register(terminalService.onDidDisposeInstance(instance => this._running.delete(instance.instanceId)));
	}

	get runningTools(): ReadonlySet<AiTool> {
		return new Set(this._running.values());
	}

	private _update(instance: ITerminalInstance): void {
		const tool = getTerminalShellTypeTool(instance.shellType);
		if (tool === this._running.get(instance.instanceId)) {
			return;
		}
		if (tool) {
			this._running.set(instance.instanceId, tool);
			this._period.addEvidence([{ tool, signal: AiToolSignal.Terminal, strength: 1 }]);
		} else {
			this._running.delete(instance.instanceId);
		}
	}
}

/** A burst ends after this long without further external changes. */
const BURST_QUIET_PERIOD = 5 * 1000;
/** File change events for files VS Code wrote itself can arrive this late. */
const VSCODE_WRITE_GRACE_PERIOD = 10 * 1000;
/** While the window has focus, source control lists changed files within this time. */
const SOURCE_CONTROL_REFRESH_DELAY = 15 * 1000;
const MAX_BURST_FILES = 200;
const MAX_TRACKED_VSCODE_WRITES = 500;
const MAX_PENDING_BURSTS = 20;

interface IExternalChangeBurst {
	readonly files: ResourceSet;
	readonly tools: Set<AiTool>;
	readonly branches: string;
	lastChange: number;
}

/**
 * Detects bursts of workspace files changing outside VS Code, which is what an
 * agent CLI writing code looks like from here. Changes VS Code made itself,
 * changes while a VS Code chat request runs, branch switches and pulls, and
 * changes to files that source control ignores are not counted.
 */
export class ExternalChangeObserver extends Disposable {

	private readonly _vscodeWrites = new ResourceMap<number>();
	private _burst: IExternalChangeBurst | undefined;
	private readonly _burstEnd = this._register(new RunOnceScheduler(() => this._endBurst(), BURST_QUIET_PERIOD));
	/** Ended bursts that wait for source control to list their files. */
	private _pendingBursts: IExternalChangeBurst[] = [];
	/** When each repository last updated its list of changed files. */
	private readonly _lastSourceControlRefresh = new Map<ISCMRepository, number>();
	private readonly _decideScheduler = this._register(new RunOnceScheduler(() => this._decidePendingBursts(true), SOURCE_CONTROL_REFRESH_DELAY));
	private readonly _repositoryListeners = this._register(new DisposableMap<ISCMRepository>());

	constructor(
		private readonly _period: AiToolUsagePeriod,
		private readonly _terminal: TerminalAgentObserver,
		@IFileService fileService: IFileService,
		@IWorkspaceContextService private readonly _contextService: IWorkspaceContextService,
		@ISCMService private readonly _scmService: ISCMService,
		@IChatService private readonly _chatService: IChatService,
		@IHostService private readonly _hostService: IHostService,
	) {
		super();
		this._register(fileService.onDidRunOperation(e => {
			const now = Date.now();
			this._recordVSCodeWrite(e.resource, now);
			if (e.target) {
				this._recordVSCodeWrite(e.target.resource, now);
			}
			if (this._vscodeWrites.size > MAX_TRACKED_VSCODE_WRITES) {
				this._pruneVSCodeWrites();
			}
		}));
		this._register(fileService.onDidFilesChange(e => this._onDidChangeFiles([...e.rawAdded, ...e.rawUpdated, ...e.rawDeleted])));

		for (const repository of this._scmService.repositories) {
			this._watchRepository(repository);
		}
		this._register(this._scmService.onDidAddRepository(repository => this._watchRepository(repository)));
		this._register(this._scmService.onDidRemoveRepository(repository => {
			this._repositoryListeners.deleteAndDispose(repository);
			this._lastSourceControlRefresh.delete(repository);
		}));

		// Source control refreshes when the window gets focus.
		this._register(this._hostService.onDidChangeFocus(focused => {
			if (focused && this._pendingBursts.length) {
				this._decideScheduler.schedule();
			}
		}));
	}

	private _watchRepository(repository: ISCMRepository): void {
		this._repositoryListeners.set(repository, repository.provider.onDidChangeResources(() => {
			this._lastSourceControlRefresh.set(repository, Date.now());
			this._decidePendingBursts(false);
		}));
	}

	private _recordVSCodeWrite(resource: URI, now: number): void {
		this._vscodeWrites.set(resource, now);
		// The file watcher can report a write before VS Code finishes it.
		this._burst?.files.delete(resource);
		for (const burst of this._pendingBursts) {
			burst.files.delete(resource);
		}
	}

	private _onDidChangeFiles(resources: readonly URI[]): void {
		if (this._chatService.requestInProgressObs.get()) {
			// VS Code's own agents are writing.
			return;
		}
		const now = Date.now();
		for (const resource of resources) {
			if (!this._isExternalWorkspaceChange(resource, now)) {
				continue;
			}
			const burst = this._burst ??= { files: new ResourceSet(), tools: new Set(), branches: this._getBranches(), lastChange: now };
			burst.lastChange = now;
			if (burst.files.size < MAX_BURST_FILES) {
				burst.files.add(resource);
			}
			for (const tool of this._terminal.runningTools) {
				burst.tools.add(tool);
			}
			this._burstEnd.schedule();
		}
	}

	private _isExternalWorkspaceChange(resource: URI, now: number): boolean {
		if (/\/\.git(\/|$)/.test(resource.path) || !this._contextService.isInsideWorkspace(resource)) {
			return false;
		}
		const written = this._vscodeWrites.get(resource);
		return written === undefined || now - written > VSCODE_WRITE_GRACE_PERIOD;
	}

	private _endBurst(): void {
		const burst = this._burst;
		this._burst = undefined;
		this._pruneVSCodeWrites();
		if (!burst || burst.branches !== this._getBranches()) {
			return;
		}
		this._pendingBursts.push(burst);
		if (this._pendingBursts.length > MAX_PENDING_BURSTS) {
			this._pendingBursts.shift();
		}
		if (this._isReflectedBySourceControl(burst)) {
			this._decidePendingBursts(false);
		} else if (this._hostService.hasFocus) {
			this._decideScheduler.schedule();
		}
		// Otherwise source control refreshes once the window gets focus.
	}

	/**
	 * Counts the pending bursts whose files source control lists as changed and
	 * drops the others, which were checkouts, pulls or changes to ignored files.
	 * @param force Also decides the bursts that source control may not reflect yet.
	 */
	private _decidePendingBursts(force: boolean): void {
		const stillPending: IExternalChangeBurst[] = [];
		for (const burst of this._pendingBursts) {
			if (!force && !this._isReflectedBySourceControl(burst)) {
				stillPending.push(burst);
			} else if (this._hasWorkingTreeChange(burst.files)) {
				this._period.addExternalChangeBurst(burst.tools, burst.files, burst.lastChange);
			}
		}
		this._pendingBursts = stillPending;
		if (!stillPending.length) {
			this._decideScheduler.cancel();
		}
	}

	/** Whether every repository containing one of the burst's files listed its changed files after the burst. */
	private _isReflectedBySourceControl(burst: IExternalChangeBurst): boolean {
		for (const repository of this._scmService.repositories) {
			const root = repository.provider.rootUri;
			if (root && (this._lastSourceControlRefresh.get(repository) ?? 0) <= burst.lastChange && [...burst.files].some(file => isEqualOrParent(file, root))) {
				return false;
			}
		}
		return true;
	}

	private _getBranches(): string {
		const branches: string[] = [];
		for (const repository of this._scmService.repositories) {
			branches.push(repository.provider.historyProvider.get()?.historyItemRef.get()?.id ?? '');
		}
		return branches.join('\n');
	}

	/**
	 * Whether source control lists one of the files as changed. This rules out
	 * ignored build output, and pulls or checkouts that leave no changes behind.
	 */
	private _hasWorkingTreeChange(files: ResourceSet): boolean {
		for (const repository of this._scmService.repositories) {
			for (const group of repository.provider.groups) {
				for (const resource of group.resources) {
					if (files.has(resource.sourceUri)) {
						return true;
					}
				}
			}
		}
		return false;
	}

	private _pruneVSCodeWrites(): void {
		const now = Date.now();
		for (const [resource, time] of this._vscodeWrites) {
			if (now - time > VSCODE_WRITE_GRACE_PERIOD) {
				this._vscodeWrites.delete(resource);
			}
		}
	}
}

/**
 * Counts the diffs and multi-file diffs the user views, a sign of reviewing
 * changes. Switching back to a diff that was already viewed does not count.
 */
export class DiffViewObserver extends Disposable {

	constructor(
		period: AiToolUsagePeriod,
		@IEditorService editorService: IEditorService,
	) {
		super();
		this._register(editorService.onDidActiveEditorChange(() => {
			const editor = editorService.activeEditor;
			const resources = editor instanceof DiffEditorInput ? [editor.original.resource, editor.modified.resource]
				: editor?.typeId === MultiDiffEditorInput.ID ? [editor.resource]
					: [];
			const diff = resources.filter(isDefined);
			if (diff.length) {
				period.addDiffView(diff);
			}
		}));
	}
}
