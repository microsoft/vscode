/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AzureExistingResourcesPayload } from './existingCloudResources';
import { randomBytes } from 'node:crypto';
import { commands, l10n, Uri, ViewColumn, window, workspace, type Disposable, type ExtensionContext, type Webview, type WebviewPanel } from 'vscode';
import { SaveReview } from './saveReview';
import { buildStudioUnavailableHtml, buildStudioWebviewHtml } from './canvasEngine';
import type { CloudDriftView } from '../deploy/cloudDrift';
import type { DeploymentView } from '../deploy/deployment';
import { shouldReloadStale, staleRefreshOutcome, staleReloadKey, staleUserMessage } from './staleRefresh';
import {
	defaultCanvasViewState,
	parseWebviewMessage,
	vmSizeListStillCurrent,
	restoredViewState,
	sanitizeViewState,
	type CanvasCatalogueSnapshot,
	type CanvasCatalogueTypes,
	type CanvasHistoryScope,
	type CanvasHistoryStep,
	type CanvasSessionPin,
	type CanvasSessionStep,
	type CanvasRecoverySnapshot,
	type CanvasSchemaPreview,
	type CanvasStartAction,
	type CanvasStartIntent,
	type CanvasSketchSummary,
	type CanvasProjectSetup,
	type CanvasStartContext,
	type CanvasAzureAksVersionsPayload,
	type CanvasAzureDiskSkusPayload,
	type CanvasAwsEksVersionsPayload,
	type CanvasAwsInstanceTypesPayload,
	type CanvasGcpGkeVersionsPayload,
	type CanvasGcpMachineTypesPayload,
	type CanvasAzurePostgresSkusPayload,
	type CanvasAwsRdsOfferingsPayload,
	type CanvasGcpSqlTiersPayload,
	type CanvasAzureStorageSkusPayload,
	type CanvasAwsAvailabilityZonesPayload,
	type CanvasGcpZonesPayload,
	type CanvasAzureResourceGroupsPayload,
	type CanvasAwsVpcsPayload,
	type CanvasGcpNetworksPayload,
	type CanvasAzureVmImagesPayload,
	type CanvasAzureVmSizesPayload,
	type CanvasAzureVmPricesPayload,
	type CanvasCloudRegionsPayload,
	type CanvasDeployContext,
	type CanvasDependencyReport,
	type CanvasDetectedEngine,
	type CanvasEngineInitOfflineReport,
	type CanvasEnginePlanReport,
	type CanvasEngineValidateReport,
	type CanvasExportAuditReport,
	type CanvasGraphSnapshot,
	type CanvasHostAction,
	type CanvasLiveProjectionPayload,
	type CanvasModuleInspection,
	type CanvasNotice,
	type CanvasOfflineMirrorReadiness,
	type CanvasSchemaDiffReport,
	type CanvasViewState,
	type CanvasCheckFinding,
	type DraftSaveApplyResult,
	type DraftSaveError,
	type DraftSavePreviewResult,
	type SaveAllApplyResult,
	type SaveAllFile,
	type SaveAllPreviewResult,
	type CanvasComponentList,
	type ExportFormat,
	type CanvasCostBadges,
	type AgentCanvasCall, CanvasAgents,
	type CanvasComments,
	type CanvasAnswer,
	type CanvasAsk,
	type CanvasCommentAction,
	type ExtensionToWebviewMessage,
	type WebviewToExtensionMessage
} from './protocol';
import type { FormSchema } from './schemaForm';
import type { KeptPage } from '../documents/pageProtocol';
import type { ValidationRun } from './validationRunner';
import type { TemplateLayoutSeed } from '../templates/libraryPanel';

const VIEW_STATE_KEY = 'cloudforge.canvasViewStates';
const MAX_STORED_ARCHITECTURES = 64; // two keys per architecture: its id and its name

export interface CanvasPanelHost {
	onSelectNode(nodeId: string | null): void;
	/** A comment pin on the canvas was used (AI Studio shows, resolves or asks about it). */
	onStudioRequest?(message: import('./studioAi.ts').StudioRequest): void;
	onCanvasComment?(action: CanvasCommentAction, id: string): Promise<void> | void;
	/** A comment on the canvas, perhaps with a question for the model. */
	onCanvasAsk?(ask: CanvasAsk): Promise<CanvasAnswer>;
	onCanvasModel?(): Promise<void> | void;
	/** Restore Center: the layout was saved (after a move, resize or drawing). Used to record layout history. */
	onViewStateSaved?(graph: CanvasGraphSnapshot, state: CanvasViewState): void;
	/** The canvas step list changed (for the Timeline's session view). */
	onSessionSteps?(): void;
	/** Studio unsaved-edit state changed (Restore Center shows unsaved work apart from history). */
	onDirtyChanged?(graph: CanvasGraphSnapshot | undefined, dirty: boolean): void;
	/** The canvas tab closed; pending history for it is recorded now. */
	onCanvasClosed?(graph: CanvasGraphSnapshot): void;
	/** Studio Auto mode is about to write; history groups the session. */
	onAutoWrite?(graph: CanvasGraphSnapshot): void;
	/** Unsaved canvas edits changed: keep them as a local backup (an empty list deletes it). */
	onCanvasBackup?(graph: CanvasGraphSnapshot, files: readonly SaveAllFile[], recovered?: boolean): void;
	/** A backup of unsaved edits from an earlier session that the person chose to review, if any. */
	takeCanvasBackup?(graph: CanvasGraphSnapshot): Promise<{ readonly files: readonly SaveAllFile[]; readonly savedMs: number } | undefined>;
	/** Publish Studio checks for this architecture. */
	/** The canvas as it was last seen, for the project dashboard. */
	onCanvasPicture?(graph: CanvasGraphSnapshot, picture: Uint8Array): void;
	onCanvasChecks?(graph: CanvasGraphSnapshot, findings: readonly CanvasCheckFinding[]): void;
	onOpenSource(workspaceId: string, architectureId: string, sourceRevision: string, nodeId: string): Promise<string | undefined>;
	/** Opens a diagnostic's file and line; `sourceRevision` is the revision the check ran against. */
	onOpenSourceLocation?(workspaceId: string, architectureId: string, sourceRevision: string, fileName: string, line?: number, column?: number): Promise<string | undefined>;
	/** Opens a diff of one saved step, or the current file when the row is not a saved step. Writes nothing. */
	onCompareHistoryFile?(workspaceId: string, architectureId: string, fileName: string, stepId?: string): Promise<void>;
	onPlanStudioRestore?(ref: { workspaceId: string; architectureId: string }, revisionId: string, scope: 'full' | 'code' | 'canvas' | 'files', files: readonly string[]): Promise<{ plan?: { planToken: string }; error?: string }>;
	onApplyStudioRestore?(ref: { workspaceId: string; architectureId: string }, planToken: string): Promise<boolean>;
	onRefresh(workspaceId: string, architectureId: string): Promise<void>;
	onRequestValidation?(
		graph: CanvasGraphSnapshot,
		scope: 'architecture' | 'resource',
		nodeId: string | undefined,
		onUpdate: (run: ValidationRun) => void
	): Promise<{ readonly handled: boolean; readonly errorCode?: string }>;
	onCancelValidation?(): Promise<void>;
	onPreviewDraftSave?(
		workspaceId: string,
		architectureId: string,
		expectedSourceRevision: string,
		fileName: string,
		contents: string,
		removeAddresses?: readonly string[],
		renames?: readonly { readonly from: string; readonly to: string }[],
		baseContents?: string,
		focusedOnly?: true
	): Promise<{ readonly ok: true; readonly preview: DraftSavePreviewResult } | { readonly ok: false; readonly error: DraftSaveError }>;
	onApplyDraftSave?(
		workspaceId: string,
		architectureId: string,
		expectedSourceRevision: string,
		fileName: string,
		contents: string,
		previewToken: string
	): Promise<{ readonly ok: true; readonly applied: DraftSaveApplyResult; readonly refreshedGraph?: CanvasGraphSnapshot; readonly notice?: CanvasNotice } | { readonly ok: false; readonly error: DraftSaveError }>;
	/** Merges several canvas files into the files on disk under one token (`previewFocusedSaveBatch`). */
	onPreviewSaveAll?(
		workspaceId: string,
		architectureId: string,
		expectedSourceRevision: string,
		files: readonly SaveAllFile[]
	): Promise<{ readonly ok: true; readonly preview: SaveAllPreviewResult } | { readonly ok: false; readonly error: DraftSaveError }>;
	/** Organise files: previews moving blocks between files byte for byte (`previewBlockMoves`); applied with `onApplySaveAll`. */
	onPreviewBlockMoves?(
		workspaceId: string,
		architectureId: string,
		expectedSourceRevision: string,
		moves: readonly { readonly address: string; readonly toFile: string }[]
	): Promise<{ readonly ok: true; readonly preview: SaveAllPreviewResult } | { readonly ok: false; readonly error: DraftSaveError }>;
	onApplySaveAll?(
		workspaceId: string,
		architectureId: string,
		expectedSourceRevision: string,
		previewToken: string
	): Promise<{ readonly ok: true; readonly applied: SaveAllApplyResult; readonly refreshedGraph?: CanvasGraphSnapshot; readonly notice?: CanvasNotice } | { readonly ok: false; readonly error: DraftSaveError }>;
	onLoadCatalogueSnapshots?(): Promise<readonly CanvasCatalogueSnapshot[]>;
	/** Resource types of the newest imported snapshot per palette provider. */
	onLoadCatalogueTypes?(): Promise<readonly CanvasCatalogueTypes[]>;
	onLoadResourceSchema?(kind: 'resource' | 'dataSource', typeName: string): Promise<FormSchema | null>;
	/** Attribute values written in the architecture's files (Rust `readResourceValues`). */
	/** Adds pasted Terraform to the saved files after the person confirms. */
	onAddTerraform?(graph: CanvasGraphSnapshot, text: string): Promise<{ readonly ok: boolean; readonly message: string; readonly addresses?: readonly string[] }>;
	onStudioInput?(graph: CanvasGraphSnapshot, request: Extract<WebviewToExtensionMessage, { type: 'studioInput' }>): Promise<unknown>;
	onReadResourceValues?(workspaceId: string, architectureId: string, sourceRevision: string): Promise<unknown>;
	/** Renders and checks one canvas resource against its pinned provider schema in Rust. */
	onRenderResourceDraft?(resourceId: string, draft: Readonly<Record<string, unknown>>): Promise<CanvasSchemaPreview | null>;
	/** Lists saved copies of the architecture's .tf files, newest first. */
	onListRecoveryHistory?(workspaceId: string, architectureId: string): Promise<{ readonly ok: true; readonly snapshots: readonly CanvasRecoverySnapshot[]; readonly steps: readonly CanvasHistoryStep[]; readonly scope?: CanvasHistoryScope } | { readonly ok: false; readonly message: string }>;
	/** Runs the same guarded restore as the command palette for one saved copy. */
	onRestoreRecoverySnapshot?(snapshotId: string): Promise<void>;
	onLoadLiveRegions?(workspaceId: string, provider: 'azure' | 'aws' | 'google'): Promise<CanvasCloudRegionsPayload>;
	onLoadCloudRegions?(provider: 'azure' | 'aws' | 'google'): Promise<CanvasCloudRegionsPayload | undefined>;
	onLoadAzureVmSizes?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzureVmSizesPayload>;
	/** Public Azure list prices for VM sizes in a region. Needs no sign-in or workspace. */
	onLoadAzureVmPrices?(location: string, refresh?: boolean): Promise<CanvasAzureVmPricesPayload>;
	onLoadAzureAksVersions?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzureAksVersionsPayload>;
	onLoadAzureDiskSkus?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzureDiskSkusPayload>;
	onLoadAzureVmImages?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzureVmImagesPayload>;
	onLoadAwsInstanceTypes?(workspaceId: string, region: string, refresh?: boolean): Promise<CanvasAwsInstanceTypesPayload>;
	onLoadAwsEksVersions?(workspaceId: string, region: string, refresh?: boolean): Promise<CanvasAwsEksVersionsPayload>;
	onLoadGcpMachineTypes?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasGcpMachineTypesPayload>;
	onLoadGcpGkeVersions?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasGcpGkeVersionsPayload>;
	onLoadAzurePostgresSkus?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzurePostgresSkusPayload>;
	onLoadAwsRdsOfferings?(workspaceId: string, region: string, engine: string, refresh?: boolean): Promise<CanvasAwsRdsOfferingsPayload>;
	onLoadGcpSqlTiers?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasGcpSqlTiersPayload>;
	onLoadAzureStorageSkus?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasAzureStorageSkusPayload>;
	onLoadAwsAvailabilityZones?(workspaceId: string, region: string, refresh?: boolean): Promise<CanvasAwsAvailabilityZonesPayload>;
	onLoadGcpZones?(workspaceId: string, location: string, refresh?: boolean): Promise<CanvasGcpZonesPayload>;
	onLoadAzureResourceGroups?(workspaceId: string, refresh?: boolean): Promise<CanvasAzureResourceGroupsPayload>;
	onLoadAzureExistingResources?(workspaceId: string, resourceType: string, refresh?: boolean): Promise<AzureExistingResourcesPayload>;
	onLoadAwsVpcs?(workspaceId: string, region: string, refresh?: boolean): Promise<CanvasAwsVpcsPayload>;
	onLoadGcpNetworks?(workspaceId: string, refresh?: boolean): Promise<CanvasGcpNetworksPayload>;
	onInspectDependencies?(workspaceId: string, architectureId: string, sourceRevision: string): Promise<{ readonly ok: true; readonly report: CanvasDependencyReport } | { readonly ok: false; readonly code: string }>;
	onReadModule?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		modulePath: readonly string[]
	): Promise<{ readonly ok: true; readonly inspection: CanvasModuleInspection } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onAuditExportReadiness?(workspaceId: string, architectureId: string, sourceRevision: string): Promise<{ readonly ok: true; readonly report: CanvasExportAuditReport } | { readonly ok: false; readonly code: string }>;
	onDiffCatalogueSnapshots?(
		fromKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string },
		toKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string },
		workspaceId: string,
		architectureId: string,
		sourceRevision: string
	): Promise<{ readonly ok: true; readonly report: CanvasSchemaDiffReport } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onDetectEngines?(): Promise<readonly CanvasDetectedEngine[]>;
	onRunEngineValidate?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform'
	): Promise<{ readonly ok: true; readonly report: CanvasEngineValidateReport } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onRunEnginePlan?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform',
		varFile?: string
	): Promise<{ readonly ok: true; readonly report: CanvasEnginePlanReport } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onCheckOfflineMirrorReadiness?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string
	): Promise<CanvasOfflineMirrorReadiness | undefined>;
	onRunEngineInit?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform'
	): Promise<{ readonly ok: true; readonly report: CanvasEngineInitOfflineReport } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onRunEngineInitOffline?(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform'
	): Promise<{ readonly ok: true; readonly report: CanvasEngineInitOfflineReport } | { readonly ok: false; readonly message: string; readonly code?: string }>;
	onLoadDeployContext?(
		workspaceId: string,
		architectureId: string
	): Promise<CanvasDeployContext>;
	onSelectVarFile?(architectureId: string, varFile: string | undefined): void;
	onSetEngineChoice?(architectureId: string, choice: 'auto' | 'openTofu' | 'terraform'): void;
	onOpenCloudAccounts?(provider?: 'azure' | 'aws' | 'google'): Promise<void>;
	onExportArtifact?(
		format: ExportFormat,
		suggestedFileName: string,
		content: string,
		encoding: 'utf8' | 'base64'
	): Promise<{ readonly ok: boolean; readonly message: string }>;
	/** Writes a page of the canvas as a Markdown file among the project documents. */
	onKeepPage?(page: KeptPage): Promise<void>;
	/** What the start screen shows when no architecture is open (project name and openable architectures). */
	startContext?(): CanvasStartContext | undefined;
	/** Runs one start-screen button through its fixed command. */
	onStartAction?(action: CanvasStartAction, architectureId?: string): Promise<void>;
	/** Quick sketches kept on this computer (see sketches/sketchStore.ts). */
	sketches?: CanvasSketchHost;
	/** Reusable components of the open project, shared by its architectures. */
	components?: CanvasComponentHost;
	/** The New project setup page pressed Create. */
	onCreateProjectFromSetup?(setup: CanvasProjectSetup): Promise<{ readonly ok: boolean; readonly cancelled?: boolean; readonly message?: string }>;
	/** `fromArchitecture` is true when the tab shows a saved architecture, not an unsaved drawing. */
	onRunHostAction?(action: CanvasHostAction, fromArchitecture: boolean, varFile?: string): Promise<void>;
	/** The palette version picker chose a schema version for a provider (null: newest; 'bundled': bundled catalogue). */
	onSelectPaletteVersion?(provider: 'azure' | 'aws' | 'gcp', version: string | null): void;
	/** The canvas asked to save the selected resources (by Terraform address) as a template. */
	onSaveSelectionAsTemplate?(addresses: readonly string[]): Promise<void>;
	/** Creates an architecture from a canvas drawn before any architecture was open. */
	onSaveAsNewArchitecture?(files: readonly SaveAllFile[], layout: Record<string, unknown>): Promise<void>;
	/** Renames the open architecture in its project; resolves with an error message on failure. */
	onRenameArchitecture?(workspaceId: string, architectureId: string, name: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
	onToggleFocusMode?(active?: boolean): Promise<boolean>;
	isFocusModeActive?(): boolean;
	/** Called when the Studio webview finishes initializing for the active graph. */
	onCanvasReady?(graph: CanvasGraphSnapshot): void;
}

/** What the start canvas can do with quick sketches. Every call names a sketch only by its id. */
export interface CanvasComponentHost {
	list(): Promise<CanvasComponentList>;
	save(name: string, architecture: Readonly<Record<string, unknown>>): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }>;
	rename(componentId: string, name: string): Promise<void>;
	delete(componentId: string): Promise<void>;
	/** Moves components kept outside any project into the open one; resolves with what to tell the person. */
	moveIn(): Promise<string>;
}

export interface CanvasSketchHost {
	list(): Promise<{ readonly sketches: readonly CanvasSketchSummary[]; readonly deleted: readonly CanvasSketchSummary[] }>;
	save(sketchId: string | undefined, architecture: Readonly<Record<string, unknown>>, options?: { readonly name?: string; readonly key?: number; readonly keep?: boolean; readonly close?: boolean; readonly file?: 'save' | 'as' }): Promise<{ readonly ok: true; readonly sketch: CanvasSketchSummary } | { readonly ok: false; readonly message: string }>;
	/** `message` says why the sketch's file could not be read; the copy kept here is given instead. */
	open(sketchId: string): Promise<{ readonly sketch: CanvasSketchSummary; readonly architecture: Readonly<Record<string, unknown>>; readonly message?: string } | undefined>;
	/** The sketch still open on this canvas, if any. */
	current(): ReturnType<CanvasSketchHost['open']>;
	rename(sketchId: string, name: string): Promise<CanvasSketchSummary | undefined>;
	delete(sketchId: string): Promise<void>;
	restore(sketchId: string): Promise<void>;
	close(): Promise<void>;
}

type ArchitectureScope = Pick<CanvasGraphSnapshot, 'workspaceId' | 'architectureId'>;

interface CanvasTabLifecycle {
	isCurrent(scope: ArchitectureScope): boolean;
	activate(graph: CanvasGraphSnapshot): Promise<boolean>;
	close(): void;
}

class PendingCanvasLayouts {
	readonly bundles = new Map<string, unknown>();
	readonly templates = new Map<string, TemplateLayoutSeed[]>();
}

/** Owns one architecture canvas and its webview state for the life of the tab. */

const LAYOUT_REQUEST_TIMEOUT_MS = 4000;
/** The service stops waiting after 12 seconds. */
const AGENT_CANVAS_TIMEOUT_MS = 8_000;

export class CloudForgeCanvasPanel implements Disposable {
	private panel: WebviewPanel | undefined;
	private ready = false;
	/** Kept so a reloaded Studio shows the deployment again without waiting for the next poll. */
	private deployment: DeploymentView | undefined;
	private cloudDrift: CloudDriftView | undefined;
	private dirty = false;
	private activation: Promise<boolean> | undefined;
	private readonly layoutRequests = new Map<string, { readonly resolve: (layout: Readonly<Record<string, unknown>> | undefined) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	private showSequence = 0;
	private graph: CanvasGraphSnapshot | undefined;
	private readonly saveReview = new SaveReview();
	private historyRequest = 0;
	private readonly schemaRequests = new Map<string, number>();
	private readonly draftRequests = new Map<string, number>();
	private saveActive = false;
	private session: { readonly steps: readonly CanvasSessionStep[]; readonly pins: readonly CanvasSessionPin[] } = { steps: [], pins: [] };

	/** The canvas step list and pins this session, as the Studio last reported them. */
	get sessionSteps(): { readonly steps: readonly CanvasSessionStep[]; readonly pins: readonly CanvasSessionPin[]; readonly architectureName?: string } {
		return { ...this.session, architectureName: this.graph?.architectureName };
	}

	jumpToStep(index: number): void {
		this.post({ type: 'jumpToStep', index });
	}

	openSessionPin(id: string): void {
		this.post({ type: 'openSessionPin', id });
	}
	private backupOffered = false;
	private notice: CanvasNotice | null = null;
	private pendingValidation: { readonly scope: 'architecture' | 'resource'; readonly nodeId?: string } | undefined;
	private pendingSelectNodeId: string | undefined;
	private pendingSelectFieldPath: string | undefined;
	private pendingOpenExport = false;
	private pendingOpenTemplates = false;
	private studioRestoreRequest: { requestId: number; workspaceId: string; architectureId: string; planToken?: string } | undefined;
	private pendingStartIntent: { readonly intent: CanvasStartIntent; readonly sketchId?: string } | undefined;
	private readonly disposables: Disposable[] = [];
	/** JSON documents opened from a resource argument, by file URI. */
	private readonly jsonDocuments = new Map<string, { readonly nodeId: string; readonly attribute: string }>();
	private jsonWatcher: Disposable | undefined;

	constructor(
		private readonly context: ExtensionContext,
		private readonly host: CanvasPanelHost,
		private readonly layouts = new PendingCanvasLayouts(),
		private readonly tab?: CanvasTabLifecycle,
	) { }

	get isOpen(): boolean {
		return this.panel !== undefined;
	}

	/** Studio edits not yet saved to Terraform. */
	get hasUnsavedChanges(): boolean {
		return this.dirty;
	}

	/** Offers a backup of unsaved edits once per tab, after the Studio has the graph. */
	private offerBackup(): void {
		const graph = this.graph;
		if (this.backupOffered || !graph || !this.ready || !this.host.takeCanvasBackup) {
			return;
		}
		this.backupOffered = true;
		void this.host.takeCanvasBackup(graph).then(backup => {
			if (backup && this.ready && this.isSameArchitecture(graph)) {
				this.post({ type: 'recoverCanvasBackup', files: backup.files, savedMs: backup.savedMs });
			}
		}, () => { });
	}

	/** A save preview or apply has started and the canvas has not finished it. */
	get hasSaveInFlight(): boolean {
		return this.saveActive;
	}

	get isFocused(): boolean {
		return this.panel?.active === true;
	}

	private async hasStudioAssets(): Promise<boolean> {
		const studioRoot = Uri.joinPath(this.context.extensionUri, 'media', 'studio');
		try {
			await Promise.all([
				workspace.fs.stat(Uri.joinPath(studioRoot, 'studio.js')),
				workspace.fs.stat(Uri.joinPath(studioRoot, 'studio.css')),
			]);
			return true;
		} catch {
			return false;
		}
	}

	private panelTitle(graph: CanvasGraphSnapshot | undefined): string {
		const title = graph?.architectureName ?? l10n.t('CloudForge Canvas');
		// Like an editor tab, a dot marks canvas changes not yet saved to the Terraform files.
		return this.dirty ? '\u25CF ' + title : title;
	}

	private setDirty(dirty: boolean): void {
		if (this.dirty === dirty) {
			return;
		}
		this.dirty = dirty;
		this.host.onDirtyChanged?.(this.graph, dirty);
		if (this.panel) {
			this.panel.title = this.panelTitle(this.graph);
			if (this.panel.active) {
				void commands.executeCommand('setContext', 'cloudforge.studioDirty', dirty);
			}
		}
	}

	/**
	 * Ctrl+S / Cmd+S while the canvas tab is active. Returns false when there is no ready canvas, so the
	 * caller can fall back to the editor's own save.
	 */
	requestSave(): boolean {
		if (!this.panel?.active || !this.ready) {
			return false;
		}
		this.post({ type: 'requestSave' });
		return true;
	}

	/** Opens or reveals the Architecture Canvas editor tab and shows the current graph. */
	show(graph: CanvasGraphSnapshot | undefined, preserveFocus: boolean): void {
		this.graph = graph;
		this.notice = null;
		const sequence = ++this.showSequence;
		void this.hasStudioAssets().then(available => {
			if (sequence !== this.showSequence) {
				return;
			}
			const panel = this.ensurePanel(preserveFocus, available);
			panel.title = this.panelTitle(this.graph);
			if (this.ready) {
				this.postCurrentState();
			}
		});
	}

	/** Brings the Architecture Canvas tab forward without reloading the diagram. */
	reveal(preserveFocus = false): void {
		if (!this.panel) {
			if (this.graph) {
				this.show(this.graph, false);
			}
			return;
		}
		this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, preserveFocus);
	}


	private catalogueRequest = 0;
	/** Replace the full inventory in one message, including providers that disappeared. */
	refreshCatalogueTypes(): void {
		if (!this.panel || !this.ready || !this.host.onLoadCatalogueTypes) { return; }
		const request = ++this.catalogueRequest;
		void this.host.onLoadCatalogueTypes().then(types => {
			if (this.ready && request === this.catalogueRequest) {
				this.post({ type: 'catalogueTypes', types });
			}
		}).catch(() => { });
	}

	/** Set for the next graph post, then cleared so a later file refresh rebases again. */
	private historyCheckpoint = false;
	/** Architecture revision already reloaded after a stale background read. */
	private staleReloadKey: string | undefined;

	/** A background read saw a moved file. Reload once for that revision and keep the previous report. */
	private async reloadStaleBackground(graph: CanvasGraphSnapshot, code: string): Promise<boolean> {
		if (code !== 'STALE_SOURCE') {
			return false;
		}
		if (shouldReloadStale(this.staleReloadKey, graph.workspaceId, graph.architectureId, graph.sourceRevision)) {
			this.staleReloadKey = staleReloadKey(graph.workspaceId, graph.architectureId, graph.sourceRevision);
			await this.refreshAfterStaleSource(graph);
		}
		return true;
	}

	/** Updates the open canvas without forcing it open if the user closed the tab. */
	updateIfOpen(graph: CanvasGraphSnapshot | undefined, options?: { readonly historyCheckpoint?: boolean }): void {
		const sameRevision = !!graph
			&& this.graph?.workspaceId === graph.workspaceId
			&& this.graph.architectureId === graph.architectureId
			&& this.graph.sourceRevision === graph.sourceRevision;
		this.graph = graph;
		// A second refresh of the same files keeps the notice. A new revision replaces it.
		if (!sameRevision) {
			this.notice = null;
		}
		this.historyCheckpoint = options?.historyCheckpoint === true;
		if (!this.panel) {
			return;
		}
		this.offerBackup();
		this.panel.title = this.panelTitle(graph);
		if (this.ready) {
			this.postCurrentState();
		}
	}

	/** Re-posts the start screen after the project or its architectures change while nothing is open. */
	refreshStartScreen(clear = false): void {
		if (this.panel && this.ready && !this.graph) {
			this.postCurrentState(clear);
		}
	}

	/** The active editor tab changed. This architecture's graph follows that file when the file is inside it. */
	reloadHistory(): void {
		void this.postRecoveryHistory();
	}

	private async postRecoveryHistory(): Promise<void> {
		const graph = this.graph;
		const token = ++this.historyRequest;
		if (!graph || !this.panel || !this.ready || !this.host.onListRecoveryHistory) {
			return;
		}
		const result = await this.host.onListRecoveryHistory(graph.workspaceId, graph.architectureId);
		if (!this.panel || !this.ready || this.graph !== graph || token !== this.historyRequest) {
			return;
		}
		this.post(result.ok
			? { type: 'recoveryHistory', ok: true, snapshots: result.snapshots, steps: result.steps, scope: result.scope }
			: { type: 'recoveryHistory', ok: false, snapshots: [], steps: [], message: result.message });
	}

	/** Mirrors a selection from the native `CloudForge Graph` tree into the canvas. */
	selectNode(nodeId: string | null): void {
		if (!this.panel || !this.ready) {
			return;
		}
		this.post({ type: 'selectNode', nodeId });
	}

	/** Sends a Stage 14 live editor-buffer projection (or fail-closed invalid diagnostic state) to the open canvas. */
	postLiveProjection(projection: CanvasLiveProjectionPayload): void {
		if (!this.panel || !this.ready || !this.graph) {
			return;
		}
		if (this.graph.workspaceId !== projection.workspaceId || this.graph.architectureId !== projection.architectureId) {
			return;
		}
		this.post({ type: 'liveProjection', projection });
	}

	/** Opens or reveals the Architecture Canvas and selects a specific resource node. */
	revealNode(graph: CanvasGraphSnapshot | undefined, nodeId: string, fieldPath?: string): void {
		this.pendingSelectFieldPath = fieldPath;
		if (!this.panel) {
			this.pendingSelectNodeId = nodeId;
			this.show(graph, false);
			return;
		}
		if (graph) {
			this.graph = graph;
			this.panel.title = this.panelTitle(graph);
		}
		this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, false);
		if (this.ready) {
			this.post(fieldPath ? { type: 'selectNode', nodeId, fieldPath } : { type: 'selectNode', nodeId });
			this.pendingSelectFieldPath = undefined;
		} else {
			this.pendingSelectNodeId = nodeId;
		}
	}

	/** Displays a stale, unavailable, or coverage notice inside the open canvas. */
	setNotice(notice: CanvasNotice | null): void {
		this.notice = notice;
		if (!this.panel || !this.ready) {
			return;
		}
		this.post({ type: 'notice', notice });
	}

	/** Synchronizes Canvas Focus Mode state into the open canvas topbar. */
	setFocusMode(active: boolean): void {
		if (!this.panel || !this.ready) {
			return;
		}
		this.post({ type: 'focusModeChanged', active });
	}

	/** Triggers a validation run inside the Architecture Canvas Webview. */
	postDirectoryLookup(architectureId:string, sourceRevision:string, typeName:string, selector:string, version:string): void {
		if (this.ready && this.graph?.architectureId === architectureId && this.graph.sourceRevision === sourceRevision) {
			this.post({ type: 'directoryLookup', architectureId, sourceRevision, typeName, selector, version });
		}
	}

	postCloudDrift(drift: CloudDriftView): void {
		this.cloudDrift = drift;
		if (this.ready) {
			this.post({ type: 'cloudDrift', drift });
		}
	}

	postDeployment(deployment: DeploymentView): void {
		this.deployment = deployment;
		// The cloud is as the files say again, so the last check is out of date.
		if (deployment.stage === 'succeeded') { this.cloudDrift = undefined; }
		if (this.ready) {
			this.post({ type: 'deployment', deployment });
		}
	}

	postDeployContext(context: CanvasDeployContext): void {
		if (this.ready) {
			this.post({ type: 'deployContext', ...context });
		}
	}

	triggerValidation(graph: CanvasGraphSnapshot | undefined, scope: 'architecture' | 'resource' = 'architecture', nodeId?: string): void {
		if (!this.panel) {
			this.show(graph, false);
		} else {
			this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, false);
		}
		if (this.ready) {
			this.post({ type: 'runValidation', scope, ...(nodeId ? { nodeId } : {}) });
		} else {
			this.pendingValidation = { scope, ...(nodeId ? { nodeId } : {}) };
		}
	}

	/** Opens the Architecture Canvas Export modal. */
	openExport(graph: CanvasGraphSnapshot | undefined): void {
		if (!this.panel) {
			this.show(graph, false);
		} else {
			this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, false);
		}
		if (this.ready) {
			this.post({ type: 'openExport' });
		} else {
			this.pendingOpenExport = true;
		}
	}

	/**
	 * Queues a bundle's canvas model for one architecture. It is sent with that architecture's next
	 * graph (or straight away when it is already showing), then dropped.
	 */
	seedBundleLayout(architectureId: string, architecture: unknown): void {
		this.layouts.bundles.set(architectureId, architecture);
		if (this.ready && this.graph?.architectureId === architectureId) {
			this.flushBundleLayout(architectureId);
		}
	}

	/**
	 * The canvas's layout.json for the open architecture, of every resource or only of the given
	 * addresses. Undefined when the canvas is not open on that architecture or does not answer.
	 */
	requestTemplateLayout(architectureId: string, addresses?: readonly string[]): Promise<Readonly<Record<string, unknown>> | undefined> {
		if (!this.panel || !this.ready || this.graph?.architectureId !== architectureId) {
			return Promise.resolve(undefined);
		}
		const requestId = randomBytes(12).toString('hex');
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				this.layoutRequests.delete(requestId);
				resolve(undefined);
			}, LAYOUT_REQUEST_TIMEOUT_MS);
			this.layoutRequests.set(requestId, { resolve, timer });
			this.post({ type: 'requestTemplateLayout', requestId, ...(addresses ? { addresses: [...addresses] } : {}) });
		});
	}

	/**
	 * Queues a template's layout for one architecture. It is sent with that architecture's next
	 * graph (the one that has the added resources), and the canvas lays it over them once.
	 */
	seedTemplateLayout(architectureId: string, seed: TemplateLayoutSeed): void {
		const queue = this.layouts.templates.get(architectureId) ?? [];
		this.layouts.templates.set(architectureId, [...queue.slice(-3), seed]);
		if (this.ready && this.graph?.architectureId === architectureId) {
			this.flushTemplateLayouts(architectureId);
		}
	}

	private flushTemplateLayouts(architectureId: string): void {
		const queue = this.layouts.templates.get(architectureId);
		if (!queue?.length) {
			return;
		}
		this.layouts.templates.delete(architectureId);
		for (const seed of queue) {
			this.post({ type: 'applyTemplateLayout', architectureId, templateName: seed.templateName, layout: seed.layout, remaps: { ...seed.remaps }, placement: seed.placement });
		}
	}

	private settleLayoutRequests(): void {
		for (const settle of [...this.agentCalls.values()]) { settle(undefined); }
		for (const [requestId, request] of this.layoutRequests) {
			clearTimeout(request.timer);
			request.resolve(undefined);
			this.layoutRequests.delete(requestId);
		}
	}

	private flushBundleLayout(architectureId: string): void {
		const layout = this.layouts.bundles.get(architectureId);
		if (layout !== undefined) {
			this.layouts.bundles.delete(architectureId);
			this.post({ type: 'applyBundleLayout', architecture: layout });
		}
	}

	/** Opens the start canvas on the New project setup page, a new quick sketch or a listed one. */
	startWith(intent: CanvasStartIntent, sketchId?: string): void {
		const start = { intent, ...(sketchId ? { sketchId } : {}) };
		if (!this.panel) {
			this.show(undefined, false);
		} else {
			this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, false);
		}
		if (this.ready) {
			this.post({ type: 'startIntent', ...start });
		} else {
			this.pendingStartIntent = start;
		}
	}

	private async postComponents(saved?: { readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }, message?: string): Promise<void> {
		const list = await this.host.components?.list() ?? { components: [] };
		if (this.panel && this.ready) {
			this.post({ type: 'componentList', ...list, ...(saved ? saved.ok ? { saved: saved.id } : { message: saved.message } : message ? { message } : {}) });
		}
	}

	private async postSketchList(): Promise<void> {
		const lists = await this.host.sketches?.list();
		if (lists && this.panel && this.ready && !this.graph) {
			this.post({ type: 'sketchList', sketches: lists.sketches, deleted: lists.deleted });
		}
	}

	/** Opens the Offline Multi-Cloud Template Library Gallery inside the Architecture Canvas. */
	openTemplates(graph: CanvasGraphSnapshot | undefined): void {
		if (!this.panel) {
			this.show(graph, false);
		} else {
			this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, false);
		}
		if (this.ready) {
			this.post({ type: 'openTemplates' });
		} else {
			this.pendingOpenTemplates = true;
		}
	}

	organiseImportedFile(architectureId: string, fileName: string): void {
		if (this.graph?.architectureId !== architectureId || !this.panel) { return; }
		this.panel.reveal(undefined, false);
		this.post({ type: 'organiseImportedFile', fileName });
	}

	/** Cancels the active validation run in both the Rust service and the Architecture Canvas Webview. */
	cancelValidation(): void {
		this.pendingValidation = undefined;
		void this.host.onCancelValidation?.();
		if (!this.panel || !this.ready) {
			return;
		}
		this.post({ type: 'cancelValidation' });
	}

	private ensurePanel(preserveFocus: boolean, studioAvailable: boolean): WebviewPanel {
		if (this.panel) {
			this.panel.reveal(this.panel.viewColumn ?? ViewColumn.One, preserveFocus);
			return this.panel;
		}
		const mediaRoot = Uri.joinPath(this.context.extensionUri, 'media');
		const panel = window.createWebviewPanel(
			'cloudforge.architectureCanvas',
			this.panelTitle(this.graph),
			{ viewColumn: ViewColumn.One, preserveFocus },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [mediaRoot],
			}
		);
		this.panel = panel;
		panel.iconPath = Uri.joinPath(this.context.extensionUri, 'resources', 'brand', 'cloudforge-editor.svg');
		this.ready = false;
		panel.webview.html = this.buildHtml(panel.webview, studioAvailable);

		const messageListener = panel.webview.onDidReceiveMessage(raw => {
			void this.handleMessage(raw);
		});
		const visibilityListener = panel.onDidChangeViewState(({ webviewPanel }) => {
			if (webviewPanel.active) {
				void commands.executeCommand('setContext', 'cloudforge.studioDirty', this.dirty);
				void this.ensureActiveScope();
			}
		});
		const disposeListener = panel.onDidDispose(() => {
			if (this.graph) { this.host.onCanvasChecks?.(this.graph, []); }
			messageListener.dispose();
			visibilityListener.dispose();
			disposeListener.dispose();
			if (!this.tab) {
				// The start canvas: a sketch that was not saved goes with its tab.
				void this.host.sketches?.close();
			}
			if (this.panel === panel) {
				if (this.graph) {
					this.host.onCanvasClosed?.(this.graph);
					this.backupOffered = false;
				}
				this.panel = undefined;
				this.ready = false;
				this.settleLayoutRequests();
				this.pendingValidation = undefined;
				this.setDirty(false);
				this.saveActive = false;
				this.pendingSelectNodeId = undefined;
				this.pendingSelectFieldPath = undefined;
				this.pendingOpenExport = false;
				this.pendingOpenTemplates = false;
				this.pendingStartIntent = undefined;
				if (!this.graph || !this.tab || this.tab.isCurrent(this.graph)) {
					void this.host.onCancelValidation?.();
					if (this.host.isFocusModeActive?.()) {
						void this.host.onToggleFocusMode?.(false);
					}
				}
				this.tab?.close();
			}
		});
		return panel;
	}

	private ensureActiveScope(): boolean | Promise<boolean> {
		const graph = this.graph;
		const tab = this.tab;
		if (!graph || !tab || tab.isCurrent(graph)) {
			return true;
		}
		if (!this.panel?.active) {
			return false;
		}
		// After a reconnect the tab is rebound to the architecture's new ids, so check the graph it now holds.
		return this.activation ??= tab.activate(graph).then(() => tab.isCurrent(this.graph ?? graph), () => false).then(ready => {
			if (!ready) {
				this.setNotice({ kind: 'unavailable', message: l10n.t('Open this architecture from the current project to reconnect its tab.') });
			}
			return ready;
		}).finally(() => { this.activation = undefined; });
	}

	/**
	 * The files moved. Reload this architecture without a history checkpoint,
	 * so Studio rebases and unsaved canvas edits stay. The notice is set after
	 * the reload because updateIfOpen clears the previous notice.
	 */
	private async refreshAfterStaleSource(graph: CanvasGraphSnapshot): Promise<string | undefined> {
		await this.host.onRefresh(graph.workspaceId, graph.architectureId);
		if (!this.panel || !this.ready) {
			return undefined;
		}
		const outcome = staleRefreshOutcome(graph, this.graph);
		if (outcome === 'left') {
			return undefined;
		}
		const message = l10n.t(staleUserMessage(outcome === 'refreshed'));
		this.setNotice({ kind: 'stale', message });
		return message;
	}

	private isSameGraph(graph: CanvasGraphSnapshot): boolean {
		return this.panel !== undefined
			&& this.ready
			&& this.graph?.workspaceId === graph.workspaceId
			&& this.graph?.architectureId === graph.architectureId
			&& this.graph?.sourceRevision === graph.sourceRevision;
	}

	private async reviewSave(graph: CanvasGraphSnapshot, token: string, target?: string, auto = false): Promise<DraftSaveError | undefined> {
		const result = await this.saveReview.check(token, graph.sourceRevision, target, auto, async files => {
			const confirm = l10n.t('Save removals');
			const choice = await window.showWarningMessage(l10n.t('This save removes content and may leave a file empty.'),
				{ modal: true, detail: files.join('\n') }, confirm);
			return choice === confirm;
		});
		if (result === 'stale' || !this.isSameArchitecture(graph) || this.graph?.sourceRevision !== graph.sourceRevision) {
			return { code: 'STALE_SOURCE', message: l10n.t('Preview the current draft again before saving.') };
		}
		if (result === 'pause') {
			return { code: 'REVIEW_REQUIRED', message: l10n.t('Automatic save paused to prevent removal. Use Save to review the draft.') };
		}
		if (result === 'cancel') {
			return { code: 'CANCELLED', message: l10n.t('Save cancelled. Preview the draft again to retry.') };
		}
		return undefined;
	}

	private isSameArchitecture(graph: CanvasGraphSnapshot): boolean {
		return this.panel !== undefined
			&& this.ready
			&& this.graph?.workspaceId === graph.workspaceId
			&& this.graph?.architectureId === graph.architectureId;
	}

	private readonly regionRequest = { azure: 0, aws: 0, google: 0 };

	private async refreshRegions(provider: 'azure' | 'aws' | 'google'): Promise<void> {
		const graph = this.graph;
		if (!this.ready || !graph || !this.host.onLoadLiveRegions) { return; }
		const request = ++this.regionRequest[provider];
		const fallback = { provider, source: 'bundledPublicFallback' as const, refreshedAt: '', stale: false, isFallback: true, regions: [] };
		this.post({ type: 'cloudRegions', data: { ...fallback, discovery: 'loading' } });
		const data = await this.host.onLoadLiveRegions(graph.workspaceId, provider).catch(() => ({ ...fallback, discovery: 'failed' as const }));
		if (this.ready && request === this.regionRequest[provider] && this.graph?.workspaceId === graph.workspaceId && this.graph.architectureId === graph.architectureId) {
			this.post({ type: 'cloudRegions', data });
		}
	}

	private readonly offeringGeneration = { azure: 0, aws: 0, google: 0 };
	/** Inspector and architecture-list amounts (`resourceCosts`), separate from the canvas badges below. */
	private resourceCosts: readonly { readonly address: string; readonly label: string }[] = [];

	showCostBadges(badges: readonly { readonly address: string; readonly label: string }[]): void {
		this.resourceCosts = badges;
		this.post({ type: 'resourceCosts', badges });
	}

	private costBadges: CanvasCostBadges | null | undefined;

	/** FinOps badges for this tab's saved files; kept so a reloaded webview gets them again. */
	setCostBadges(data: CanvasCostBadges | null): void {
		this.costBadges = data;
		if (this.ready) {
			this.post({ type: 'costBadges', data });
		}
	}

	showStudioState(message: import('./studioAi.ts').StudioState): void {
		if (this.ready) { this.post(message); }
	}

	private guidedPreview?: import('./protocol.ts').GuidedPreview | null;

	setGuidedPreview(data: import('./protocol.ts').GuidedPreview | null): void {
		this.guidedPreview = data;
		if (this.ready) { this.post({ type: 'guidedPreview', data }); }
	}

	private canvasComments: CanvasComments | null | undefined;

	/** AI Studio comment pins for this tab; kept so a reloaded webview gets them again. */
	setCanvasComments(data: CanvasComments | null): void {
		this.canvasComments = data;
		if (this.ready) {
			this.post({ type: 'canvasComments', data });
		}
	}

	private agents: CanvasAgents = { marks: [], renamed: [] };

	/** The blocks agents hold or just changed. Renames stay known, so the next refresh keeps every position. */
	setCanvasAgents(data: CanvasAgents): void {
		this.agents = data;
		if (this.ready) { this.post({ type: 'canvasAgents', marks: data.marks }); }
	}

	private readonly agentCalls = new Map<string, (answer: Readonly<Record<string, unknown>> | undefined) => void>();

	/** Hands an agent's request to the drawing; `undefined` when it is not there to answer. */
	agentCanvas(call: AgentCanvasCall): Promise<Readonly<Record<string, unknown>> | undefined> {
		if (!this.ready || !this.graph) { return Promise.resolve(undefined); }
		const requestId = randomBytes(12).toString('hex');
		return new Promise(resolve => {
			const settle = (answer: Readonly<Record<string, unknown>> | undefined) => { clearTimeout(timer); this.agentCalls.delete(requestId); resolve(answer); };
			const timer = setTimeout(settle, AGENT_CANVAS_TIMEOUT_MS, undefined);
			this.agentCalls.set(requestId, settle);
			this.post({ type: 'agentCanvas', requestId, ...call });
		});
	}

	invalidateOfferings(provider?: 'azure' | 'aws' | 'google'): void {
		for (const cloud of ['azure', 'aws', 'google'] as const) {
			if (!provider || provider === cloud) { this.offeringGeneration[cloud]++; this.regionRequest[cloud]++; }
		}
		this.post({ type: 'invalidateOfferings', provider });
		if (provider) { void this.refreshRegions(provider); }
	}

	private async handleMessage(raw: unknown): Promise<void> {
		const message = parseWebviewMessage(raw);
		if (!message) {
			return;
		}
		if (message.type !== 'ready' && message.type !== 'dirtyState' && message.type !== 'canvasChecks' && message.type !== 'saveActivity' && message.type !== 'sessionSteps' && message.type !== 'canvasBackup' && message.type !== 'canvasPicture' && message.type !== 'viewState' && message.type !== 'templateLayout') {
			const ready = this.ensureActiveScope();
			if (ready !== true && !await ready) {
				return;
			}
		}
		switch (message.type) {
			case 'ready':
				this.ready = true;
				this.postCurrentState();
				if (this.resourceCosts.length > 0) {
					this.post({ type: 'resourceCosts', badges: this.resourceCosts });
				}
				if (this.costBadges !== undefined) {
					this.post({ type: 'costBadges', data: this.costBadges });
				}
				if (this.guidedPreview) { this.post({ type: 'guidedPreview', data: this.guidedPreview }); }
				if (this.canvasComments !== undefined) {
					this.post({ type: 'canvasComments', data: this.canvasComments });
				}
				if (this.agents.marks.length) { this.post({ type: 'canvasAgents', marks: this.agents.marks }); }
				if (this.graph) {
					this.host.onCanvasReady?.(this.graph);
				}
				this.offerBackup();
				if (this.deployment) {
					this.post({ type: 'deployment', deployment: this.deployment });
				}
				if (this.cloudDrift) {
					this.post({ type: 'cloudDrift', drift: this.cloudDrift });
				}
				this.post({ type: 'focusModeChanged', active: !!this.host.isFocusModeActive?.() });
				if (this.pendingSelectNodeId) {
					const selectId = this.pendingSelectNodeId;
					const fieldPath = this.pendingSelectFieldPath;
					this.pendingSelectNodeId = undefined;
					this.pendingSelectFieldPath = undefined;
					this.post(fieldPath ? { type: 'selectNode', nodeId: selectId, fieldPath } : { type: 'selectNode', nodeId: selectId });
				}
				if (this.host.onLoadCatalogueSnapshots) {
					void this.host.onLoadCatalogueSnapshots().then(snapshots => {
						if (this.ready && snapshots.length > 0) {
							this.post({ type: 'catalogueSnapshots', snapshots });
						}
					}).catch(() => { });
				}
				this.refreshCatalogueTypes();
				if (this.host.onLoadCloudRegions) {
					for (const provider of ['azure', 'aws', 'google'] as const) {
						const request = this.regionRequest[provider];
						void this.host.onLoadCloudRegions(provider).then(data => {
							if (this.ready && request === this.regionRequest[provider] && data && data.regions.length > 0) {
								this.post({ type: 'cloudRegions', data });
							}
						}).catch(() => { });
					}
				}
				if (this.host.onDetectEngines) {
					void this.host.onDetectEngines().then(engines => {
						if (this.ready) {
							this.post({ type: 'detectedEngines', engines });
						}
					}).catch(() => { });
				}
				if (this.pendingValidation) {
					const pending = this.pendingValidation;
					this.pendingValidation = undefined;
					this.post({ type: 'runValidation', scope: pending.scope, ...(pending.nodeId ? { nodeId: pending.nodeId } : {}) });
				}
				if (this.pendingOpenExport) {
					this.pendingOpenExport = false;
					this.post({ type: 'openExport' });
				}
				if (this.pendingOpenTemplates) {
					this.pendingOpenTemplates = false;
					this.post({ type: 'openTemplates' });
				}
				if (this.pendingStartIntent && !this.graph) {
					this.post({ type: 'startIntent', ...this.pendingStartIntent });
				} else if (!this.graph) {
					// Moving the tab to another window loads its page again: show the same sketch there.
					void this.host.sketches?.current().then(open => {
						if (open && this.panel && this.ready && !this.graph) {
							this.post({ type: 'sketchLoaded', ...open });
						}
					}).catch(() => { });
				}
				this.pendingStartIntent = undefined;
				return;
			case 'selectNode':
				this.host.onSelectNode(message.nodeId);
				return;
			case 'dirtyState':
				this.setDirty(message.dirty);
				return;
			case 'saveActivity':
				this.saveActive = message.active;
				return;
			case 'sessionSteps':
				this.session = { steps: message.steps, pins: message.pins };
				this.host.onSessionSteps?.();
				return;
			case 'canvasPicture':
				if (this.graph?.architectureId === message.architectureId) {
					this.host.onCanvasPicture?.(this.graph, Buffer.from(message.content, 'base64'));
				}
				return;
			case 'canvasBackup':
				if (this.graph) {
					this.host.onCanvasBackup?.(this.graph, message.files, message.recovered === true);
				}
				return;
			case 'canvasChecks':
				if (this.graph) {
					this.host.onCanvasChecks?.(this.graph, message.findings);
				}
				return;
			case 'viewState':
				if (this.graph) {
					await this.saveViewState(this.graph, message.state);
					this.host.onViewStateSaved?.(this.graph, message.state);
				}
				return;
			case 'refresh':
				if (this.graph) {
					await this.host.onRefresh(this.graph.workspaceId, this.graph.architectureId);
				}
				return;
			case 'toggleFocusMode': {
				if (this.host.onToggleFocusMode) {
					const active = await this.host.onToggleFocusMode(message.active);
					if (this.panel && this.ready) {
						this.post({ type: 'focusModeChanged', active });
					}
				}
				return;
			}
			case 'requestValidation': {
				const graph = this.graph;
				if (!graph) {
					return;
				}
				if (!this.host.onRequestValidation) {
					this.post({ type: 'runValidation', scope: message.scope, ...(message.nodeId ? { nodeId: message.nodeId } : {}), localOnly: true });
					return;
				}
				const outcome = await this.host.onRequestValidation(graph, message.scope, message.nodeId, run => {
					if (this.isSameArchitecture(graph)) {
						this.post({ type: 'validationRunUpdate', run });
					}
				});
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (outcome.errorCode === 'STALE_SOURCE') {
					await this.refreshAfterStaleSource(graph);
				} else if (outcome.errorCode === 'WORKSPACE_UNAVAILABLE' || outcome.errorCode === 'SCOPE_DENIED') {
					this.setNotice({
						kind: 'unavailable',
						message: l10n.t('This architecture scope is no longer active. Reopen or refresh the project to validate it.'),
					});
				} else if (!outcome.handled) {
					this.post({ type: 'runValidation', scope: message.scope, ...(message.nodeId ? { nodeId: message.nodeId } : {}), localOnly: true });
				}
				return;
			}
			case 'cancelValidation':
				await this.host.onCancelValidation?.();
				return;
			case 'requestDraftSavePreview': {
				const graph = this.graph;
				if (!graph || !this.host.onPreviewDraftSave) {
					this.post({
						type: 'draftSavePreview',
						result: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: l10n.t('Guarded draft save is not available in this window.') } },
					});
					return;
				}
				const result = await this.host.onPreviewDraftSave(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.fileName,
					message.contents,
					message.removeAddresses,
					message.renames,
					message.baseContents,
					message.focusedOnly
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!result.ok && result.error.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					this.post({ type: 'draftSavePreview', result: notice ? { ...result, error: { ...result.error, message: notice } } : result });
					return;
				}
				if (result.ok) { this.saveReview.remember(result.preview); }
				this.post({ type: 'draftSavePreview', result });
				return;
			}
			case 'applyDraftSave': {
				const graph = this.graph;
				if (!graph || !this.host.onApplyDraftSave) {
					this.post({
						type: 'draftSaveApplied',
						result: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: l10n.t('Guarded draft save is not available in this window.') } },
					});
					return;
				}
				const error = await this.reviewSave(graph, message.previewToken, message.fileName, message.auto);
				if (error) {
					this.post({ type: 'draftSaveApplied', result: { ok: false, error } });
					return;
				}
				if (message.auto) {
					this.host.onAutoWrite?.(graph);
				}
				const result = await this.host.onApplyDraftSave(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.fileName,
					message.contents,
					message.previewToken
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!result.ok) {
					if (result.error.code === 'STALE_SOURCE') {
						const notice = await this.refreshAfterStaleSource(graph);
						this.post({ type: 'draftSaveApplied', result: notice ? { ...result, error: { ...result.error, message: notice } } : result });
						return;
					}
					this.post({ type: 'draftSaveApplied', result });
					return;
				}
				// Post draftSaveApplied before pushing the refreshed graph so Studio closes the
				// save dialog and records the saved files before projecting the new sourceRevision.
				this.post({ type: 'draftSaveApplied', result: { ok: true, applied: result.applied } });
				if (result.refreshedGraph) {
					this.updateIfOpen(result.refreshedGraph);
					if (result.notice) {
						this.setNotice(result.notice);
					}
				} else {
					await this.host.onRefresh(graph.workspaceId, graph.architectureId);
				}
				return;
			}
			case 'requestSaveAllPreview': {
				const graph = this.graph;
				if (!graph || !this.host.onPreviewSaveAll) {
					this.post({
						type: 'saveAllPreview',
						result: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: l10n.t('Saving several files at once is not available in this window.') } },
					});
					return;
				}
				const result = await this.host.onPreviewSaveAll(graph.workspaceId, graph.architectureId, graph.sourceRevision, message.files);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!result.ok && result.error.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					this.post({ type: 'saveAllPreview', result: notice ? { ...result, error: { ...result.error, message: notice } } : result });
					return;
				}
				if (result.ok) { this.saveReview.remember(result.preview); }
				this.post({ type: 'saveAllPreview', result });
				return;
			}
			case 'requestBlockMovePreview': {
				const graph = this.graph;
				if (!graph || !this.host.onPreviewBlockMoves) {
					this.post({
						type: 'blockMovePreview',
						result: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: l10n.t('Organising files is not available in this window.') } },
					});
					return;
				}
				const result = await this.host.onPreviewBlockMoves(graph.workspaceId, graph.architectureId, graph.sourceRevision, message.moves);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!result.ok && result.error.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					this.post({ type: 'blockMovePreview', result: notice ? { ...result, error: { ...result.error, message: notice } } : result });
					return;
				}
				if (result.ok) { this.saveReview.remember(result.preview); }
				this.post({ type: 'blockMovePreview', result });
				return;
			}
			case 'applySaveAll': {
				const graph = this.graph;
				if (!graph || !this.host.onApplySaveAll) {
					this.post({
						type: 'saveAllApplied',
						result: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: l10n.t('Saving several files at once is not available in this window.') } },
					});
					return;
				}
				const error = await this.reviewSave(graph, message.previewToken);
				if (error) {
					this.post({ type: 'saveAllApplied', result: { ok: false, error } });
					return;
				}
				const result = await this.host.onApplySaveAll(graph.workspaceId, graph.architectureId, graph.sourceRevision, message.previewToken);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!result.ok) {
					if (result.error.code === 'STALE_SOURCE') {
						const notice = await this.refreshAfterStaleSource(graph);
						this.post({ type: 'saveAllApplied', result: notice ? { ...result, error: { ...result.error, message: notice } } : result });
						return;
					}
					this.post({ type: 'saveAllApplied', result });
					return;
				}
				// Post saveAllApplied before pushing the refreshed graph so Studio closes the
				// save dialog and records the saved files before projecting the new sourceRevision.
				this.post({ type: 'saveAllApplied', result: { ok: true, applied: result.applied } });
				if (result.refreshedGraph) {
					this.updateIfOpen(result.refreshedGraph);
					if (result.notice) {
						this.setNotice(result.notice);
					}
				} else {
					await this.host.onRefresh(graph.workspaceId, graph.architectureId);
				}
				return;
			}
			case 'requestSchema': {
				const graph = this.graph;
				const key = message.kind + ':' + message.typeName;
				const request = (this.schemaRequests.get(key) ?? 0) + 1;
				this.schemaRequests.set(key, request);
				if (!this.host.onLoadResourceSchema) {
					this.post({ type: 'liveSchema', kind: message.kind, typeName: message.typeName, schema: null });
					return;
				}
				const schema = await this.host.onLoadResourceSchema(message.kind, message.typeName);
				if (this.panel && this.ready && this.graph === graph && this.schemaRequests.get(key) === request) {
					this.post({ type: 'liveSchema', kind: message.kind, typeName: message.typeName, schema });
				}
				return;
			}
			case 'requestModule': {
				const graph = this.graph;
				if (!graph || !this.host.onReadModule) {
					this.post({
						type: 'moduleInspection',
						modulePath: message.modulePath,
						inspection: null,
						error: l10n.t('Module inspection is not available in this window.'),
					});
					return;
				}
				const outcome = await this.host.onReadModule(graph.workspaceId, graph.architectureId, graph.sourceRevision, message.modulePath);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'moduleInspection', modulePath: message.modulePath, inspection: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'moduleInspection', modulePath: message.modulePath, inspection: outcome.inspection });
				} else {
					this.post({ type: 'moduleInspection', modulePath: message.modulePath, inspection: null, error: outcome.message });
				}
				return;
			}
			case 'requestAzureVmPrices': {
				if (!this.host.onLoadAzureVmPrices) {
					return;
				}
				const graph = this.graph;
				const payload = await this.host.onLoadAzureVmPrices(message.location, message.refresh);
				if (!graph || this.isSameGraph(graph)) {
					this.post({ type: 'azureVmPrices', data: payload });
				}
				return;
			}
			case 'requestLiveRegions':
				await this.refreshRegions(message.provider);
				return;
			case 'requestAzureVmSizes': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureVmSizes) {
					this.post({
						type: 'azureVmSizes',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure VM SKU discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							skus: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureVmSizes(graph.workspaceId, message.location, message.refresh);
				if (this.panel && this.ready && vmSizeListStillCurrent(
					{ workspaceId: graph.workspaceId, architectureId: graph.architectureId, generation },
					{ workspaceId: this.graph?.workspaceId, architectureId: this.graph?.architectureId, generation: this.offeringGeneration.azure },
				)) {
					this.post({ type: 'azureVmSizes', data: payload });
				}
				return;
			}
			case 'requestAzureAksVersions': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureAksVersions) {
					this.post({
						type: 'azureAksVersions',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure AKS version discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							versions: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureAksVersions(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureAksVersions', data: payload });
				}
				return;
			}
			case 'requestAzureDiskSkus': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureDiskSkus) {
					this.post({
						type: 'azureDiskSkus',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure Managed Disk SKU discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							skus: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureDiskSkus(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureDiskSkus', data: payload });
				}
				return;
			}
			case 'requestAzureVmImages': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureVmImages) {
					this.post({
						type: 'azureVmImages',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure VM image discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							images: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureVmImages(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureVmImages', data: payload });
				}
				return;
			}
			case 'requestAwsInstanceTypes': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAwsInstanceTypes) {
					this.post({
						type: 'awsInstanceTypes',
						data: {
							status: 'failed',
							detail: l10n.t('Live AWS EC2 instance type discovery is not available in this window.'),
							region: message.region,
							refreshedAt: new Date().toISOString(),
							instanceTypes: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.aws;
				const payload = await this.host.onLoadAwsInstanceTypes(graph.workspaceId, message.region, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.aws) {
					this.post({ type: 'awsInstanceTypes', data: payload });
				}
				return;
			}
			case 'requestAwsEksVersions': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAwsEksVersions) {
					this.post({
						type: 'awsEksVersions',
						data: {
							status: 'failed',
							detail: l10n.t('Live AWS EKS version discovery is not available in this window.'),
							region: message.region,
							refreshedAt: new Date().toISOString(),
							versions: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.aws;
				const payload = await this.host.onLoadAwsEksVersions(graph.workspaceId, message.region, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.aws) {
					this.post({ type: 'awsEksVersions', data: payload });
				}
				return;
			}
			case 'requestGcpMachineTypes': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadGcpMachineTypes) {
					this.post({
						type: 'gcpMachineTypes',
						data: {
							status: 'failed',
							detail: l10n.t('Live GCP machine type discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							machineTypes: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.google;
				const payload = await this.host.onLoadGcpMachineTypes(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.google) {
					this.post({ type: 'gcpMachineTypes', data: payload });
				}
				return;
			}
			case 'requestGcpGkeVersions': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadGcpGkeVersions) {
					this.post({
						type: 'gcpGkeVersions',
						data: {
							status: 'failed',
							detail: l10n.t('Live GCP GKE version discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							versions: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.google;
				const payload = await this.host.onLoadGcpGkeVersions(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.google) {
					this.post({ type: 'gcpGkeVersions', data: payload });
				}
				return;
			}
			case 'requestAzurePostgresSkus': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzurePostgresSkus) {
					this.post({
						type: 'azurePostgresSkus',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure PostgreSQL SKU discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							skus: [],
							versions: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzurePostgresSkus(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azurePostgresSkus', data: payload });
				}
				return;
			}
			case 'requestAwsRdsOfferings': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAwsRdsOfferings) {
					this.post({
						type: 'awsRdsOfferings',
						data: {
							status: 'failed',
							detail: l10n.t('Live AWS RDS offering discovery is not available in this window.'),
							region: message.region,
							engine: message.engine,
							refreshedAt: new Date().toISOString(),
							instanceClasses: [],
							versions: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.aws;
				const payload = await this.host.onLoadAwsRdsOfferings(graph.workspaceId, message.region, message.engine, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.aws) {
					this.post({ type: 'awsRdsOfferings', data: payload });
				}
				return;
			}
			case 'requestGcpSqlTiers': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadGcpSqlTiers) {
					this.post({
						type: 'gcpSqlTiers',
						data: {
							status: 'failed',
							detail: l10n.t('Live GCP Cloud SQL tier discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							tiers: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.google;
				const payload = await this.host.onLoadGcpSqlTiers(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.google) {
					this.post({ type: 'gcpSqlTiers', data: payload });
				}
				return;
			}
			case 'requestAzureStorageSkus': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureStorageSkus) {
					this.post({
						type: 'azureStorageSkus',
						data: {
							status: 'failed',
							detail: l10n.t('Live Azure Storage SKU discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							skus: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureStorageSkus(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureStorageSkus', data: payload });
				}
				return;
			}
			case 'requestAwsAvailabilityZones': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAwsAvailabilityZones) {
					this.post({
						type: 'awsAvailabilityZones',
						data: {
							status: 'failed',
							detail: l10n.t('Live AWS Availability Zone discovery is not available in this window.'),
							region: message.region,
							refreshedAt: new Date().toISOString(),
							zones: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.aws;
				const payload = await this.host.onLoadAwsAvailabilityZones(graph.workspaceId, message.region, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.aws) {
					this.post({ type: 'awsAvailabilityZones', data: payload });
				}
				return;
			}
			case 'requestGcpZones': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadGcpZones) {
					this.post({
						type: 'gcpZones',
						data: {
							status: 'failed',
							detail: l10n.t('Live GCP zone discovery is not available in this window.'),
							location: message.location,
							refreshedAt: new Date().toISOString(),
							zones: [],
							truncated: false,
						},
					});
					return;
				}
				const generation = this.offeringGeneration.google;
				const payload = await this.host.onLoadGcpZones(graph.workspaceId, message.location, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.google) {
					this.post({ type: 'gcpZones', data: payload });
				}
				return;
			}
			case 'requestAzureResourceGroups': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureResourceGroups) {
					this.post({
						type: 'azureResourceGroups',
						data: { status: 'failed', detail: l10n.t('Live Azure Resource Group inventory is not available in this window.'), refreshedAt: new Date().toISOString(), groups: [], truncated: false },
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureResourceGroups(graph.workspaceId, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureResourceGroups', data: payload });
				}
				return;
			}
			case 'requestAzureExistingResources': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAzureExistingResources) {
					this.post({
						type: 'azureExistingResources',
						data: { status: 'failed', detail: l10n.t('Existing Azure resources cannot be listed in this window.'), resourceType: message.resourceType, refreshedAt: new Date().toISOString(), resources: [], truncated: false },
					});
					return;
				}
				const generation = this.offeringGeneration.azure;
				const payload = await this.host.onLoadAzureExistingResources(graph.workspaceId, message.resourceType, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.azure) {
					this.post({ type: 'azureExistingResources', data: payload });
				}
				return;
			}
			case 'requestAwsVpcs': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadAwsVpcs) {
					this.post({
						type: 'awsVpcs',
						data: { status: 'failed', detail: l10n.t('Live AWS VPC inventory is not available in this window.'), region: message.region, refreshedAt: new Date().toISOString(), vpcs: [], truncated: false },
					});
					return;
				}
				const generation = this.offeringGeneration.aws;
				const payload = await this.host.onLoadAwsVpcs(graph.workspaceId, message.region, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.aws) {
					this.post({ type: 'awsVpcs', data: payload });
				}
				return;
			}
			case 'requestGcpNetworks': {
				const graph = this.graph;
				if (!graph || !this.host.onLoadGcpNetworks) {
					this.post({
						type: 'gcpNetworks',
						data: { status: 'failed', detail: l10n.t('Live GCP Network inventory is not available in this window.'), refreshedAt: new Date().toISOString(), networks: [], truncated: false },
					});
					return;
				}
				const generation = this.offeringGeneration.google;
				const payload = await this.host.onLoadGcpNetworks(graph.workspaceId, message.refresh);
				if (this.isSameGraph(graph) && generation === this.offeringGeneration.google) {
					this.post({ type: 'gcpNetworks', data: payload });
				}
				return;
			}
			case 'requestSchemaDiff': {
				const graph = this.graph;
				if (!graph || !this.host.onDiffCatalogueSnapshots) {
					this.post({ type: 'schemaDiffReport', report: null, error: l10n.t('Provider schema diffing is not available in this window.') });
					return;
				}
				const outcome = await this.host.onDiffCatalogueSnapshots(
					message.fromKey,
					message.toKey,
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'schemaDiffReport', report: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'schemaDiffReport', report: outcome.report });
				} else {
					this.post({ type: 'schemaDiffReport', report: null, error: outcome.message });
				}
				return;
			}
			case 'requestEngineValidate': {
				const graph = this.graph;
				if (!graph || !this.host.onRunEngineValidate) {
					this.post({ type: 'engineValidateReport', report: null, error: l10n.t('Local CLI engine validation is not available in this window.') });
					return;
				}
				const outcome = await this.host.onRunEngineValidate(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.engine
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'engineValidateReport', report: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'engineValidateReport', report: outcome.report });
				} else {
					this.post({ type: 'engineValidateReport', report: null, error: outcome.message });
				}
				return;
			}
			case 'requestEnginePlan': {
				const graph = this.graph;
				if (!graph || !this.host.onRunEnginePlan) {
					this.post({ type: 'enginePlanReport', report: null, error: l10n.t('Local CLI plan capture is not available in this window.') });
					return;
				}
				const outcome = await this.host.onRunEnginePlan(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.engine,
					message.varFile
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'enginePlanReport', report: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'enginePlanReport', report: outcome.report });
				} else {
					this.post({ type: 'enginePlanReport', report: null, error: outcome.message });
				}
				return;
			}
			case 'requestEngineInit': {
				const graph = this.graph;
				if (!graph || !this.host.onRunEngineInit) {
					this.post({ type: 'engineInitOfflineReport', report: null, error: l10n.t('Provider initialization is not available in this window.') });
					return;
				}
				const outcome = await this.host.onRunEngineInit(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.engine
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'engineInitOfflineReport', report: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'engineInitOfflineReport', report: outcome.report });
				} else {
					this.post({ type: 'engineInitOfflineReport', report: null, error: outcome.code === 'CANCELLED' ? undefined : outcome.message });
				}
				return;
			}
			case 'requestEngineInitOffline': {
				const graph = this.graph;
				if (!graph || !this.host.onRunEngineInitOffline) {
					this.post({ type: 'engineInitOfflineReport', report: null, error: l10n.t('Offline mirror initialization is not available in this window.') });
					return;
				}
				const outcome = await this.host.onRunEngineInitOffline(
					graph.workspaceId,
					graph.architectureId,
					graph.sourceRevision,
					message.engine
				);
				if (!this.isSameArchitecture(graph)) {
					return;
				}
				if (!outcome.ok && outcome.code === 'STALE_SOURCE') {
					const notice = await this.refreshAfterStaleSource(graph);
					if (notice) {
						this.post({ type: 'engineInitOfflineReport', report: null, error: notice });
					}
					return;
				}
				if (outcome.ok) {
					this.post({ type: 'engineInitOfflineReport', report: outcome.report });
				} else {
					this.post({ type: 'engineInitOfflineReport', report: null, error: outcome.message });
				}
				return;
			}
			case 'keepPage':
				await this.host.onKeepPage?.(message.page);
				return;
			case 'exportArtifact': {
				if (!this.host.onExportArtifact) {
					this.post({ type: 'exportResult', ok: false, message: l10n.t('Export is not available in this window.') });
					return;
				}
				const result = await this.host.onExportArtifact(
					message.format,
					message.suggestedFileName,
					message.content,
					message.encoding
				);
				if (this.panel && this.ready) {
					this.post({ type: 'exportResult', ok: result.ok, message: result.message });
				}
				return;
			}
			case 'startAction': {
				await this.host.onStartAction?.(message.action, message.architectureId);
				return;
			}
			case 'sketchSave': {
				const sketches = this.host.sketches;
				if (!sketches || this.graph) {
					return;
				}
				const result = await sketches.save(message.sketchId, message.architecture, {
					...(message.name ? { name: message.name } : {}),
					...(message.key !== undefined ? { key: message.key } : {}),
					...(message.keep ? { keep: true } : {}),
					...(message.close ? { close: true } : {}),
					...(message.file ? { file: message.file } : {}),
				});
				if (this.panel && this.ready) {
					const key = message.key !== undefined ? { key: message.key } : {};
					this.post(result.ok ? { type: 'sketchSaved', sketch: result.sketch, ...key } : { type: 'sketchSaveFailed', message: result.message, ...key });
				}
				if (result.ok && (message.sketchId === undefined || message.keep || message.close || message.file)) {
					await this.postSketchList();
				}
				return;
			}
			case 'requestComponents':
				await this.postComponents();
				return;
			case 'componentSave': {
				const saved = await this.host.components?.save(message.name, message.architecture);
				await this.postComponents(saved ?? { ok: false, message: l10n.t('Components are not available in this window.') });
				return;
			}
			case 'componentRename':
				await this.host.components?.rename(message.componentId, message.name);
				await this.postComponents();
				return;
			case 'componentDelete':
				await this.host.components?.delete(message.componentId);
				await this.postComponents();
				return;
			case 'componentsMoveIn':
				await this.postComponents(undefined, await this.host.components?.moveIn());
				return;
			case 'sketchOpen': {
				const opened = this.graph ? undefined : await this.host.sketches?.open(message.sketchId);
				if (opened && this.panel && this.ready && !this.graph) {
					this.post({ type: 'sketchLoaded', ...opened });
				} else if (!opened && this.panel && this.ready) {
					this.post({ type: 'sketchSaveFailed', message: l10n.t('That sketch could not be opened. It may have been deleted in another window.') });
					await this.postSketchList();
				}
				return;
			}
			case 'sketchRename': {
				const renamed = await this.host.sketches?.rename(message.sketchId, message.name);
				if (renamed && this.panel && this.ready) {
					this.post({ type: 'sketchSaved', sketch: renamed });
				}
				await this.postSketchList();
				return;
			}
			case 'sketchDelete':
				await this.host.sketches?.delete(message.sketchId);
				await this.postSketchList();
				return;
			case 'sketchRestore':
				await this.host.sketches?.restore(message.sketchId);
				await this.postSketchList();
				return;
			case 'sketchClose':
				await this.host.sketches?.close();
				await this.postSketchList();
				return;
			case 'createProjectFromSetup': {
				const result = this.host.onCreateProjectFromSetup
					? await this.host.onCreateProjectFromSetup(message.setup)
					: { ok: false, message: l10n.t('Projects cannot be created in this window.') };
				if (this.panel && this.ready) {
					this.post({ type: 'projectSetupResult', ok: result.ok, ...(result.cancelled ? { cancelled: true } : {}), ...(result.message ? { message: result.message } : {}) });
				}
				return;
			}
			case 'runHostAction': {
				await this.host.onRunHostAction?.(message.action, !!this.graph, message.varFile);
				return;
			}
			case 'selectPaletteVersion':
				this.host.onSelectPaletteVersion?.(message.provider, message.version);
				return;
			case 'selectVarFile': {
				if (this.graph) {
					this.host.onSelectVarFile?.(this.graph.architectureId, message.varFile);
				}
				return;
			}
			case 'setEngineChoice': {
				if (this.graph) {
					this.host.onSetEngineChoice?.(this.graph.architectureId, message.choice);
				}
				return;
			}
			case 'openCloudAccounts': {
				await this.host.onOpenCloudAccounts?.(message.provider);
				return;
			}
			case 'studioRequest':
				if (this.graph && message.scope === JSON.stringify([this.graph.workspaceId, this.graph.architectureId, this.graph.sourceRevision])) {
					this.host.onStudioRequest?.(message);
				}
				return;
			case 'canvasComment':
				await this.host.onCanvasComment?.(message.action, message.id);
				return;
			case 'canvasModel':
				await this.host.onCanvasModel?.();
				return;
			case 'agentCanvasAnswer':
				this.agentCalls.get(message.requestId)?.(message.answer);
				return;
			case 'canvasAsk': {
				const { type: _type, ...ask } = message;
				// A model can take minutes, so the canvas keeps handling other messages meanwhile.
				void (this.host.onCanvasAsk?.(ask) ?? Promise.resolve({ requestId: ask.requestId, problem: 'AI Studio is not available.' })).then(answer => this.post({ type: 'canvasAnswer', ...answer }));
				return;
			}
			case 'templateLayout': {
				const request = this.layoutRequests.get(message.requestId);
				if (request) {
					this.layoutRequests.delete(message.requestId);
					clearTimeout(request.timer);
					request.resolve(message.layout ?? undefined);
				}
				return;
			}
			case 'saveSelectionAsTemplate':
				await this.host.onSaveSelectionAsTemplate?.(message.addresses);
				return;
			case 'saveAsNewArchitecture':
				if (!this.graph) {
					await this.host.onSaveAsNewArchitecture?.(message.files, message.layout);
				}
				return;
			case 'openJsonGraph': {
				await this.openJsonGraph(message.title, message.content, message.nodeId && message.attribute ? { nodeId: message.nodeId, attribute: message.attribute } : undefined);
				return;
			}
			case 'renameArchitecture': {
				const graph = this.graph;
				if (!graph || !this.host.onRenameArchitecture) {
					this.post({ type: 'architectureRenamed', ok: false, name: message.name, message: 'Open a project architecture to rename it.' });
					return;
				}
				const result = await this.host.onRenameArchitecture(graph.workspaceId, graph.architectureId, message.name);
				this.post(result.ok ? { type: 'architectureRenamed', ok: true, name: message.name } : { type: 'architectureRenamed', ok: false, name: message.name, message: result.message });
				return;
			}
			case 'renderResourceDraft': {
				const graph = this.graph;
				const request = (this.draftRequests.get(message.resourceId) ?? 0) + 1;
				this.draftRequests.set(message.resourceId, request);
				const preview = this.host.onRenderResourceDraft ? await this.host.onRenderResourceDraft(message.resourceId, message.draft) : null;
				if (this.panel && this.ready && this.graph === graph && this.draftRequests.get(message.resourceId) === request) {
					this.post({ type: 'resourceDraftRendered', resourceId: message.resourceId, preview });
				}
				return;
			}
			case 'requestRecoveryHistory': {
				await this.postRecoveryHistory();
				return;
			}
			case 'openRestoreCenter': {
				const graph = this.graph;
				if (graph) {
					await commands.executeCommand('cloudforge.restoreCenter.open', graph.architectureId, message.revisionId);
				}
				return;
			}
			case 'revertHistoryStep': {
				const graph = this.graph;
				if (!graph) {
					return;
				}
				if (/^[0-9a-f]{32}$/.test(message.stepId)) {
					// A Restore Center revision: open its restore plan; nothing is written until confirmed.
					await commands.executeCommand('cloudforge.restoreCenter.open', graph.architectureId, message.stepId, true);
					return;
				}
				await commands.executeCommand('cloudforge.history.jumpToStep', message.stepId, graph.architectureId, graph.architectureName);
				await this.postRecoveryHistory();
				return;
			}
			case 'requestStudioRestore': {
				const graph = this.graph;
				if (!graph || !this.host.onPlanStudioRestore) { return; }
				const request = { requestId: message.requestId, workspaceId: graph.workspaceId, architectureId: graph.architectureId };
				this.studioRestoreRequest = request;
				const result = await this.host.onPlanStudioRestore(request, message.revisionId, message.scope, message.files);
				if (this.studioRestoreRequest !== request || this.graph?.workspaceId !== request.workspaceId || this.graph.architectureId !== request.architectureId) { return; }
				this.studioRestoreRequest = { ...request, planToken: result.plan?.planToken };
				this.post({ type: 'studioRestorePlan', requestId: request.requestId, result });
				return;
			}
			case 'applyStudioRestore': {
				const request = this.studioRestoreRequest;
				if (!request || request.requestId !== message.requestId || request.planToken !== message.planToken || this.graph?.workspaceId !== request.workspaceId || this.graph.architectureId !== request.architectureId) { return; }
				this.studioRestoreRequest = undefined;
				const ok = await this.host.onApplyStudioRestore?.(request, message.planToken) ?? false;
				this.post({ type: 'studioRestoreApplied', requestId: request.requestId, ok });
				await this.postRecoveryHistory();
				return;
			}
			case 'compareHistoryFile': {
				const graph = this.graph;
				if (!graph || !this.host.onCompareHistoryFile) {
					return;
				}
				await this.host.onCompareHistoryFile(graph.workspaceId, graph.architectureId, message.fileName, message.stepId);
				return;
			}
			case 'restoreRecoverySnapshot': {
				const graph = this.graph;
				if (!graph || !this.host.onRestoreRecoverySnapshot || !this.host.onListRecoveryHistory) {
					return;
				}
				await this.host.onRestoreRecoverySnapshot(message.snapshotId);
				await this.postRecoveryHistory();
				return;
			}
			case 'addTerraform': {
				const graph = this.graph;
				const result = graph && graph.sourceRevision === message.sourceRevision && this.host.onAddTerraform
					? await this.host.onAddTerraform(graph, message.text)
					: { ok: false, message: l10n.t('The architecture changed. Try again.') };
				if (graph && this.isSameArchitecture(graph)) {
					this.post({ type: 'addTerraformResult', requestId: message.requestId, ...result });
				}
				return;
			}
			case 'studioInput': {
				const graph = this.graph;
				const result = graph && graph.sourceRevision === message.sourceRevision && this.host.onStudioInput
					? await this.host.onStudioInput(graph, message)
					: { error: 'Reload Studio and try again.' };
				if (graph && this.isSameArchitecture(graph)) {
					this.post({ type: 'studioInputResult', requestId: message.requestId, result });
				}
				return;
			}
			case 'openSourceLocation': {
				const graph = this.graph;
				if (!graph || !this.host.onOpenSourceLocation) {
					return;
				}
				if (this.host.isFocusModeActive?.() && this.host.onToggleFocusMode) {
					const active = await this.host.onToggleFocusMode(false);
					if (this.panel && this.ready) {
						this.post({ type: 'focusModeChanged', active });
					}
				}
				const errorCode = await this.host.onOpenSourceLocation(graph.workspaceId, graph.architectureId, message.sourceRevision, message.fileName, message.line, message.column);
				if (errorCode === 'STALE_SOURCE') {
					await this.refreshAfterStaleSource(graph);
				} else if (errorCode === 'WORKSPACE_UNAVAILABLE' || errorCode === 'SCOPE_DENIED') {
					this.setNotice({
						kind: 'unavailable',
						message: l10n.t('This architecture scope is no longer active. Reopen or refresh the project to inspect it.'),
					});
				}
				return;
			}
			case 'openSource': {
				const graph = this.graph;
				if (!graph) {
					return;
				}
				if (this.host.isFocusModeActive?.() && this.host.onToggleFocusMode) {
					const active = await this.host.onToggleFocusMode(false);
					if (this.panel && this.ready) {
						this.post({ type: 'focusModeChanged', active });
					}
				}
				const errorCode = await this.host.onOpenSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, message.nodeId);
				if (errorCode === 'STALE_SOURCE') {
					await this.refreshAfterStaleSource(graph);
				} else if (errorCode === 'DIRTY_EDITOR_BUFFER') {
					this.setNotice({
						kind: 'stale',
						message: l10n.t('This file has unsaved editor changes. Save them, then open the source again.'),
					});
				} else if (errorCode === 'WORKSPACE_UNAVAILABLE' || errorCode === 'SCOPE_DENIED') {
					this.setNotice({
						kind: 'unavailable',
						message: l10n.t('This architecture scope is no longer active. Reopen or refresh the project to inspect it.'),
					});
				}
				return;
			}
		}
	}

	private postCurrentState(clear = false): void {
		if (!this.graph) {
			this.post({
				type: 'empty',
				message: l10n.t('Select an architecture in CloudForge Project or run CloudForge: Open Workspace to inspect its infrastructure graph.'),
				start: this.host.startContext?.() ?? { projectOpen: false, architectures: [], moreArchitectures: 0 },
				...(clear ? { clear } : {}),
			});
			void this.postSketchList();
			return;
		}
		const saved = this.loadViewState(this.graph);
		const validSelection = saved.selectedId && this.graph.nodes.some(node => node.id === saved.selectedId)
			? saved.selectedId
			: null;
		const viewState: CanvasViewState = {
			...saved,
			selectedId: validSelection,
			focusedWorkspaceOpen: validSelection !== null && saved.focusedWorkspaceOpen,
		};
		this.post({
			type: 'graph',
			graph: this.graph,
			viewState,
			notice: this.notice,
			...(this.historyCheckpoint ? { historyCheckpoint: true } : {}),
			...(this.agents.renamed.length ? { renamed: this.agents.renamed } : {}),
		});
		this.historyCheckpoint = false;
		this.flushBundleLayout(this.graph.architectureId);
		this.flushTemplateLayouts(this.graph.architectureId);
		if (this.tab && !this.tab.isCurrent(this.graph)) {
			return;
		}
		if (this.host.onReadResourceValues) {
			const snapshot = this.graph;
			void this.host.onReadResourceValues(snapshot.workspaceId, snapshot.architectureId, snapshot.sourceRevision).then(values => {
				if (values !== undefined && this.isSameGraph(snapshot)) {
					this.post({ type: 'resourceValues', sourceRevision: snapshot.sourceRevision, values });
				}
			}).catch(() => { });
		}
		if (this.host.onInspectDependencies) {
			const snapshot = this.graph;
			void this.host.onInspectDependencies(snapshot.workspaceId, snapshot.architectureId, snapshot.sourceRevision).then(async outcome => {
				if (!this.isSameArchitecture(snapshot)) {
					return;
				}
				if (!outcome.ok && await this.reloadStaleBackground(snapshot, outcome.code)) {
					return;
				}
				this.post({ type: 'dependencyReport', report: outcome.ok ? outcome.report : null });
			}).catch(() => { });
		}
		if (this.host.onAuditExportReadiness) {
			const snapshot = this.graph;
			void this.host.onAuditExportReadiness(snapshot.workspaceId, snapshot.architectureId, snapshot.sourceRevision).then(async outcome => {
				if (!this.isSameArchitecture(snapshot)) {
					return;
				}
				if (!outcome.ok && await this.reloadStaleBackground(snapshot, outcome.code)) {
					return;
				}
				this.post({ type: 'exportAuditReport', report: outcome.ok ? outcome.report : null });
			}).catch(() => { });
		}
		if (this.host.onCheckOfflineMirrorReadiness) {
			const snapshot = this.graph;
			void this.host.onCheckOfflineMirrorReadiness(snapshot.workspaceId, snapshot.architectureId, snapshot.sourceRevision).then(report => {
				if (this.isSameGraph(snapshot)) {
					this.post({ type: 'offlineMirrorReadiness', report: report ?? null });
				}
			}).catch(() => { });
		}
		if (this.host.onLoadDeployContext) {
			const snapshot = this.graph;
			void this.host.onLoadDeployContext(snapshot.workspaceId, snapshot.architectureId).then(context => {
				if (this.isSameGraph(snapshot)) {
					this.post({ type: 'deployContext', ...context });
				}
			}).catch(() => { });
		}
	}

	/**
	 * Opens JSON beside the canvas and shows it in JSON Crack (the built-in graph viewer). The file
	 * lives in the extension's storage; saving it sends the JSON back to the resource argument.
	 */
	private async openJsonGraph(title: string, content: string, link: { readonly nodeId: string; readonly attribute: string } | undefined): Promise<void> {
		const folder = Uri.joinPath(this.context.globalStorageUri, 'json-graphs');
		await workspace.fs.createDirectory(folder);
		const stem = title.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'document';
		const tag = link ? '-' + randomBytes(3).toString('hex') : '';
		const known = link ? [...this.jsonDocuments].find(([, value]) => value.nodeId === link.nodeId && value.attribute === link.attribute)?.[0] : undefined;
		const uri = known ? Uri.parse(known) : Uri.joinPath(folder, stem + tag + '.json');
		await workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(JSON.parse(content), null, 2) + '\n', 'utf8'));
		if (link) {
			this.jsonDocuments.set(uri.toString(), link);
			this.watchJsonDocuments();
		}
		const document = await workspace.openTextDocument(uri);
		await window.showTextDocument(document, { viewColumn: ViewColumn.Beside, preview: false });
		const commandsAvailable = await commands.getCommands(true);
		if (commandsAvailable.includes('jsoncrack-vscode.start')) {
			await commands.executeCommand('jsoncrack-vscode.start');
		} else {
			void window.showInformationMessage(l10n.t('JSON Crack is not installed, so the JSON opened as text. Save it to update the canvas.'));
		}
	}

	private watchJsonDocuments(): void {
		if (this.jsonWatcher) {
			return;
		}
		this.jsonWatcher = workspace.onDidSaveTextDocument(document => {
			const link = this.jsonDocuments.get(document.uri.toString());
			if (!link) {
				return;
			}
			const text = document.getText();
			try {
				JSON.parse(text);
			} catch {
				void window.showWarningMessage(l10n.t('{0} is not valid JSON, so the canvas was not updated.', document.fileName.split(/[\\/]/).pop() ?? 'The document'));
				return;
			}
			this.post({ type: 'jsonDocumentSaved', nodeId: link.nodeId, attribute: link.attribute, content: text });
		});
		this.disposables.push(this.jsonWatcher);
	}

	private post(message: ExtensionToWebviewMessage): void {
		void this.panel?.webview.postMessage(message);
	}

	/**
	 * The service mints new architecture ids each time it reconnects to a project, so the layout is
	 * also stored under the architecture's name and found there when its id is new.
	 */
	private loadViewState(graph: CanvasGraphSnapshot): CanvasViewState {
		const map = this.context.workspaceState.get<Record<string, unknown>>(VIEW_STATE_KEY, {});
		return sanitizeViewState(map[graph.architectureId] ?? map[viewStateNameKey(graph)]);
	}

	private async saveViewState(graph: CanvasGraphSnapshot, state: CanvasViewState): Promise<void> {
		const current = { ...this.context.workspaceState.get<Record<string, CanvasViewState>>(VIEW_STATE_KEY, {}) };
		for (const key of [graph.architectureId, viewStateNameKey(graph)]) {
			delete current[key];
			current[key] = state;
		}
		const keys = Object.keys(current);
		while (keys.length > MAX_STORED_ARCHITECTURES) {
			const oldest = keys.shift();
			if (oldest) {
				delete current[oldest];
			}
		}
		await this.context.workspaceState.update(VIEW_STATE_KEY, current);
	}

	private buildHtml(webview: Webview, studioAvailable: boolean): string {
		if (!studioAvailable) {
			return buildStudioUnavailableHtml(l10n.t('CloudForge Studio assets are not built in this checkout. Run node extensions/cloudforge/esbuild.webview.mts and reload the window.'));
		}
		const nonce = randomBytes(16).toString('base64');
		const studioRoot = Uri.joinPath(this.context.extensionUri, 'media', 'studio');
		return buildStudioWebviewHtml({
			nonce,
			cspSource: webview.cspSource,
			studioBaseUri: webview.asWebviewUri(studioRoot).toString(),
			scriptUri: webview.asWebviewUri(Uri.joinPath(studioRoot, 'studio.js')).toString(),
			styleUri: webview.asWebviewUri(Uri.joinPath(studioRoot, 'studio.css')).toString(),
		});
	}

	dispose(): void {
		this.settleLayoutRequests();
		this.showSequence++;
		this.panel?.dispose();
		this.panel = undefined;
		this.ready = false;
		for (const item of this.disposables) {
			item.dispose();
		}
	}
}

function viewStateNameKey(graph: { readonly architectureName: string }): string {
	return `name:${graph.architectureName}`;
}

/** Routes desktop canvas commands without moving a draft into a different architecture's tab. */
export class CloudForgeCanvasTabs implements Disposable {
	private readonly layouts = new PendingCanvasLayouts();
	private readonly tabs = new Map<string, { scope: ArchitectureScope; name: string; panel: CloudForgeCanvasPanel }>();
	private readonly start: CloudForgeCanvasPanel;

	constructor(private readonly context: ExtensionContext, private readonly host: CanvasPanelHost, private readonly scope: {
		current(): ArchitectureScope | undefined;
		isCurrent(scope: ArchitectureScope): boolean;
		activate(graph: CanvasGraphSnapshot): Promise<boolean>;
	}) {
		this.start = new CloudForgeCanvasPanel(context, host, this.layouts);
	}

	private key(scope: ArchitectureScope): string {
		return JSON.stringify([scope.workspaceId, scope.architectureId]);
	}

	private forGraph(graph: CanvasGraphSnapshot | undefined): CloudForgeCanvasPanel {
		if (!graph) { return this.start; }
		const existing = this.entryFor(graph);
		if (existing) { return existing.panel; }
		const key = this.key(graph);
		const entry = { scope: { workspaceId: graph.workspaceId, architectureId: graph.architectureId }, name: graph.architectureName, panel: new CloudForgeCanvasPanel(this.context, this.host, this.layouts, {
			isCurrent: scope => this.scope.isCurrent(scope),
			activate: graph => this.scope.activate(graph),
			close: () => { this.tabs.delete(this.key(entry.scope)); entry.panel.dispose(); },
		}) };
		this.tabs.set(key, entry);
		return entry.panel;
	}

	/**
	 * The tab showing this architecture. A reconnect gives the project's architectures new ids, so a
	 * tab still on old ids is matched by name and rebound instead of opening a second, blank-layout tab.
	 */
	private entryFor(graph: CanvasGraphSnapshot): { scope: ArchitectureScope; name: string; panel: CloudForgeCanvasPanel } | undefined {
		const exact = this.tabs.get(this.key(graph));
		if (exact) {
			exact.name = graph.architectureName;
			return exact;
		}
		const stale = [...this.tabs.values()].filter(entry => entry.scope.workspaceId !== graph.workspaceId && entry.name === graph.architectureName);
		if (stale.length !== 1) {
			return undefined;
		}
		this.rebind(stale[0].scope, { workspaceId: graph.workspaceId, architectureId: graph.architectureId });
		return stale[0];
	}

	private resourceCosts: readonly { readonly address: string; readonly label: string }[] = [];

	showCostBadges(badges: readonly { readonly address: string; readonly label: string }[]): void {
		this.resourceCosts = badges;
		this.active().showCostBadges(badges);
	}

	/** Sends FinOps badges to the tab showing this architecture, if one is open. */
	setCostBadges(scope: ArchitectureScope, data: CanvasCostBadges | null): void {
		this.tabs.get(this.key(scope))?.panel.setCostBadges(data);
	}

	/** Sends AI Studio comment pins to the tab showing this architecture, if one is open. */
	revealGuided(graph: CanvasGraphSnapshot): void {
		const tab = this.tabs.get(this.key(graph));
		if (tab?.panel.isOpen) { tab.panel.reveal(true); }
		else { this.show(graph, true); }
	}

	showStudioState(scope: ArchitectureScope, message: import('./studioAi.ts').StudioState): void {
		this.tabs.get(this.key(scope))?.panel.showStudioState(message);
	}

	setGuidedPreview(scope: ArchitectureScope, data: import('./protocol.ts').GuidedPreview | null): void {
		this.tabs.get(this.key(scope))?.panel.setGuidedPreview(data);
	}

	setCanvasAgents(scope: ArchitectureScope & { readonly name: string }, data: CanvasAgents): void {
		const panel = this.tabs.get(this.key(scope))?.panel;
		if (panel) { panel.setCanvasAgents(data); } else { void this.followRenames(scope, data.renamed); }
	}

	agentCanvas(scope: ArchitectureScope, call: AgentCanvasCall): Promise<Readonly<Record<string, unknown>> | undefined> {
		return this.tabs.get(this.key(scope))?.panel.agentCanvas(call) ?? Promise.resolve(undefined);
	}

	/** Nobody has the canvas open: rename in what it saved, so every block is still in its place when it opens. */
	private async followRenames(scope: ArchitectureScope & { readonly name: string }, renamed: CanvasAgents['renamed']): Promise<void> {
		const states = this.context.workspaceState.get<Record<string, CanvasViewState>>(VIEW_STATE_KEY, {});
		const follow = (address: string) => renamed.reduce((at, [from, to]) => at === from ? to : at, address);
		const changed = Object.fromEntries([scope.architectureId, viewStateNameKey({ architectureName: scope.name })].flatMap(key => {
			const { addresses } = states[key] ?? {};
			if (!addresses || !Object.values(addresses).some(address => follow(address) !== address)) { return []; }
			return [[key, { ...states[key], addresses: Object.fromEntries(Object.entries(addresses).map(([id, address]) => [id, follow(address)])) }]];
		}));
		if (Object.keys(changed).length) { await this.context.workspaceState.update(VIEW_STATE_KEY, { ...states, ...changed }); }
	}

	setCanvasComments(scope: ArchitectureScope, data: CanvasComments | null): void {
		this.tabs.get(this.key(scope))?.panel.setCanvasComments(data);
	}

	invalidateOfferings(provider?: 'azure' | 'aws' | 'google'): void {
		for (const { panel } of this.tabs.values()) { panel.invalidateOfferings(provider); }
		this.start.invalidateOfferings(provider);
	}

	/** The canvas the Timeline's session view follows: the focused one, else the current architecture's. */
	sessionPanel(): CloudForgeCanvasPanel | undefined {
		for (const { panel } of this.tabs.values()) {
			if (panel.isFocused) { return panel; }
		}
		const scope = this.scope.current();
		return scope ? this.tabs.get(this.key(scope))?.panel : undefined;
	}

	private active(): CloudForgeCanvasPanel {
		const scope = this.scope.current();
		return (scope && this.tabs.get(this.key(scope))?.panel) || this.start;
	}

	private byArchitecture(architectureId: string): CloudForgeCanvasPanel | undefined {
		const scope = this.scope.current();
		return scope && this.tabs.get(this.key({ workspaceId: scope.workspaceId, architectureId }))?.panel;
	}

	show(graph: CanvasGraphSnapshot | undefined, preserveFocus: boolean): void {
		const panel = this.forGraph(graph);
		panel.show(graph, preserveFocus);
		if (graph && this.scope.isCurrent(graph)) {
			panel.showCostBadges(this.resourceCosts);
		}
	}

	updateIfOpen(graph: CanvasGraphSnapshot, options?: { readonly historyCheckpoint?: boolean }): void {
		this.entryFor(graph)?.panel.updateIfOpen(graph, options);
	}

	/** Each open architecture reloads its own graph. A file tab narrows only the architecture that owns the file. */
	reloadHistory(): void {
		for (const { panel } of this.tabs.values()) {
			panel.reloadHistory();
		}
	}

	get isOpen(): boolean {
		return this.tabs.size > 0 || this.start.isOpen;
	}

	hasUnsavedChangesFor(scope: ArchitectureScope): boolean {
		return this.tabs.get(this.key(scope))?.panel.hasUnsavedChanges === true;
	}

	/** The saved layout of an architecture (id first, then name), for Restore Center records. */
	viewStateFor(architectureId: string, architectureName: string): Record<string, unknown> | undefined {
		const map = this.context.workspaceState.get<Record<string, unknown>>(VIEW_STATE_KEY, {});
		const value = map[architectureId] ?? map[`name:${architectureName}`];
		return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
	}

	/**
	 * Restore Center: puts a historical layout (positions, frames, notes, drawings, icons) back into
	 * the saved view state, keeping presentation (theme, zoom, selection). An open tab of that
	 * architecture is closed so it reopens from the restored layout instead of keeping the old one.
	 * Returns true when a tab was closed and should be reopened.
	 */
	async restoreLayout(scope: ArchitectureScope, architectureName: string, layout: Record<string, unknown>): Promise<boolean> {
		// Close the tab first, so a last save of its old layout cannot land on top of the restored one.
		const entry = this.tabs.get(this.key(scope));
		if (entry) {
			this.tabs.delete(this.key(scope));
			entry.panel.dispose();
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		const current = { ...this.context.workspaceState.get<Record<string, unknown>>(VIEW_STATE_KEY, {}) };
		const previous = (current[scope.architectureId] ?? current[`name:${architectureName}`] ?? {}) as Record<string, unknown>;
		const merged = restoredViewState(previous, layout);
		for (const key of [scope.architectureId, `name:${architectureName}`]) {
			delete current[key];
			current[key] = merged;
		}
		await this.context.workspaceState.update(VIEW_STATE_KEY, current);
		return entry !== undefined;
	}

	/** Closes the tab of an architecture that left the project. Its last layout is saved first. */
	async closeFor(scope: ArchitectureScope): Promise<void> {
		const entry = this.tabs.get(this.key(scope));
		if (entry) {
			this.tabs.delete(this.key(scope));
			entry.panel.dispose();
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	}

	/**
	 * Moves a saved layout from the first key that has one, and clears those keys. A deleted
	 * architecture's layout waits under its deleted id, so a new architecture with the same name
	 * starts empty and a restored one looks as it did. No `to` forgets the layout.
	 */
	async moveViewState(from: readonly string[], to?: string): Promise<void> {
		const current = { ...this.context.workspaceState.get<Record<string, unknown>>(VIEW_STATE_KEY, {}) };
		const kept = from.map(key => current[key]).find(value => value !== undefined);
		for (const key of from) {
			delete current[key];
		}
		if (to && kept !== undefined) {
			current[to] = kept;
		}
		await this.context.workspaceState.update(VIEW_STATE_KEY, current);
	}

	hasSaveInFlight(scope: ArchitectureScope): boolean {
		return this.tabs.get(this.key(scope))?.panel.hasSaveInFlight === true;
	}

	isOpenFor(scope: ArchitectureScope): boolean {
		return this.tabs.get(this.key(scope))?.panel.isOpen === true;
	}

	postLiveProjection(projection: CanvasLiveProjectionPayload): void {
		this.tabs.get(this.key(projection))?.panel.postLiveProjection(projection);
	}

	/** Keeps the existing draft tab when the guarded save path recovers its project grant. */
	rebind(from: ArchitectureScope, to: ArchitectureScope): void {
		const oldKey = this.key(from);
		const newKey = this.key(to);
		const entry = this.tabs.get(oldKey);
		if (!entry || this.tabs.has(newKey)) { return; }
		this.tabs.delete(oldKey);
		entry.scope = to;
		this.tabs.set(newKey, entry);
	}

	requestSave(): boolean {
		for (const { panel } of this.tabs.values()) {
			if (panel.isFocused) { return panel.requestSave(); }
		}
		return this.start.requestSave();
	}

	selectNode(nodeId: string | null): void { this.active().selectNode(nodeId); }
	setFocusMode(active: boolean): void { this.active().setFocusMode(active); }
	cancelValidation(): void { this.active().cancelValidation(); }
	refreshCatalogueTypes(): void {
		for (const { panel } of this.tabs.values()) { panel.refreshCatalogueTypes(); }
		this.start.refreshCatalogueTypes();
	}
	refreshStartScreen(clear = false): void { this.start.refreshStartScreen(clear); }
	startWith(intent: CanvasStartIntent, sketchId?: string): void { this.start.startWith(intent, sketchId); }
	openExport(graph: CanvasGraphSnapshot): void { this.forGraph(graph).openExport(graph); }
	revealNode(graph: CanvasGraphSnapshot, nodeId: string, fieldPath?: string): void { this.forGraph(graph).revealNode(graph, nodeId, fieldPath); }
	triggerValidation(graph: CanvasGraphSnapshot, scope: 'architecture' | 'resource', nodeId?: string): void { this.forGraph(graph).triggerValidation(graph, scope, nodeId); }
	postDirectoryLookup(architectureId:string, sourceRevision:string, typeName:string, selector:string, version:string): void {
		this.byArchitecture(architectureId)?.postDirectoryLookup(architectureId, sourceRevision, typeName, selector, version);
	}
	postCloudDrift(drift: CloudDriftView): void { this.byArchitecture(drift.architectureId)?.postCloudDrift(drift); }
	postDeployment(deployment: DeploymentView): void { this.byArchitecture(deployment.architectureId)?.postDeployment(deployment); }
	postDeployContext(architectureId: string, context: CanvasDeployContext): void { this.byArchitecture(architectureId)?.postDeployContext(context); }
	seedBundleLayout(architectureId: string, architecture: unknown): void { (this.byArchitecture(architectureId) ?? this.start).seedBundleLayout(architectureId, architecture); }
	seedTemplateLayout(architectureId: string, seed: TemplateLayoutSeed): void {
		if (seed.template) { void commands.executeCommand('cloudforge.aiStudio.labAdded', architectureId, seed.template); }
		(this.byArchitecture(architectureId) ?? this.start).seedTemplateLayout(architectureId, seed);
	}
	organiseImportedFile(architectureId: string, fileName: string): void { (this.byArchitecture(architectureId) ?? this.start).organiseImportedFile(architectureId, fileName); }
	requestTemplateLayout(architectureId: string, addresses?: readonly string[]): Promise<Readonly<Record<string, unknown>> | undefined> {
		return this.byArchitecture(architectureId)?.requestTemplateLayout(architectureId, addresses) ?? Promise.resolve(undefined);
	}

	dispose(): void {
		for (const { panel } of [...this.tabs.values()]) { panel.dispose(); }
		this.tabs.clear();
		this.start.dispose();
	}
}

export { defaultCanvasViewState };
