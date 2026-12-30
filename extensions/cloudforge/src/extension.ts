/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseAzureExistingResourcesPayload, type AzureExistingResourcesPayload } from './canvas/existingCloudResources';
import { randomBytes } from 'node:crypto';
import { selectDirectorySnapshot, selectLockedSnapshot } from './canvas/lockedCatalogue';
import { staleUserMessage } from './canvas/staleRefresh';
import { draftIssueFile, issueAddress, issueCodeLabel, issueCommandLink, nodeForAddress, nodeForLocation, parseIssueTarget, SHOW_ISSUE_COMMAND, type IssueNode } from './canvas/issueLinks';
import {
	CodeAction,
	CodeActionKind,
	commands,
	ConfigurationTarget,
	Diagnostic,
	DiagnosticSeverity,
	env,
	EventEmitter,
	FileType,
	l10n,
	languages,
	Position,
	ProgressLocation,
	Range,
	StatusBarAlignment,
	ThemeColor,
	ThemeIcon,
	TreeItem,
	TreeItemCollapsibleState,
	TextDocumentSaveReason,
	Uri,
	ViewColumn,
	TabInputText,
	window,
	workspace,
	type Event,
	type ExtensionContext,
	type TreeDataProvider,
	type TreeView,
	type WebviewView,
	type TextDocument,
	WorkspaceEdit,
} from 'vscode';
import { askSecret } from './secretInput';
import { activateProjects } from './project/index';
import { activateSharing, type Sharing } from './sharing/index';
import { architectureForFile, buildStartScreenContext, isPathComponent } from './project/model';
import { isArchitectureSourceName } from './templates/importPlan';
import { ResourceIconIndex } from './resourceIcons';
import { activateTemplates } from './templates/index';
import type { TemplateLayoutSeed } from './templates/libraryPanel';
import { isValidArchitectureName } from './importSelections';
import { StartupSequence } from './startup/startupSequence';
import { showStartupStatus } from './startup/startupStatus';
import { registerTerraformEditorProviders } from './editor/providers';
import {
	extractTerraformReferenceAtPosition,
	findTerraformBlockAtLine,
	matchBlockToGraphNode,
	matchReferenceToGraphNode,
	parseTerraformDocumentBlocks
} from './editor/terraformLanguage';
import {
	formatReadinessReportText,
	formatResourceExplanationMarkdown,
	formatSchemaDiffReportText,
	groupUpgradeableSnapshots,
	sanitizeExportStem
} from './project/architectureTools';
import {
	defaultUpgradeConstraint,
	formatEngineFmtSummary,
	formatPortableBundleSummaryMarkdown,
	formatProviderUpgradePreviewMarkdown,
	isValidBundleName,
	isValidSemverVersion,
	parseEngineFmtResult,
	parsePortableBundleExport,
	parseProviderUpgradeApply,
	parseProviderUpgradePreview,
	parseRecoverySnapshots,
	parseRecoverySourceRevision,
	parseRestoreSnapshotApply,
	parseRestoreSnapshotPreview,
	parseUpgradeJournalRecovery
} from './project/architectureWorkflows';
import { findWorkspacePreset, isWorkspacePresetId, WORKSPACE_PRESETS, type WorkspacePresetId } from './project/workspacePresets';
import { explainResource } from './canvas/advisorRecipes';
import { CloudForgeCanvasTabs } from './canvas/canvasPanel';
import { CanvasBackupStore } from './canvas/canvasBackup';
import { registerRevisionTimeline, registerSessionTimeline, timelineRevisionTarget } from './history/revisionTimeline';
import { ComponentShelf } from './sketches/componentShelf';
import { OpenSketch } from './sketches/openSketch';
import { createSketchHost, registerSketchFiles } from './sketches/sketchHost';
import { SketchStore } from './sketches/sketchStore';
import { createDraftDocument } from './canvas/draftDocument';
import { renderArchitectureMarkdownReport } from './canvas/exportDiagram';
import { generateTargetIac, type GeneratorTarget } from './canvas/generators';
import { buildCanvasProjection, orientServiceEdgesForCanvas } from './canvas/layout';
import { estimateArchitectureCost, evaluateArchitecturePolicies } from './canvas/planReview';
import { isOpaqueRecoveryId, isValidTfFileName, parseDiagnosticSource, type CanvasDeployContext, type CanvasDiagnosticSource, type CanvasCheckFinding, type CanvasAwsAvailabilityZonesPayload, type CanvasAwsEksVersionsPayload, type CanvasAwsInstanceTypesPayload, type CanvasAwsRdsOfferingsPayload, type CanvasAwsVpcsPayload, type CanvasAzureAksVersionsPayload, type CanvasAzureDiskSkusPayload, type CanvasAzurePostgresSkusPayload, type CanvasAzureResourceGroupsPayload, type CanvasAzureStorageSkusPayload, type CanvasAzureVmImagesPayload, type CanvasAzureVmSizesPayload, type CanvasAzureVmPricesPayload, type CanvasCatalogueSnapshot, type CanvasCatalogueTypes, type CanvasCloudRegionsPayload, type CanvasEnginePlanActionKind, type CanvasEnginePlanReport, type CanvasEngineValidateDiagnostic, type CanvasGcpGkeVersionsPayload, type CanvasGcpMachineTypesPayload, type CanvasGcpNetworksPayload, type CanvasGcpSqlTiersPayload, type CanvasGcpZonesPayload, type CanvasGraphSnapshot, type CanvasLiveProjectionPayload } from './canvas/protocol';
import { AZURE_RETAIL_PRICES_SOURCE, fetchAzureVmPrices, normalizePriceCurrency, parseAzureVmPricesPayload } from './pricing/azureRetailPrices';
import { lookupBundledSchema, type FormSchema } from './canvas/schemaForm';
import { isSafeHistoryFile } from './history/steps';
import { architectureFolderName, historyViewScope, workingCopyFiles, workingCopyStatus } from './history/timeline';
import { HistoryDiffProvider } from './history/historyDiff';
import { activateHistoryExplorer } from './history/historyExplorer';
import { activateFinOps } from './finops/view';
import { checkpointBeforeChange, noteHistoryIntent, registerHistoryIntentHandlers } from './history/intents';
import { RestoreCenterPanel } from './history/restoreCenterPanel';
import { canvasHistoryDocument, historyStatusBar, studioHistorySteps } from './history/revisionModel';
import { ChangeRecorder, intentForServiceWrite, RevisionService, type ArchitectureRef } from './history/revisionService';
import { activateForgeHistory, type ForgeHistory } from './history/view';
import { activateDocuments, type ProjectDocuments } from './documents';
import { activateSidePanel } from './sidePanel/sidePanel';
import { accountMatchesBinding, bindingForAccount, parseCloudAccountList, parseCloudConnections, parseSignInCheck, planCloudProviders, providerLabel, providersInUse, type CloudAccount, type CloudConnection, type CloudProvider, type SignInCheck } from './sidePanel/model';
import { buildGuardedTerminalBanner, buildGuardedTerminalEnv, cloudTerminalDisplayName, isProductionTerminalPrep, parseCloudTerminalPrep, type CloudTerminalIntent } from './cloudTerminal';
import { buildCloudOpsPanelHtml, buildInventoryDataBlock, formatCloudStatusBar, parseAwsComputeQuotasPayload, parseAwsSecretsPayload, parseAwsVpcsPayload, parseAzureComputeQuotasPayload, parseAzureKeyVaultsPayload, parseAzureResourceGroupsPayload, parseCloudOpsMessage, parseGcpComputeQuotasPayload, parseGcpNetworksPayload, parseGcpSecretsPayload, pickDefaultCloudAccount, type AwsComputeQuotasPayload, type AwsSecretsPayload, type AwsVpcsPayload, type AzureComputeQuotasPayload, type AzureKeyVaultsPayload, type AzureResourceGroupsPayload, type GcpComputeQuotasPayload, type GcpNetworksPayload, type GcpSecretsPayload } from './cloudOpsPanel';
import { activateLearning } from './learning/learningPanel';
import { activateAiStudio } from './aiStudio/aiStudio';
import {
	draftSaveErrorMessage,
	formatEnginePlanReportText,
	mapRustFormSchemaToCanvasFormSchema,
	mapServiceValidationPollToRun,
	parseCatalogueSnapshots,
	parseAzureAksVersionsPayload,
	parseAzureDiskSkusPayload,
	parseAwsEksVersionsPayload,
	parseAwsInstanceTypesPayload,
	parseGcpGkeVersionsPayload,
	parseGcpMachineTypesPayload,
	parseAzurePostgresSkusPayload,
	parseAwsRdsOfferingsPayload,
	parseGcpSqlTiersPayload,
	parseAzureStorageSkusPayload,
	parseAwsAvailabilityZonesPayload,
	parseGcpZonesPayload,
	parseAzureVmImagesPayload,
	parseAzureVmSizesPayload,
	parseCloudRegionsPayload,
	parseLiveRegions,
	parseDependencyReport,
	parseDetectedEngines,
	parseDraftSaveApply,
	parseDraftSavePreview,
	parseEngineInitOfflineReport,
	parseEnginePlanReport,
	planNeedsInit,
	parseSaveAllApply,
	parseSaveAllPreview,
	parseEngineValidateReport,
	parseExportAuditReport,
	parseModuleInspection,
	parseOfflineMirrorReadiness,
	parseSchemaDiffReport,
	parseValidationPoll,
	parseValidationStart,
	paletteSnapshots,
	parseCatalogueTypes,
	parseFormCoverage,
	parseSchemaPreview,
	type ServicePollEvent
} from './canvas/serviceAdapters';
import {
	confirmAndEvictMirrorPackage,
	runGuidedMirrorCleanup,
	runGuidedMirrorImport,
	runOfflineProviderMirrorManager,
	runVerifiedMirrorIntegrityCheck,
	type OfflineMirrorHost
} from './providerMirror/manager';
import {
	formatMirrorBytes,
	formatMirrorPackageKey,
	parseMirrorInventory,
	parseMirrorPackageKeyStrict,
	resolveMirrorExtractTarget,
	type MirrorPackageKey
} from './providerMirror/model';
import { buildProvidersModel, isKnownRegistryHost, isProviderAddress, LOCAL_PLATFORM, newestMatchingVersion, OPENTOFU_REGISTRY_HOST, parseProviderVersions, registryDisplayName, shortProviderName, TERRAFORM_REGISTRY_HOST, type KnownRegistryHost, type ProvidersModel } from './providers/model';
import { ProvidersViewProvider, registryPageUrl, type ProvidersNode } from './providers/providersView';
import { ProviderLibraryPanel } from './providers/libraryPanel';
import {
	BufferSnapshotCoordinator,
	captureBufferSnapshot,
	classifySourceBufferKind,
	findDirtyTargetConflicts,
	formatDirtyBufferSummary,
	type CoherentBufferSnapshot,
} from './canvas/bufferSnapshot';
import {
	buildEphemeralSnapshotRequest,
	parseEphemeralSnapshotResponse,
} from './canvas/liveProjection';
import { lintWithTflint } from './lint/tflintRunner';
import { normalizeLintFindings } from './lint/tflintScan';
import { describeTargets, formatDeploymentResult, formatPreparedDeployment, isStateSummaryBlocked, parseDeploymentProgress, parsePreparedDeployment, parseStudioInputInventory, stripSignedInFromVerification, viewForPlan, viewForProgress, type DeploymentView, type DeploymentEvent, type DeploymentProgress, type StudioInputInventory, type TargetVerification } from './deploy/deployment';
import { buildRunExport, diagnosticViews, jobStatus, logEntries, mergeEvents, progressFromEvents, rawEventLines, resourceTimings, stageTimeline } from './deploy/deployObservability';
import { cancelledRun, describeRunState, formatDuration, parseRunHistory, planCheck, readinessChecks, recordRun, reviewGate, riskyChanges, runFromProgress, runStats, secondsLeft, type DeploymentCenterState, type DeploymentPhase, type ReviewedPlan, type RunRecord } from './deploy/deploymentCenterModel';
import { parseCloudDrift, type CloudDriftView } from './deploy/cloudDrift';
import { deployedText, environmentOfVarFile, isEnvironmentUndecided, type EnvironmentStates } from './deploy/environmentState';
import { varFileChoices } from './deploy/varFileChoice';
import { planPastedTerraform } from './templates/pastedTerraform';
import { ENGINE_CHOICES, effectiveEngine, engineChoiceKey, engineChoiceProblem, engineName, parseEngineChoice, type EngineChoice, type EngineName } from './deploy/engineChoice';
import {
	createCoordinatorRequestKey,
	isCoordinatorBatchActive,
	isCoordinatorBatchTerminal,
	isCoordinatorRunActive,
	isCoordinatorRunTerminal,
	parseCoordinatorBatchEnvelope,
	parseCoordinatorGetRun,
	parseCoordinatorListRuns,
	parseCoordinatorPollBatch,
	parseCoordinatorPollRun,
	parseCoordinatorRunEnvelope,
	parseCoordinatorStartBatch,
	parseCoordinatorStartRun,
	reconcileCoordinatorBatchPoll,
	reconcileCoordinatorPoll,
	type CoordinatorBatchSnapshot,
	type CoordinatorBatchSummary,
	type CoordinatorCloudProvider,
	type CoordinatorCloudProviderRef,
	type CoordinatorEvent,
	type CoordinatorOperation,
	type CoordinatorRunSnapshot,
	type CoordinatorRunSummary,
} from './deploy/coordinatorClient';
import { createDeploymentCenterView, type DeploymentCenterAction } from './deploy/deploymentCenterView';
import { placementsFromInputs, type AccountRegions, type Placement } from './deploy/deployPlacements';
import { parseCostInputs } from './finops/inputs';
import { buildPlanGraph, deploySteps, planCost, planTiles, resourceKey, riskImpact, runActivity, type GroupBy, type PlanCost, type PlanGraphPage, type PlanOperation } from './deploy/deployPlanModel';
import { costByAddress } from './finops/model';
import { CanvasPictures } from './project/canvasPictures';
import { baselineKey, makeBaseline, parseBaseline } from './finops/deployedBaseline';
import type { FinOpsService } from './finops/view';
import { createDeployPlanPanel } from './deploy/deployPlanPanel';
import { scanWithTrivy } from './templates/trivyRunner';

interface WorkspaceArchitecture {
	readonly architectureId: string;
	readonly displayName: string;
}

interface TerraformRoot {
	readonly candidateId: string;
	readonly displayName: string;
}

interface WorkspaceChoice {
	readonly workspaceId: string;
	readonly kind: 'project' | 'terraform';
	readonly displayName: string;
	readonly selectionRequired: boolean;
	readonly architectures: readonly WorkspaceArchitecture[];
	readonly terraformRoots: readonly TerraformRoot[];
}

interface GraphNode {
	readonly id: string;
	readonly kind: string;
	readonly resourceType: string | null;
	readonly name: string;
	readonly label: string;
	readonly hasSource: boolean;
	readonly sourceFile?: string;
	readonly sourceLine?: number;
}

interface GraphEdge {
	readonly fromId: string;
	readonly toId: string;
	readonly kind: string;
}

interface GraphDiagnostic {
	readonly code: string;
	readonly severity: string;
	readonly message: string;
	readonly source?: CanvasDiagnosticSource;
}

interface ArchitectureGraph {
	readonly workspaceId: string;
	readonly architectureId: string;
	readonly sourceRevision: string;
	readonly status: 'complete' | 'partial';
	readonly nodes: readonly GraphNode[];
	readonly edges: readonly GraphEdge[];
	readonly diagnostics: readonly GraphDiagnostic[];
}

interface ServiceError {
	readonly code: string;
}

type ServiceResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: ServiceError };

type OpenWorkspaceCommandResult = {
	readonly cancelled: boolean;
	readonly result?: ServiceResult<unknown>;
};

type GraphTreeItem = ResourceTreeItem | SectionTreeItem | ConnectionTreeItem | DiagnosticTreeItem;

class ResourceTreeItem {
	readonly type = 'resource';
	constructor(readonly node: GraphNode) { }
}

class SectionTreeItem {
	readonly type = 'section';
	constructor(readonly section: 'resources' | 'diagnostics') { }
}

class ConnectionTreeItem {
	readonly type = 'connection';
	constructor(readonly label: string, readonly direction: string) { }
}

class DiagnosticTreeItem {
	readonly type = 'diagnostic';
	constructor(readonly diagnostic: GraphDiagnostic) { }
}

class CloudForgeGraphProvider implements TreeDataProvider<GraphTreeItem> {
	private readonly changeEmitter = new EventEmitter<GraphTreeItem | undefined>();
	readonly onDidChangeTreeData: Event<GraphTreeItem | undefined> = this.changeEmitter.event;
	/** Fires only when the graph itself changes (not when icons finish loading). */
	private readonly graphEmitter = new EventEmitter<void>();
	readonly onDidChangeGraph: Event<void> = this.graphEmitter.event;
	private graph: ArchitectureGraph | undefined;
	private scope: Pick<ArchitectureGraph, 'workspaceId' | 'architectureId'> | undefined;
	scopeGeneration = 0;
	private readonly iconSubscription: { dispose(): unknown } | undefined;

	constructor(private readonly icons?: ResourceIconIndex) {
		this.iconSubscription = icons?.onDidChange(() => this.changeEmitter.fire(undefined));
	}
	private nodeById = new Map<string, GraphNode>();
	private connectedNodeIds = new Set<string>();

	selectScope(scope?: Pick<ArchitectureGraph, 'workspaceId' | 'architectureId'>, retainGraph = false): void {
		this.scopeGeneration++;
		this.scope = scope;
		if (!retainGraph) { this.setGraph(undefined); }
	}

	matchesScope(workspaceId: string, architectureId: string): boolean {
		return !this.scope || this.scope.workspaceId === workspaceId && this.scope.architectureId === architectureId;
	}

	setGraph(graph: ArchitectureGraph | undefined): void {
		this.graph = graph;
		this.nodeById = new Map((graph?.nodes ?? []).map(node => [node.id, node]));
		this.connectedNodeIds = new Set<string>();
		for (const edge of graph?.edges ?? []) {
			this.connectedNodeIds.add(edge.fromId);
			this.connectedNodeIds.add(edge.toId);
		}
		this.changeEmitter.fire(undefined);
		this.graphEmitter.fire();
	}

	getGraph(): ArchitectureGraph | undefined {
		return this.graph;
	}

	getTreeItem(element: GraphTreeItem): TreeItem {
		if (element.type === 'section') {
			const label = element.section === 'resources'
				? l10n.t('Resources')
				: l10n.t('Diagnostics');
			const count = element.section === 'resources' ? this.graph?.nodes.length ?? 0 : this.graph?.diagnostics.length ?? 0;
			const item = new TreeItem(label + ' (' + count + ')', TreeItemCollapsibleState.Expanded);
			item.contextValue = element.section;
			return item;
		}
		if (element.type === 'resource') {
			const hasConnections = this.connectedNodeIds.has(element.node.id);
			const item = new TreeItem(element.node.label, hasConnections ? TreeItemCollapsibleState.Collapsed : TreeItemCollapsibleState.None);
			const typeLabel = element.node.resourceType ?? element.node.kind;
			const sourceLabel = element.node.sourceFile
				? `${element.node.sourceFile}${element.node.sourceLine ? `:${element.node.sourceLine}` : ''}`
				: undefined;
			item.description = sourceLabel ? `${typeLabel} · ${sourceLabel}` : typeLabel;
			item.tooltip = sourceLabel
				? `${element.node.kind}: ${element.node.name}\n${sourceLabel}`
				: `${element.node.kind}: ${element.node.name}`;
			item.contextValue = 'cloudForgeResource';
			// The cloud service icon the canvas shows for this type, once the provider catalogue has loaded.
			item.iconPath = this.icons?.iconFor(element.node.resourceType)
				?? new ThemeIcon(element.node.kind === 'module' ? 'package' : element.node.kind === 'data' ? 'symbol-interface' : 'symbol-class');
			return item;
		}
		if (element.type === 'connection') {
			const item = new TreeItem(element.label, TreeItemCollapsibleState.None);
			item.description = element.direction;
			item.contextValue = 'cloudForgeConnection';
			item.iconPath = new ThemeIcon(element.direction === l10n.t('incoming') ? 'arrow-small-left' : 'arrow-small-right');
			return item;
		}
		const item = new TreeItem(element.diagnostic.message, TreeItemCollapsibleState.None);
		item.description = element.diagnostic.code + ' · ' + element.diagnostic.severity;
		item.contextValue = 'cloudForgeDiagnostic';
		const severity = element.diagnostic.severity.toLowerCase();
		item.iconPath = severity === 'error'
			? new ThemeIcon('error', new ThemeColor('problemsErrorIcon.foreground'))
			: severity === 'warning'
				? new ThemeIcon('warning', new ThemeColor('problemsWarningIcon.foreground'))
				: new ThemeIcon('info', new ThemeColor('problemsInfoIcon.foreground'));
		return item;
	}

	getChildren(element?: GraphTreeItem): GraphTreeItem[] {
		const graph = this.graph;
		if (!graph) {
			return [];
		}
		if (!element) {
			return [new SectionTreeItem('resources'), new SectionTreeItem('diagnostics')];
		}
		if (element.type === 'section') {
			return element.section === 'resources'
				? graph.nodes.map(node => new ResourceTreeItem(node))
				: graph.diagnostics.map(diagnostic => new DiagnosticTreeItem(diagnostic));
		}
		if (element.type !== 'resource') {
			return [];
		}
		const connections: ConnectionTreeItem[] = [];
		for (const edge of graph.edges) {
			if (edge.fromId === element.node.id) {
				const target = this.nodeById.get(edge.toId);
				if (target) {
					connections.push(new ConnectionTreeItem(edge.kind + ': ' + target.label, l10n.t('outgoing')));
				}
			} else if (edge.toId === element.node.id) {
				const source = this.nodeById.get(edge.fromId);
				if (source) {
					connections.push(new ConnectionTreeItem(edge.kind + ': ' + source.label, l10n.t('incoming')));
				}
			}
		}
		return connections;
	}

	dispose(): void {
		this.iconSubscription?.dispose();
		this.changeEmitter.dispose();
		this.graphEmitter.dispose();
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeText(value: unknown, limit = 1024): value is string {
	return typeof value === 'string' && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function isOpaqueId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseWorkspaceChoice(value: unknown): WorkspaceChoice | undefined {
	if (!isRecord(value) || !isOpaqueId(value.workspaceId) || (value.kind !== 'project' && value.kind !== 'terraform') || !isSafeText(value.displayName, 256) || typeof value.selectionRequired !== 'boolean' || !Array.isArray(value.architectures) || value.architectures.length > 256) {
		return undefined;
	}
	const architectures: WorkspaceArchitecture[] = [];
	for (const architecture of value.architectures) {
		if (!isRecord(architecture) || !isOpaqueId(architecture.architectureId) || !isSafeText(architecture.displayName, 256)) {
			return undefined;
		}
		architectures.push({ architectureId: architecture.architectureId, displayName: architecture.displayName });
	}
	const terraformRoots: TerraformRoot[] = [];
	if (value.terraformRoots !== undefined) {
		if (!Array.isArray(value.terraformRoots) || value.terraformRoots.length > 64) {
			return undefined;
		}
		for (const candidate of value.terraformRoots) {
			if (!isRecord(candidate) || !isOpaqueId(candidate.candidateId) || !isSafeText(candidate.displayName, 256)) {
				return undefined;
			}
			terraformRoots.push({ candidateId: candidate.candidateId, displayName: candidate.displayName });
		}
	}
	return {
		workspaceId: value.workspaceId,
		kind: value.kind,
		displayName: value.displayName,
		selectionRequired: value.selectionRequired,
		architectures,
		terraformRoots
	};
}

function edgeNodeIds(value: Record<string, unknown>): { fromId: string; toId: string } | undefined {
	const fromId = value.fromId ?? value.from ?? value.sourceId ?? value.source;
	const toId = value.toId ?? value.to ?? value.targetId ?? value.target;
	return isOpaqueId(fromId) && isOpaqueId(toId) ? { fromId, toId } : undefined;
}

function parseGraph(value: unknown, workspaceId: string, architectureId: string): ArchitectureGraph | undefined {
	if (!isRecord(value) || value.workspaceId !== workspaceId || value.architectureId !== architectureId || typeof value.sourceRevision !== 'string' || !/^[0-9a-f]{64}$/.test(value.sourceRevision) || (value.status !== 'complete' && value.status !== 'partial') || !Array.isArray(value.nodes) || value.nodes.length > 10000 || !Array.isArray(value.edges) || value.edges.length > 40000 || !Array.isArray(value.diagnostics) || value.diagnostics.length > 2000) {
		return undefined;
	}
	const nodes: GraphNode[] = [];
	const nodeIds = new Set<string>();
	for (const node of value.nodes) {
		if (!isRecord(node) || !isOpaqueId(node.id) || !isSafeText(node.kind) || (node.resourceType !== null && !isSafeText(node.resourceType)) || !isSafeText(node.name) || !isSafeText(node.label)) {
			return undefined;
		}
		if (node.source !== undefined && node.source !== null && !isRecord(node.source)) {
			return undefined;
		}
		if (nodeIds.has(node.id)) {
			return undefined;
		}
		nodeIds.add(node.id);
		const sourceRecord = isRecord(node.source) ? node.source : undefined;
		const sourceFile = sourceRecord && isValidTfFileName(sourceRecord.file) ? sourceRecord.file : undefined;
		const sourceLine = sourceRecord && typeof sourceRecord.line === 'number' && Number.isSafeInteger(sourceRecord.line) && sourceRecord.line >= 1
			? sourceRecord.line
			: undefined;
		nodes.push({
			id: node.id,
			kind: node.kind,
			resourceType: node.resourceType,
			name: node.name,
			label: node.label,
			hasSource: Boolean(sourceRecord),
			...(sourceFile ? { sourceFile } : {}),
			...(sourceLine ? { sourceLine } : {}),
		});
	}
	const edges: GraphEdge[] = [];
	for (const edge of value.edges) {
		if (!isRecord(edge)) {
			return undefined;
		}
		const ids = edgeNodeIds(edge);
		const kind = edge.kind ?? edge.referenceKind;
		if (!ids || !nodeIds.has(ids.fromId) || !nodeIds.has(ids.toId) || !isSafeText(kind, 128)) {
			return undefined;
		}
		edges.push({ ...ids, kind });
	}
	const diagnostics: GraphDiagnostic[] = [];
	for (const diagnostic of value.diagnostics) {
		if (!isRecord(diagnostic) || !isSafeText(diagnostic.code, 128) || !isSafeText(diagnostic.severity, 32) || !isSafeText(diagnostic.message, 1024)) {
			return undefined;
		}
		const source = parseDiagnosticSource(diagnostic.source);
		diagnostics.push({ code: diagnostic.code, severity: diagnostic.severity, message: diagnostic.message, ...(source ? { source } : {}) });
	}
	return {
		workspaceId,
		architectureId,
		sourceRevision: value.sourceRevision,
		status: value.status,
		nodes,
		edges,
		diagnostics
	};
}

function errorMessage(code: string): string {
	switch (code) {
		case 'STALE_SOURCE': return l10n.t(staleUserMessage(false));
		case 'UNSUPPORTED_FORMAT': return l10n.t('This workspace format is not supported.');
		case 'WORKSPACE_UNAVAILABLE': return l10n.t('That folder is missing or in use. If you deleted this architecture, restore it from Deleted architectures on the project dashboard, or from the Windows Recycle Bin.');
		case 'LIMIT_EXCEEDED': return l10n.t('The workspace exceeds the CloudForge inspection limit.');
		case 'SCOPE_DENIED': return l10n.t('This workspace is no longer active in this window.');
		case 'REGISTRY_UNAVAILABLE': return l10n.t('The provider registry could not be reached, or it has no release for that version and platform.');
		case 'ALREADY_EXISTS': return l10n.t('A different archive or folder with that name already exists.');
		case 'INVALID_STATE': return l10n.t('The requested action cannot run in the current architecture state.');
		case 'DEPLOYMENT_UNSAFE': return l10n.t('CloudForge blocked this deployment because its targets or state could not be verified safely.');
		case 'ENGINE_UNAVAILABLE': return l10n.t('Neither OpenTofu nor Terraform was found on PATH. Install an engine to run this operation.');
		default: return l10n.t('The CloudForge service could not complete the request.');
	}
}

/** Restore Center: told about every successful service call, so writes become history revisions. */
let serviceCallListener: ((method: string, params: Record<string, unknown>, value: unknown) => void) | undefined;
/** Records any history still waiting when the window closes (Restore Center). */
let flushHistoryOnExit: (() => Promise<void>) | undefined;

export async function deactivate(): Promise<void> {
	// Saved changes waiting to be grouped into a revision are recorded before the window goes.
	// Unsaved editor or canvas text is never recorded: VS Code hot exit and Studio drafts keep it.
	await Promise.race([flushHistoryOnExit?.(), new Promise(resolve => setTimeout(resolve, 1500))]);
}

async function callService<T>(method: string, params: Record<string, unknown>): Promise<ServiceResult<T>> {
	let result: unknown;
	try {
		result = await commands.executeCommand<unknown>('_cloudforge.callService', method, params);
	} catch {
		return { ok: false, error: { code: 'SERVICE_ERROR' } };
	}
	if (!isRecord(result) || typeof result.ok !== 'boolean') {
		return { ok: false, error: { code: 'SERVICE_ERROR' } };
	}
	if (result.ok === true) {
		if (method !== 'studioInput') { serviceCallListener?.(method, params, result.value); }
		return { ok: true, value: result.value as T };
	}
	return {
		ok: false,
		error: { code: isRecord(result.error) && typeof result.error.code === 'string' ? result.error.code : 'SERVICE_ERROR' }
	};
}

function showServiceError(error: ServiceError): void {
	void window.showErrorMessage(errorMessage(error.code));
}

async function readArchitecture(workspaceId: string, architectureId: string): Promise<ArchitectureGraph | undefined> {
	const result = await callService<unknown>('readArchitecture', { workspaceId, architectureId });
	if (!result.ok) {
		showServiceError(result.error);
		return undefined;
	}
	const graph = parseGraph(result.value, workspaceId, architectureId);
	if (!graph) {
		void window.showErrorMessage(l10n.t('The CloudForge service returned an invalid graph.'));
	}
	return graph;
}

async function choose<T extends { readonly displayName: string; readonly id: string }>(items: readonly T[], placeHolder: string): Promise<T | undefined> {
	const selected = await window.showQuickPick(items.map(item => ({ label: item.displayName, item })), { placeHolder });
	return selected?.item;
}

async function openWorkspace(
	provider: CloudForgeGraphProvider,
	treeView: TreeView<GraphTreeItem>,
	onGraphLoaded: (graph: ArchitectureGraph, architectureName: string) => void
): Promise<void> {
	let response: OpenWorkspaceCommandResult | undefined;
	try {
		response = await commands.executeCommand<OpenWorkspaceCommandResult>('_cloudforge.openWorkspace');
	} catch {
		void window.showErrorMessage(l10n.t('The CloudForge service could not be started.'));
		return;
	}
	if (response?.cancelled) {
		return;
	}

	provider.selectScope();
	treeView.message = undefined;
	const opened = response?.result;
	if (!opened) {
		showServiceError({ code: 'SERVICE_ERROR' });
		return;
	}
	if (!opened.ok) {
		showServiceError(opened.error);
		return;
	}
	let choice = parseWorkspaceChoice(opened.value);
	if (!choice) {
		void window.showErrorMessage(l10n.t('The CloudForge service returned an invalid workspace.'));
		return;
	}

	if (choice.selectionRequired) {
		if (choice.terraformRoots.length === 0) {
			void window.showErrorMessage(l10n.t('The CloudForge service did not return a Terraform root to select.'));
			return;
		}
		const selectedRoot = await choose(choice.terraformRoots.map(root => ({ id: root.candidateId, displayName: root.displayName })), l10n.t('Choose a Terraform root'));
		if (!selectedRoot) {
			return;
		}
		const selected = await callService<unknown>('chooseTerraformRoot', { workspaceId: choice.workspaceId, candidateId: selectedRoot.id });
		if (!selected.ok) {
			showServiceError(selected.error);
			return;
		}
		const selectedChoice = parseWorkspaceChoice(selected.value);
		if (!selectedChoice) {
			void window.showErrorMessage(l10n.t('The CloudForge service returned an invalid Terraform root.'));
			return;
		}
		choice = selectedChoice;
	} else if (choice.terraformRoots.length > 1) {
		void window.showErrorMessage(l10n.t('The CloudForge service did not require a Terraform root selection.'));
		return;
	}

	let architecture: WorkspaceArchitecture | undefined;
	if (choice.kind === 'project') {
		if (choice.architectures.length === 0) {
			void window.showErrorMessage(l10n.t('This project has no supported architectures.'));
			return;
		}
		const selectedArchitecture = await choose(choice.architectures.map(item => ({ ...item, id: item.architectureId })), l10n.t('Choose an architecture'));
		if (!selectedArchitecture) {
			return;
		}
		const selected = await callService<unknown>('selectArchitecture', {
			workspaceId: choice.workspaceId,
			architectureId: selectedArchitecture.id
		});
		if (!selected.ok) {
			showServiceError(selected.error);
			return;
		}
		if (!isRecord(selected.value) || selected.value.workspaceId !== choice.workspaceId || selected.value.architectureId !== selectedArchitecture.id) {
			void window.showErrorMessage(l10n.t('The CloudForge service returned an invalid architecture.'));
			return;
		}
		architecture = selectedArchitecture;
	} else {
		if (choice.architectures.length !== 1) {
			void window.showErrorMessage(l10n.t('The CloudForge service returned an invalid Terraform architecture.'));
			return;
		}
		architecture = choice.architectures[0];
	}
	if (!architecture) {
		return;
	}

	provider.selectScope({ workspaceId: choice.workspaceId, architectureId: architecture.architectureId });
	const loaded = await showGraph(provider, treeView, choice.workspaceId, architecture.architectureId);
	if (loaded) {
		onGraphLoaded(loaded, architecture.displayName);
	}
}

/** Reads an architecture that is already selected and shows it in the graph view. */
async function showGraph(provider: CloudForgeGraphProvider, treeView: TreeView<GraphTreeItem>, workspaceId: string, architectureId: string): Promise<ArchitectureGraph | undefined> {
	if (!provider.matchesScope(workspaceId, architectureId)) { return undefined; }
	const generation = provider.scopeGeneration;
	const graph = await readArchitecture(workspaceId, architectureId);
	if (!graph || generation !== provider.scopeGeneration) {
		return undefined;
	}
	provider.setGraph(graph);
	treeView.message = graphMessage(graph);
	return graph;
}

function graphMessage(graph: ArchitectureGraph | undefined): string | undefined {
	if (graph?.status === 'partial') {
		return l10n.t('This graph is partial. See Diagnostics for details.');
	}
	return graph && graph.nodes.length === 0 ? l10n.t('No resources were found in this architecture.') : undefined;
}

function toCanvasSnapshot(graph: ArchitectureGraph, architectureName: string): CanvasGraphSnapshot {
	return {
		workspaceId: graph.workspaceId,
		architectureId: graph.architectureId,
		architectureName,
		sourceRevision: graph.sourceRevision,
		status: graph.status,
		nodes: graph.nodes,
		edges: orientServiceEdgesForCanvas(graph.edges),
		diagnostics: graph.diagnostics,
	};
}

export function activate(context: ExtensionContext): void {
	const resourceIcons = new ResourceIconIndex(context.extensionUri);
	context.subscriptions.push(resourceIcons);
	const provider = new CloudForgeGraphProvider(resourceIcons);
	const treeView = window.createTreeView('cloudforge.resources', { treeDataProvider: provider });
	// The same graph also shows in the CloudForge side panel; Explorer keeps its copy.
	const panelTreeView = window.createTreeView('cloudforge.panel.resources', { treeDataProvider: provider });
	context.subscriptions.push(panelTreeView, provider.onDidChangeTreeData(() => { panelTreeView.message = graphMessage(provider.getGraph()); }));
	const problems = languages.createDiagnosticCollection('cloudforge');
	const lintProblems = languages.createDiagnosticCollection('cloudforge-lint');
	context.subscriptions.push(lintProblems);
	/** The canvas's own checks (Studio fields, ranges and rules), so Problems lists what the canvas counts. */
	const canvasProblems = languages.createDiagnosticCollection('cloudforge-canvas');
	context.subscriptions.push(canvasProblems);
	const planOutput = window.createOutputChannel(l10n.t('CloudForge Plan'));
	const deployOutput = window.createOutputChannel(l10n.t('CloudForge Deploy'));
	context.subscriptions.push(deployOutput);
	const readinessOutput = window.createOutputChannel(l10n.t('CloudForge Readiness'));
	const schemaDiffOutput = window.createOutputChannel(l10n.t('CloudForge Schema Diff'));
	const statusBar = window.createStatusBarItem(StatusBarAlignment.Left, 100);
	statusBar.command = 'cloudforge.openCanvas';
	statusBar.name = l10n.t('CloudForge Architecture');
	let currentArchitectureName = l10n.t('Architecture');
	let forgeHistory: ForgeHistory | undefined;
	let documents: ProjectDocuments | undefined;
	let restoreCenter: { refresh(): void } | undefined;
	// Restore Center (Stage 17): the service keeps architecture history; this records why things changed.
	const historyConfig = () => workspace.getConfiguration('cloudforge.history');
	const revisionService = new RevisionService(callService, () => Math.min(5000, Math.max(20, historyConfig().get<number>('maxRevisions', 500))));
	let historyErrorShown = false;
	const changeRecorder = new ChangeRecorder(revisionService, {
		writeDelayMs: 700,
		layoutDelayMs: 4000,
		canvasSettleMs: 1500,
		importWaitMs: 12_000,
		autoDelayMs: 15_000,
		autoMaxWaitMs: 120_000,
		recordLayout: () => historyConfig().get<boolean>('recordLayoutChanges', true),
		onError: message => {
			if (!historyErrorShown) {
				historyErrorShown = true;
				void window.showWarningMessage(l10n.t('CloudForge saved your change but could not add it to the architecture history: {0}', message));
			}
		},
	});
	context.subscriptions.push(
		changeRecorder.onDidRecord(() => restoreCenter?.refresh()),
		registerHistoryIntentHandlers({
			note: (ref, intent) => changeRecorder.noteWrite(ref, intent),
			checkpoint: async (ref, label) => {
				await changeRecorder.flushAll();
				await changeRecorder.recordNow(ref, { origin: 'system', operation: 'checkpoint', kind: 'checkpoint', label });
			},
		}),
		{ dispose: () => { serviceCallListener = undefined; void changeRecorder.flushAll(); } },
	);
	flushHistoryOnExit = () => changeRecorder.flushAll();
	/** Restore Center views listen here for unsaved / recording changes (no service call). */
	const workingListeners = new Set<(architectureId?: string) => void>();
	const workingChanged = (architectureId?: string) => {
		for (const listener of workingListeners) {
			listener(architectureId);
		}
	};
	context.subscriptions.push(changeRecorder.onDidChangePending(ref => workingChanged(ref.architectureId)));
	serviceCallListener = (method, params, value) => {
		const intent = intentForServiceWrite(method, value);
		if (intent && typeof params.workspaceId === 'string' && typeof params.architectureId === 'string') {
			changeRecorder.noteWrite({ workspaceId: params.workspaceId, architectureId: params.architectureId }, intent);
		}
	};
	const projectControllerRef: { current?: ReturnType<typeof activateProjects> } = {};
	const sharingRef: { current?: Sharing } = {};
	const terraformProvidersRef: { current?: ReturnType<typeof registerTerraformEditorProviders> } = {};
	const canvasRef: { current?: CloudForgeCanvasTabs } = {};
	const scheduleTfRefreshRef: { current?: () => void } = {};

	interface WritableTarget { readonly workspaceId: string; readonly architectureId: string }
	type WritableCall = (target: WritableTarget) => Promise<ServiceResult<unknown>>;

	/**
	 * The service mints new workspace and architecture ids each time CloudForge connects to a
	 * project, so a canvas opened before a reconnect holds ids it no longer grants and every save
	 * fails with SCOPE_DENIED. Map the canvas to the same architecture in the open project (local
	 * or linked), select it, and let the caller retry.
	 */
	async function recoverWritableTarget(stale: WritableTarget): Promise<WritableTarget | undefined> {
		const before = provider.getGraph();
		if (before?.workspaceId !== stale.workspaceId || before.architectureId !== stale.architectureId) { return undefined; }
		const controller = projectControllerRef.current;
		let project = controller?.current;
		if (controller && (!project || project.workspaceId === stale.workspaceId)) {
			// The service reconnected before the project view heard about it: reload to learn the new ids.
			await controller.refresh();
			project = controller.current;
			if (provider.getGraph() !== before) { return undefined; }
		}
		if (!project) {
			return undefined;
		}
		const matches = project.workspaceId === stale.workspaceId
			? project.architectures.filter(item => item.architectureId === stale.architectureId)
			: project.architectures.filter(item => item.displayName === currentArchitectureName);
		if (matches.length !== 1) {
			return undefined;
		}
		const target = { workspaceId: project.workspaceId, architectureId: matches[0].architectureId };
		const selected = await callService<unknown>('selectArchitecture', { ...target });
		if (!selected.ok || provider.getGraph() !== before) { return undefined; }
		canvas.rebind(stale, target);
		provider.selectScope(target, true);
		return target;
	}

	/** True when the architecture's files live in a linked repository rather than the project. */
	function isLinkedArchitecture(target: WritableTarget): boolean {
		const project = projectControllerRef.current?.current;
		return project?.workspaceId === target.workspaceId
			&& project.architectures.some(item => item.architectureId === target.architectureId && item.source === 'repository');
	}

	/** Shown when a canvas action still has no scope after trying to recover its architecture. */
	const lostProjectLinkMessage = () => l10n.t('This canvas lost its link to the open project, usually because CloudForge reconnected to the project folder. Reopen the architecture from the CloudForge panel, then try again.');

	/** Runs a save call, retrying once against the recovered target after a SCOPE_DENIED. */
	async function callWritable(target: WritableTarget, call: WritableCall): Promise<{ readonly result: ServiceResult<unknown>; readonly target: WritableTarget }> {
		const result = await call(target);
		if (result.ok || result.error.code !== 'SCOPE_DENIED') {
			return { result, target };
		}
		const recovered = await recoverWritableTarget(target);
		return recovered ? { result: await call(recovered), target: recovered } : { result, target };
	}

	function toVsSeverity(raw: string): DiagnosticSeverity {
		const lower = raw.toLowerCase();
		if (lower === 'error') {
			return DiagnosticSeverity.Error;
		}
		if (lower === 'warning' || lower === 'warn') {
			return DiagnosticSeverity.Warning;
		}
		return DiagnosticSeverity.Information;
	}

	/** The Problems code for a row about one resource: its address (and field), a link that opens the Studio form there. */
	function issueCode(architectureId: string, node: IssueNode, fieldPath: string | undefined, fallback?: string): Diagnostic['code'] {
		return {
			value: fallback ? `${fallback} · ${issueCodeLabel(node, fieldPath)}` : issueCodeLabel(node, fieldPath),
			target: Uri.parse(issueCommandLink({ architectureId, resourceId: node.id, fieldPath })),
		};
	}

	let architectureDiagnosticsWorkspace: string | undefined;
	const architectureDiagnosticsById = new Map<string, { readonly errors: number; readonly warnings: number }>();
	const lintDiagnosticsByArchId = new Map<string, { readonly errors: number; readonly warnings: number }>();
	const lintUrisByArchId = new Map<string, readonly Uri[]>();
	const canvasChecksByArchId = new Map<string, { readonly errors: number; readonly warnings: number }>();
	const canvasCheckUrisByArchId = new Map<string, readonly Uri[]>();
	const architectureDiagnosticsChanged = new EventEmitter<void>();
	context.subscriptions.push(architectureDiagnosticsChanged);

	function diagnosticArchitectureFolder(graph: Pick<ArchitectureGraph, 'workspaceId' | 'architectureId'>): Uri | undefined {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const architecture = project?.workspaceId === graph.workspaceId
			? project.architectures.find(item => item.architectureId === graph.architectureId) : undefined;
		const projectFolder = controller?.projectFolder();
		return projectFolder && architecture?.source === 'local' && isPathComponent(architecture.displayName)
			? Uri.joinPath(projectFolder, 'architectures', architecture.displayName) : undefined;
	}

	const canvasPublishTokens = new Map<string, object>();
	let problemsGeneration = 0;
	function syncProblems(
		graph: ArchitectureGraph | undefined,
		cliReport?: { readonly engine: 'openTofu' | 'terraform'; readonly diagnostics: readonly CanvasEngineValidateDiagnostic[] }
	): void {
		const generation = ++problemsGeneration;
		problems.clear();
		if (!graph) {
			return;
		}
		if (architectureDiagnosticsWorkspace !== graph.workspaceId) {
			architectureDiagnosticsWorkspace = graph.workspaceId;
			architectureDiagnosticsById.clear();
			lintDiagnosticsByArchId.clear();
			lintUrisByArchId.clear();
			lintProblems.clear();
			canvasChecksByArchId.clear();
			canvasCheckUrisByArchId.clear();
			canvasPublishTokens.clear();
			canvasProblems.clear();
		}
		let errorCount = 0;
		let warningCount = 0;
		const folder = diagnosticArchitectureFolder(graph);
		const byUri = new Map<string, { uri: Uri; list: Diagnostic[] }>();
		const pushDiag = (uri: Uri | undefined, diag: Diagnostic) => {
			if (diag.severity === DiagnosticSeverity.Error) { errorCount++; }
			else if (diag.severity === DiagnosticSeverity.Warning) { warningCount++; }
			if (!uri) { return; }
			const key = uri.toString();
			let bucket = byUri.get(key);
			if (!bucket) {
				bucket = { uri, list: [] };
				byUri.set(key, bucket);
			}
			bucket.list.push(diag);
		};
		const zeroRange = new Range(new Position(0, 0), new Position(0, 0));
		const fileUri = (relative: string | undefined): Uri | undefined => {
			const safeRel = relative && !relative.startsWith('/') && !relative.includes('..') && !/^[A-Za-z]:/.test(relative)
				? relative.replace(/\\/g, '/')
				: undefined;
			return folder && safeRel ? Uri.joinPath(folder, ...safeRel.split('/').filter(Boolean)) : undefined;
		};
		const lineRange = (line?: number, column?: number) => {
			const position = new Position(typeof line === 'number' && line > 0 ? line - 1 : 0, typeof column === 'number' && column > 0 ? column - 1 : 0);
			return new Range(position, position);
		};
		for (const d of graph.diagnostics) {
			// Each diagnostic sits where the service found it, so identical messages are not folded into one row.
			const diag = new Diagnostic(d.source ? lineRange(d.source.line, d.source.column) : zeroRange, d.message, toVsSeverity(d.severity));
			diag.source = 'CloudForge';
			// Name the resource whose block holds the line, and link the row to its Studio form.
			const owner = nodeForLocation(graph.nodes, d.source?.file, d.source?.line);
			diag.code = owner ? issueCode(graph.architectureId, owner, undefined, d.code) : d.code;
			// Without a file the diagnostic is still counted; it has no Problems row (as before).
			pushDiag(d.source ? fileUri(d.source.file) : undefined, diag);
		}
		if (cliReport) {
			for (const d of cliReport.diagnostics) {
				const lineIdx = typeof d.line === 'number' && d.line > 0 ? d.line - 1 : 0;
				const range = new Range(new Position(lineIdx, 0), new Position(lineIdx, 0));
				const safeRel = d.filename && !/^[\\/]/.test(d.filename) && !d.filename.includes('..') && !d.filename.includes(':')
					? d.filename.replace(/\\/g, '/')
					: undefined;
				const uri = folder && safeRel ? Uri.joinPath(folder, ...safeRel.split('/').filter(Boolean)) : undefined;
				const msg = d.detail ? `${d.summary}: ${d.detail}` : d.summary;
				const diag = new Diagnostic(range, msg, toVsSeverity(d.severity));
				diag.source = cliReport.engine === 'openTofu' ? 'CloudForge (OpenTofu)' : 'CloudForge (Terraform)';
				const owner = nodeForAddress(graph.nodes, d.address) ?? nodeForLocation(graph.nodes, d.filename, d.line);
				if (owner) {
					diag.code = issueCode(graph.architectureId, owner, undefined);
				} else if (d.address) {
					diag.code = d.address;
				}
				pushDiag(uri, diag);
			}
		}
		for (const { uri, list } of byUri.values()) {
			void workspace.fs.stat(uri).then(stat => {
				if (generation === problemsGeneration && (stat.type & FileType.File) !== 0) {
					problems.set(uri, list);
				}
			}, () => { /* A missing file has no usable Problems destination. */ });
		}
		architectureDiagnosticsById.set(graph.architectureId, { errors: errorCount, warnings: warningCount });
		architectureDiagnosticsChanged.fire();
	}

	/**
	 * Publishes the canvas's own checks for one architecture: on the resource's file and line when the
	 * resource has an existing source file. A resource that is not saved yet gets its row in the file it will go to.
	 */
	const draftIssueIds = new Map<string, ReadonlySet<string>>();
	function syncCanvasChecks(workspaceId: string, architectureId: string, findings: readonly CanvasCheckFinding[]): void {
		for (const uri of canvasCheckUrisByArchId.get(architectureId) ?? []) {
			canvasProblems.delete(uri);
		}
		canvasCheckUrisByArchId.delete(architectureId);
		const token = {};
		if (findings.length) { canvasPublishTokens.set(architectureId, token); }
		else { canvasPublishTokens.delete(architectureId); }
		if (architectureDiagnosticsWorkspace !== undefined && architectureDiagnosticsWorkspace !== workspaceId) {
			return;
		}
		const before = canvasChecksByArchId.get(architectureId);
		const graph = provider.getGraph();
		const nodes = graph?.workspaceId === workspaceId && graph.architectureId === architectureId ? new Map(graph.nodes.map(node => [node.id, node])) : new Map<string, GraphNode>();
		const folder = diagnosticArchitectureFolder({ workspaceId, architectureId });
		const byUri = new Map<string, { uri: Uri; list: Diagnostic[] }>();
		let errors = 0;
		let warnings = 0;
		const drafts = new Set<string>();
		draftIssueIds.set(architectureId, drafts);
		for (const finding of findings) {
			const node = nodes.get(finding.resourceId);
			if (finding.severity === 'error') { errors++; } else { warnings++; }
			// A resource that is only on the canvas has no line of its own yet; its row says so and still opens its form.
			const draft = node ? undefined : finding.draft;
			if (draft) { drafts.add(finding.resourceId); }
			const rel = draft ? draftIssueFile(draft.file, [...nodes.values()].map(item => item.sourceFile)) : node?.sourceFile;
			if (!folder || !rel || !isValidTfFileName(rel)) { continue; }
			const uri = Uri.joinPath(folder, rel);
			const line = node?.sourceLine && node.sourceLine > 0 ? node.sourceLine - 1 : 0;
			// The code names the resource and field; clicking it opens the Studio form on that field.
			const diag = new Diagnostic(new Range(line, 0, line, 0), draft ? l10n.t('Not saved to Terraform yet: {0}', finding.message) : finding.message, finding.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning);
			diag.source = 'CloudForge canvas';
			if (node) {
				diag.code = issueCode(architectureId, node, finding.path);
			} else if (draft) {
				diag.code = issueCode(architectureId, { id: finding.resourceId, resourceType: draft.type, name: draft.name }, finding.path);
			}
			const bucket = byUri.get(uri.toString()) ?? { uri, list: [] };
			bucket.list.push(diag);
			byUri.set(uri.toString(), bucket);
		}
		for (const { uri, list } of byUri.values()) {
			void workspace.fs.stat(uri).then(stat => {
				if (canvasPublishTokens.get(architectureId) === token && (stat.type & FileType.File) !== 0) {
					canvasProblems.set(uri, list);
				}
			}, () => { /* Draft-only or missing files have no native Problems destination. */ });
		}
		canvasCheckUrisByArchId.set(architectureId, [...byUri.values()].map(bucket => bucket.uri));
		if (findings.length) {
			canvasChecksByArchId.set(architectureId, { errors, warnings });
		} else {
			canvasChecksByArchId.delete(architectureId);
		}
		if (before?.errors !== (findings.length ? errors : undefined) || before?.warnings !== (findings.length ? warnings : undefined)) {
			architectureDiagnosticsChanged.fire();
		}
	}

	let bufferCaptureGeneration = 0;
	let latestBufferSnapshot: CoherentBufferSnapshot | undefined;
	let lastLiveDirty = false;
	let lastRestoreDirty = '';
	let lastWorkingSync: { readonly architectureId: string; readonly detail: string; readonly tone: 'work' | 'warning' } | undefined;
	function refreshRestoreForWorkingCopy(): void {
		const name = currentArchitectureName || '';
		const files = workingCopyFiles(name, workspace.textDocuments.map(document => ({
			path: document.uri.scheme === 'file' ? document.uri.fsPath : '',
			dirty: document.isDirty,
		})));
		const sync = lastWorkingSync?.architectureId === provider.getGraph()?.architectureId ? lastWorkingSync : undefined;
		const key = `${name}\n${sync?.detail ?? ''}\n${sync?.tone ?? ''}\n${files.join('\n')}`;
		if (key === lastRestoreDirty) {
			return;
		}
		lastRestoreDirty = key;
		restoreCenter?.refresh();
	}
	function rememberWorkingSync(architectureId: string, status: CanvasLiveProjectionPayload['status'], incomplete: boolean): void {
		const next = workingCopyStatus(status, incomplete);
		lastWorkingSync = next ? { architectureId, detail: next.detail, tone: next.tone } : undefined;
		refreshRestoreForWorkingCopy();
	}
	let lastLiveKey = '';
	const saveAllPreviewTargets = new Map<string, readonly string[] | 'allHcl'>();
	/** Save previews that delete blocks. */
	const removalPreviews = new Set<string>();

	const liveProjectionCoordinator = new BufferSnapshotCoordinator<CanvasLiveProjectionPayload>({
		debounceMs: 250,
		async transport(snapshot, signal) {
			const request = buildEphemeralSnapshotRequest(snapshot);
			const result = await callService<unknown>('projectEphemeralSnapshot', { ...request });
			if (signal.aborted) {
				return { ok: false, reason: 'cancelled' };
			}
			if (!result.ok) {
				return { ok: false, reason: result.error.code, stale: result.error.code === 'STALE_SOURCE' };
			}
			const parsed = parseEphemeralSnapshotResponse(result.value, currentArchitectureName);
			if (!parsed) {
				return { ok: false, reason: 'INVALID_RESPONSE' };
			}
			return { ok: true, value: parsed };
		},
	});

	function scheduleLiveBufferProjection(graph: ArchitectureGraph, allowSaveRevertRefresh: boolean): void {
		const panel = canvasRef.current;
		if (!panel?.isOpenFor(graph)) {
			liveProjectionCoordinator.cancel();
			return;
		}
		const archKey = `${graph.workspaceId}:${graph.architectureId}:${graph.sourceRevision}`;
		if (lastLiveKey !== archKey) {
			liveProjectionCoordinator.cancel();
			lastLiveDirty = false;
			lastLiveKey = archKey;
		}
		const snapshot = captureActiveBuffers(graph);
		if (!snapshot) {
			liveProjectionCoordinator.cancel();
			lastLiveDirty = false;
			return;
		}
		if (snapshot.dirtyCount === 0) {
			liveProjectionCoordinator.cancel();
			if (allowSaveRevertRefresh && lastLiveDirty) {
				lastLiveDirty = false;
				rememberWorkingSync(graph.architectureId, 'saved', false);
				panel.postLiveProjection({
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					diskSourceRevision: graph.sourceRevision,
					generation: snapshot.generation,
					status: 'saved',
					incomplete: false,
					hasDirtyBuffers: false,
					dirtyFiles: [],
					omittedFiles: [],
					fileStates: [],
					diagnostics: [],
				});
				scheduleTfRefreshRef.current?.();
			} else {
				lastLiveDirty = false;
			}
			return;
		}
		lastLiveDirty = true;
		const dirtyFiles = snapshot.entries.filter(entry => entry.dirty).map(entry => entry.relativePath);
		void liveProjectionCoordinator.schedule(snapshot).then(outcome => {
			if (outcome.status === 'superseded' || outcome.status === 'cancelled') {
				return;
			}
			const current = provider.getGraph();
			if (!current || current.workspaceId !== snapshot.workspaceId || current.architectureId !== snapshot.architectureId || current.sourceRevision !== snapshot.diskSourceRevision) {
				return;
			}
			if (outcome.status === 'current' && outcome.value) {
				rememberWorkingSync(snapshot.architectureId, outcome.value.status, outcome.value.incomplete);
				canvasRef.current?.postLiveProjection(outcome.value);
				return;
			}
			if (outcome.status === 'stale') {
				rememberWorkingSync(snapshot.architectureId, 'stale', snapshot.incomplete);
				canvasRef.current?.postLiveProjection({
					workspaceId: snapshot.workspaceId,
					architectureId: snapshot.architectureId,
					diskSourceRevision: snapshot.diskSourceRevision,
					generation: snapshot.generation,
					status: 'stale',
					incomplete: snapshot.incomplete,
					hasDirtyBuffers: true,
					dirtyFiles,
					omittedFiles: snapshot.omittedFiles,
					fileStates: [],
					diagnostics: [],
					reason: l10n.t('Workspace files changed on disk while projecting unsaved buffers.'),
				});
				scheduleTfRefreshRef.current?.();
				return;
			}
			rememberWorkingSync(snapshot.architectureId, 'unavailable', snapshot.incomplete);
			canvasRef.current?.postLiveProjection({
				workspaceId: snapshot.workspaceId,
				architectureId: snapshot.architectureId,
				diskSourceRevision: snapshot.diskSourceRevision,
				generation: snapshot.generation,
				status: 'unavailable',
				incomplete: snapshot.incomplete,
				hasDirtyBuffers: true,
				dirtyFiles,
				omittedFiles: snapshot.omittedFiles,
				fileStates: [],
				diagnostics: [],
				reason: outcome.reason ?? 'SERVICE_ERROR',
			});
			// The service missed this projection (crash, restart, or a refused read).
			// Re-read the files and rebase the canvas. Undo is left alone.
			scheduleTfRefreshRef.current?.();
		});
	}

	function resolveActiveArchitectureRoot(graph: ArchitectureGraph): string | undefined {
		const folder = workspace.workspaceFolders?.[0]?.uri;
		if (!folder) {
			return undefined;
		}
		const project = projectControllerRef.current?.current;
		if (project && project.workspaceId === graph.workspaceId) {
			const architecture = project.architectures.find(item => item.architectureId === graph.architectureId);
			if (!architecture || architecture.source !== 'local' || !isPathComponent(architecture.displayName)) {
				return undefined;
			}
			return Uri.joinPath(folder, 'architectures', architecture.displayName).fsPath;
		}
		return folder.fsPath;
	}

	function captureActiveBuffers(graph: ArchitectureGraph | undefined): CoherentBufferSnapshot | undefined {
		if (!graph) {
			latestBufferSnapshot = undefined;
			return undefined;
		}
		const rootFsPath = resolveActiveArchitectureRoot(graph);
		if (!rootFsPath) {
			latestBufferSnapshot = undefined;
			return undefined;
		}
		bufferCaptureGeneration += 1;
		latestBufferSnapshot = captureBufferSnapshot(
			{
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				diskSourceRevision: graph.sourceRevision,
				rootFsPath,
			},
			workspace.textDocuments.map(doc => ({
				scheme: doc.uri.scheme,
				fsPath: doc.uri.fsPath,
				version: doc.version,
				dirty: doc.isDirty,
				text: doc.getText(),
			})),
			bufferCaptureGeneration,
		);
		return latestBufferSnapshot;
	}

	function dirtyBufferSaveError(
		workspaceId: string,
		architectureId: string,
		targetFiles?: readonly string[],
		mode: 'targets' | 'allHcl' = 'targets',
	): { readonly code: string; readonly message: string } | undefined {
		const graph = provider.getGraph();
		if (!graph || graph.workspaceId !== workspaceId || graph.architectureId !== architectureId) {
			return undefined;
		}
		const snapshot = captureActiveBuffers(graph);
		if (!snapshot) {
			return undefined;
		}
		const conflicts = findDirtyTargetConflicts(snapshot, targetFiles, mode);
		if (!conflicts.length) {
			return undefined;
		}
		return {
			code: 'DIRTY_EDITOR_BUFFER',
			message: l10n.t('Save or discard unsaved editor changes in {0} before saving from Studio.', conflicts.join(', ')),
		};
	}

	function rememberRemoval(token: string): void {
		removalPreviews.add(token);
		if (removalPreviews.size > 16) {
			for (const oldest of removalPreviews) { removalPreviews.delete(oldest); break; }
		}
	}
	function rememberSaveAllTargets(token: string, targets: readonly string[] | 'allHcl'): void {
		saveAllPreviewTargets.set(token, targets);
		if (saveAllPreviewTargets.size > 16) {
			const oldest = saveAllPreviewTargets.keys().next().value;
			if (oldest !== undefined) {
				saveAllPreviewTargets.delete(oldest);
			}
		}
	}

	function updateStatusBarContent(graph: ArchitectureGraph): void {
		const snapshot = captureActiveBuffers(graph);
		const dirtySummary = snapshot ? formatDirtyBufferSummary(snapshot) : undefined;
		statusBar.text = `$(type-hierarchy) CloudForge: ${currentArchitectureName} · rev ${graph.sourceRevision.slice(0, 8)}`;
		const baseTooltip = l10n.t(
			'{0} ({1} resources, {2} diagnostics) — Click to open Architecture Canvas',
			currentArchitectureName,
			graph.nodes.length,
			graph.diagnostics.length
		);
		statusBar.tooltip = dirtySummary ? `${baseTooltip} · ${dirtySummary}` : baseTooltip;
		statusBar.show();
	}

	function updateStatusBar(graph: ArchitectureGraph | undefined): void {
		terraformProvidersRef.current?.refresh();
		if (!graph) {
			liveProjectionCoordinator.cancel();
			lastLiveDirty = false;
			lastLiveKey = '';
			lastWorkingSync = undefined;
			latestBufferSnapshot = undefined;
			statusBar.hide();
			refreshRestoreForWorkingCopy();
			return;
		}
		updateStatusBarContent(graph);
		scheduleLiveBufferProjection(graph, false);
	}

	/** A canvas opened before the project reconnected holds old ids: recover them once, as saving does. */
	async function openInScope(target: WritableTarget, open: (at: WritableTarget) => Thenable<unknown>): Promise<unknown> {
		const result = await open(target);
		if (!isRecord(result) || result.ok !== false || !isRecord(result.error) || result.error.code !== 'SCOPE_DENIED') { return result; }
		const recovered = await recoverWritableTarget(target);
		return recovered ? open(recovered) : result;
	}

	async function openNodeSource(workspaceId: string, architectureId: string, sourceRevision: string, nodeId: string): Promise<string | undefined> {
		try {
			const result = await openInScope({ workspaceId, architectureId }, at => commands.executeCommand<unknown>('_cloudforge.openSource', at.workspaceId, at.architectureId, sourceRevision, nodeId));
			if (isRecord(result) && result.ok === false) {
				const code = isRecord(result.error) && typeof result.error.code === 'string' ? result.error.code : 'SERVICE_ERROR';
				if (code !== 'STALE_SOURCE' && code !== 'DIRTY_EDITOR_BUFFER') {
					showServiceError({ code });
				}
				return code;
			}
			return undefined;
		} catch {
			void window.showErrorMessage(l10n.t('The source location could not be opened.'));
			return 'SERVICE_ERROR';
		}
	}

	async function openSourceLocation(workspaceId: string, architectureId: string, sourceRevision: string, fileName: string, line?: number, column?: number): Promise<string | undefined> {
		try {
			const result = await openInScope({ workspaceId, architectureId }, at => commands.executeCommand<unknown>('_cloudforge.openSourceLocation', at.workspaceId, at.architectureId, sourceRevision, fileName, line, column));
			if (isRecord(result) && result.ok === false) {
				const code = isRecord(result.error) && typeof result.error.code === 'string' ? result.error.code : 'SERVICE_ERROR';
				if (code !== 'STALE_SOURCE') {
					showServiceError({ code });
				}
				return code;
			}
			return undefined;
		} catch {
			void window.showErrorMessage(l10n.t('The source location could not be opened.'));
			return 'SERVICE_ERROR';
		}
	}

	let activeValidation: { readonly workspaceId: string; readonly runId: string; cancelled: boolean } | undefined;
	/** Token of the last focused save preview, so its apply sends only the token. */
	let focusedSaveToken: string | undefined;
	let validationAttempt = 0;
	let lastValidationRunId: string | null = null;
	/** Palette schema version chosen per provider in Studio's version picker (workspace state). */
	const PALETTE_VERSIONS_KEY = 'cloudforge.paletteVersions';
	let cachedCatalogueSnapshots: Promise<readonly CanvasCatalogueSnapshot[]> | undefined;
	let catalogueContext = '';
	let identityLibraryOpened = false;
	let cachedCatalogueTypes: Promise<readonly CanvasCatalogueTypes[]> | undefined;
	const cachedLiveSchemas = new Map<string, FormSchema | null>();
	const selectedSchemaKeys = new Map<string, string>();
	const selectedSchemaSnapshots = new Map<string, CanvasCatalogueSnapshot>();
	const schemaContext = () => {
		const graph = provider.getGraph();
		return graph ? JSON.stringify([graph.workspaceId, graph.architectureId, graph.sourceRevision]) : '';
	};
	const selectedSchemaKey = (kind: string, typeName: string) => selectedSchemaKeys.get(`${schemaContext()}:${kind}:${typeName}`);
	const cachedCloudRegions = new Map<'azure' | 'aws' | 'google', CanvasCloudRegionsPayload | null>();
	/** Session-only TTL cache with in-flight promise coalescing so concurrent requests share one CLI call. */
	class TimedCache<T> {
		private readonly entries = new Map<string, { value: T; expiresAt: number }>();
		private readonly inFlight = new Map<string, Promise<T>>();
		private generation = 0;
		constructor(private readonly ttlMs: number) {}
		get(key: string): T | undefined {
			const entry = this.entries.get(key);
			if (!entry) { return undefined; }
			if (Date.now() >= entry.expiresAt) {
				this.entries.delete(key);
				return undefined;
			}
			return entry.value;
		}
		getOrLoad(key: string, refresh: boolean, loader: () => Promise<T>, shouldCache: (value: T) => boolean): Promise<T> {
			if (!refresh) {
				const cached = this.get(key);
				if (cached !== undefined) { return Promise.resolve(cached); }
				const pending = this.inFlight.get(key);
				if (pending) { return pending; }
			}
			const gen = this.generation;
			const promise = loader().then(value => {
				if (this.generation === gen && shouldCache(value)) { this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs }); }
				return value;
			}).finally(() => {
				if (this.inFlight.get(key) === promise) { this.inFlight.delete(key); }
			});
			this.inFlight.set(key, promise);
			return promise;
		}
		clear(): void {
			this.generation++;
			this.entries.clear();
			this.inFlight.clear();
		}
	}

	const OFFERINGS_TTL_MS = 5 * 60_000;
	const LIVE_INVENTORY_TTL_MS = 60_000;

	/** Session-only in-memory cache of live Azure VM SKUs keyed by `workspaceId|location`. Never persisted or sent to AI. */
	const cachedAzureVmSizes = new TimedCache<CanvasAzureVmSizesPayload>(OFFERINGS_TTL_MS);

	async function loadAzureVmSizes(workspaceId: string, location: string, refresh = false): Promise<CanvasAzureVmSizesPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureVmSizes.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzureVmSizes', { workspaceId, location: normalized });
			if (!result.ok) {
				return {
					status: 'failed',
					detail: l10n.t('Unable to query Azure VM SKUs from the local service.'),
					location: normalized,
					refreshedAt: new Date().toISOString(),
					skus: [],
					truncated: false,
				};
			}
			return parseAzureVmSizesPayload(result.value, normalized) ?? {
				status: 'failed',
				detail: l10n.t('The local service returned an unexpected Azure VM SKU response.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				skus: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	/**
	 * Azure list prices for VM sizes, keyed by `location|currency`. Public catalogue data only (no account,
	 * no project data), kept in memory and in global state for a day so pickers open without refetching.
	 */
	const azureVmPricesInFlight = new Map<string, Promise<CanvasAzureVmPricesPayload>>();
	const AZURE_VM_PRICES_TTL_MS = 24 * 60 * 60 * 1000;
	async function loadAzureVmPrices(location: string, refresh = false): Promise<CanvasAzureVmPricesPayload> {
		const config = workspace.getConfiguration('cloudforge.pricing');
		const currency = normalizePriceCurrency(config.get<string>('currency', 'USD'));
		const normalized = location.trim().toLowerCase();
		if (!config.get<boolean>('retailPrices', true)) {
			return { status: 'disabled', detail: l10n.t('Price lookups are turned off (cloudforge.pricing.retailPrices).'), location: normalized, currency, retrievedAt: new Date().toISOString(), source: AZURE_RETAIL_PRICES_SOURCE, prices: [] };
		}
		const key = `${normalized}|${currency}`;
		const stateKey = `cloudforge.pricing.azureVm.${key}`;
		if (!refresh) {
			const stored = parseAzureVmPricesPayload(context.globalState.get<unknown>(stateKey));
			if (stored && stored.location === normalized && Date.now() - Date.parse(stored.retrievedAt) < AZURE_VM_PRICES_TTL_MS) {
				return stored;
			}
		}
		const pending = azureVmPricesInFlight.get(key);
		if (pending) {
			return pending;
		}
		const run = fetchAzureVmPrices(normalized, currency, (url, init) => fetch(url, init)).then(async payload => {
			if (payload.status === 'ok') {
				await context.globalState.update(stateKey, payload);
			}
			return payload;
		}).finally(() => azureVmPricesInFlight.delete(key));
		azureVmPricesInFlight.set(key, run);
		return run;
	}

	/** Session-only in-memory cache of live Azure AKS versions keyed by `workspaceId|location`. Never persisted or sent to AI. */
	const cachedAzureAksVersions = new TimedCache<CanvasAzureAksVersionsPayload>(OFFERINGS_TTL_MS);

	async function loadAzureAksVersions(workspaceId: string, location: string, refresh = false): Promise<CanvasAzureAksVersionsPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureAksVersions.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzureAksVersions', { workspaceId, location: normalized });
			if (!result.ok) {
				return {
					status: 'failed',
					detail: l10n.t('Unable to query Azure AKS versions from the local service.'),
					location: normalized,
					refreshedAt: new Date().toISOString(),
					versions: [],
					truncated: false,
				};
			}
			return parseAzureAksVersionsPayload(result.value, normalized) ?? {
				status: 'failed',
				detail: l10n.t('The local service returned an unexpected Azure AKS version response.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				versions: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	/** Session-only in-memory caches for live offerings (5 min TTL) and inventory/quotas (60 s TTL). Never persisted or sent to AI. */
	const cachedAzureDiskSkus = new TimedCache<CanvasAzureDiskSkusPayload>(OFFERINGS_TTL_MS);
	const cachedAzureVmImages = new TimedCache<CanvasAzureVmImagesPayload>(OFFERINGS_TTL_MS);
	const cachedAwsInstanceTypes = new TimedCache<CanvasAwsInstanceTypesPayload>(OFFERINGS_TTL_MS);
	const cachedAwsEksVersions = new TimedCache<CanvasAwsEksVersionsPayload>(OFFERINGS_TTL_MS);
	const cachedGcpMachineTypes = new TimedCache<CanvasGcpMachineTypesPayload>(OFFERINGS_TTL_MS);
	const cachedGcpGkeVersions = new TimedCache<CanvasGcpGkeVersionsPayload>(OFFERINGS_TTL_MS);
	const cachedAzurePostgresSkus = new TimedCache<CanvasAzurePostgresSkusPayload>(OFFERINGS_TTL_MS);
	const cachedAwsRdsOfferings = new TimedCache<CanvasAwsRdsOfferingsPayload>(OFFERINGS_TTL_MS);
	const cachedGcpSqlTiers = new TimedCache<CanvasGcpSqlTiersPayload>(OFFERINGS_TTL_MS);
	const cachedAzureStorageSkus = new TimedCache<CanvasAzureStorageSkusPayload>(OFFERINGS_TTL_MS);
	const cachedAwsAvailabilityZones = new TimedCache<CanvasAwsAvailabilityZonesPayload>(OFFERINGS_TTL_MS);
	const cachedGcpZones = new TimedCache<CanvasGcpZonesPayload>(OFFERINGS_TTL_MS);
	const cachedAzureResourceGroups = new TimedCache<CanvasAzureResourceGroupsPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAzureExistingResources = new TimedCache<AzureExistingResourcesPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAwsVpcs = new TimedCache<CanvasAwsVpcsPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedGcpNetworks = new TimedCache<CanvasGcpNetworksPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAzureComputeQuotas = new TimedCache<AzureComputeQuotasPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAwsComputeQuotas = new TimedCache<AwsComputeQuotasPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedGcpComputeQuotas = new TimedCache<GcpComputeQuotasPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAzureKeyVaults = new TimedCache<AzureKeyVaultsPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedAwsSecrets = new TimedCache<AwsSecretsPayload>(LIVE_INVENTORY_TTL_MS);
	const cachedGcpSecrets = new TimedCache<GcpSecretsPayload>(LIVE_INVENTORY_TTL_MS);

	async function loadAzureDiskSkus(workspaceId: string, location: string, refresh = false): Promise<CanvasAzureDiskSkusPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureDiskSkus.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzureDiskSkus', { workspaceId, location: normalized });
			return (result.ok ? parseAzureDiskSkusPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('Unable to query Azure Managed Disk SKUs from the local service.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				skus: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureVmImages(workspaceId: string, location: string, refresh = false): Promise<CanvasAzureVmImagesPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureVmImages.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzureVmImages', { workspaceId, location: normalized });
			return (result.ok ? parseAzureVmImagesPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('Unable to query Azure VM images from the local service.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				images: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsInstanceTypes(workspaceId: string, region: string, refresh = false): Promise<CanvasAwsInstanceTypesPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsInstanceTypes.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAwsInstanceTypes', { workspaceId, region: normalized });
			return (result.ok ? parseAwsInstanceTypesPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live AWS EC2 instance types for this region.'),
				region: normalized,
				refreshedAt: new Date().toISOString(),
				instanceTypes: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsEksVersions(workspaceId: string, region: string, refresh = false): Promise<CanvasAwsEksVersionsPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsEksVersions.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAwsEksVersions', { workspaceId, region: normalized });
			return (result.ok ? parseAwsEksVersionsPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live AWS EKS versions for this region.'),
				region: normalized,
				refreshedAt: new Date().toISOString(),
				versions: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpMachineTypes(workspaceId: string, location: string, refresh = false): Promise<CanvasGcpMachineTypesPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedGcpMachineTypes.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listGcpMachineTypes', { workspaceId, location: normalized });
			return (result.ok ? parseGcpMachineTypesPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live GCP machine types for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				machineTypes: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpGkeVersions(workspaceId: string, location: string, refresh = false): Promise<CanvasGcpGkeVersionsPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedGcpGkeVersions.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listGcpGkeVersions', { workspaceId, location: normalized });
			return (result.ok ? parseGcpGkeVersionsPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live GCP GKE versions for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				versions: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzurePostgresSkus(workspaceId: string, location: string, refresh = false): Promise<CanvasAzurePostgresSkusPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzurePostgresSkus.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzurePostgresSkus', { workspaceId, location: normalized });
			return (result.ok ? parseAzurePostgresSkusPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live Azure PostgreSQL SKUs for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				skus: [],
				versions: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsRdsOfferings(workspaceId: string, region: string, engine: string, refresh = false): Promise<CanvasAwsRdsOfferingsPayload> {
		const normalizedRegion = region.trim().toLowerCase();
		const normalizedEngine = engine.trim().toLowerCase();
		return cachedAwsRdsOfferings.getOrLoad(`${workspaceId}|${normalizedRegion}|${normalizedEngine}`, refresh, async () => {
			const result = await callService<unknown>('listAwsRdsOfferings', { workspaceId, region: normalizedRegion, engine: normalizedEngine });
			return (result.ok ? parseAwsRdsOfferingsPayload(result.value, normalizedRegion, normalizedEngine) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live AWS RDS offerings for this region.'),
				region: normalizedRegion,
				engine: normalizedEngine,
				refreshedAt: new Date().toISOString(),
				instanceClasses: [],
				versions: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpSqlTiers(workspaceId: string, location: string, refresh = false): Promise<CanvasGcpSqlTiersPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedGcpSqlTiers.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listGcpSqlTiers', { workspaceId, location: normalized });
			return (result.ok ? parseGcpSqlTiersPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live GCP Cloud SQL tiers for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				tiers: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureStorageSkus(workspaceId: string, location: string, refresh = false): Promise<CanvasAzureStorageSkusPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureStorageSkus.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAzureStorageSkus', { workspaceId, location: normalized });
			return (result.ok ? parseAzureStorageSkusPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live Azure Storage SKUs for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				skus: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsAvailabilityZones(workspaceId: string, region: string, refresh = false): Promise<CanvasAwsAvailabilityZonesPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsAvailabilityZones.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAwsAvailabilityZones', { workspaceId, region: normalized });
			return (result.ok ? parseAwsAvailabilityZonesPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live AWS availability zones for this region.'),
				region: normalized,
				refreshedAt: new Date().toISOString(),
				zones: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpZones(workspaceId: string, location: string, refresh = false): Promise<CanvasGcpZonesPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedGcpZones.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listGcpZones', { workspaceId, location: normalized });
			return (result.ok ? parseGcpZonesPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not query live GCP zones for this location.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				zones: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureResourceGroups(workspaceId: string, refresh = false): Promise<CanvasAzureResourceGroupsPayload> {
		return cachedAzureResourceGroups.getOrLoad(workspaceId, refresh, async () => {
			const result = await callService<unknown>('listAzureResourceGroups', { workspaceId });
			return (result.ok ? parseAzureResourceGroupsPayload(result.value) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list Azure Resource Groups.'),
				refreshedAt: new Date().toISOString(),
				groups: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureExistingResources(workspaceId: string, resourceType: string, refresh = false): Promise<AzureExistingResourcesPayload> {
		return cachedAzureExistingResources.getOrLoad(`${workspaceId}|${resourceType}`, refresh, async () => {
			const result = await callService<unknown>('listAzureExistingResources', { workspaceId, resourceType });
			return (result.ok ? parseAzureExistingResourcesPayload(result.value, resourceType) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list existing Azure resources. Update the CloudForge service if this keeps happening.'),
				resourceType,
				refreshedAt: new Date().toISOString(),
				resources: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsVpcs(workspaceId: string, region: string, refresh = false): Promise<CanvasAwsVpcsPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsVpcs.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const result = await callService<unknown>('listAwsVpcs', { workspaceId, region: normalized });
			return (result.ok ? parseAwsVpcsPayload(result.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list AWS VPCs for this region.'),
				region: normalized,
				refreshedAt: new Date().toISOString(),
				vpcs: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpNetworks(workspaceId: string, refresh = false): Promise<CanvasGcpNetworksPayload> {
		return cachedGcpNetworks.getOrLoad(workspaceId, refresh, async () => {
			const result = await callService<unknown>('listGcpNetworks', { workspaceId });
			return (result.ok ? parseGcpNetworksPayload(result.value) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list GCP VPC Networks.'),
				refreshedAt: new Date().toISOString(),
				networks: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureComputeQuotas(workspaceId: string, location: string, refresh = false): Promise<AzureComputeQuotasPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedAzureComputeQuotas.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const res = await callService<unknown>('listAzureComputeQuotas', { workspaceId, location: normalized });
			return (res.ok ? parseAzureComputeQuotasPayload(res.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('Could not query Azure Compute quotas.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				quotas: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsComputeQuotas(workspaceId: string, region: string, refresh = false): Promise<AwsComputeQuotasPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsComputeQuotas.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const res = await callService<unknown>('listAwsComputeQuotas', { workspaceId, region: normalized });
			return (res.ok ? parseAwsComputeQuotasPayload(res.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('Could not query AWS EC2 service quotas.'),
				region: normalized,
				refreshedAt: new Date().toISOString(),
				quotas: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpComputeQuotas(workspaceId: string, location: string, refresh = false): Promise<GcpComputeQuotasPayload> {
		const normalized = location.trim().toLowerCase();
		return cachedGcpComputeQuotas.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const res = await callService<unknown>('listGcpComputeQuotas', { workspaceId, location: normalized });
			return (res.ok ? parseGcpComputeQuotasPayload(res.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('Could not query GCP Compute quotas.'),
				location: normalized,
				refreshedAt: new Date().toISOString(),
				quotas: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAzureKeyVaults(workspaceId: string, refresh = false): Promise<AzureKeyVaultsPayload> {
		return cachedAzureKeyVaults.getOrLoad(workspaceId, refresh, async () => {
			const res = await callService<unknown>('listAzureKeyVaults', { workspaceId });
			return (res.ok ? parseAzureKeyVaultsPayload(res.value) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list Azure Key Vaults.'),
				items: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadAwsSecrets(workspaceId: string, region: string, refresh = false): Promise<AwsSecretsPayload> {
		const normalized = region.trim().toLowerCase();
		return cachedAwsSecrets.getOrLoad(`${workspaceId}|${normalized}`, refresh, async () => {
			const res = await callService<unknown>('listAwsSecrets', { workspaceId, region: normalized });
			return (res.ok ? parseAwsSecretsPayload(res.value, normalized) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list AWS Secrets Manager metadata for this region.'),
				region: normalized,
				items: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	async function loadGcpSecrets(workspaceId: string, refresh = false): Promise<GcpSecretsPayload> {
		return cachedGcpSecrets.getOrLoad(workspaceId, refresh, async () => {
			const res = await callService<unknown>('listGcpSecrets', { workspaceId });
			return (res.ok ? parseGcpSecretsPayload(res.value) : undefined) ?? {
				status: 'failed',
				detail: l10n.t('CloudForge could not list GCP Secret Manager metadata.'),
				items: [],
				truncated: false,
			};
		}, p => p.status === 'ok');
	}

	function clearLiveOfferingsCaches(provider?: CloudProvider): void {
		liveRegions.clear();
		resetCloudInventory(provider);
		if (!provider || provider === 'azure') {
			cachedAzureVmSizes.clear();
			cachedAzureAksVersions.clear();
			cachedAzureDiskSkus.clear();
			cachedAzureVmImages.clear();
			cachedAzurePostgresSkus.clear();
			cachedAzureStorageSkus.clear();
			cachedAzureResourceGroups.clear();
			cachedAzureExistingResources.clear();
			cachedAzureComputeQuotas.clear();
			cachedAzureKeyVaults.clear();
		}
		if (!provider || provider === 'aws') {
			cachedAwsInstanceTypes.clear();
			cachedAwsEksVersions.clear();
			cachedAwsRdsOfferings.clear();
			cachedAwsAvailabilityZones.clear();
			cachedAwsVpcs.clear();
			cachedAwsComputeQuotas.clear();
			cachedAwsSecrets.clear();
		}
		if (!provider || provider === 'google') {
			cachedGcpMachineTypes.clear();
			cachedGcpGkeVersions.clear();
			cachedGcpSqlTiers.clear();
			cachedGcpZones.clear();
			cachedGcpNetworks.clear();
			cachedGcpComputeQuotas.clear();
			cachedGcpSecrets.clear();
		}
		canvasRef.current?.invalidateOfferings(provider);
	}

	async function openGuardedCloudTerminal(selectedProvider?: CloudProvider, intent: CloudTerminalIntent = 'shell', overrideCommand?: string): Promise<void> {
		if (!workspace.isTrusted) {
			void window.showWarningMessage(l10n.t('Trust this workspace before opening a CloudForge Guarded Cloud Terminal.'));
			return;
		}
		if (!workspace.getConfiguration('cloudforge').get<boolean>('cloudTerminal.enabled', true)) {
			void window.showInformationMessage(l10n.t('CloudForge Guarded Cloud Terminals are disabled by setting cloudforge.cloudTerminal.enabled.'));
			return;
		}
		const workspaceId = provider.getGraph()?.workspaceId ?? projectControllerRef.current?.current?.workspaceId;
		if (!workspaceId) {
			void window.showInformationMessage(l10n.t('Open a CloudForge project first to launch a Guarded Cloud Terminal.'));
			return;
		}
		let targetProvider = selectedProvider;
		if (!targetProvider) {
			const picked = await window.showQuickPick(
				[
					{ label: 'Azure CLI (az)', description: 'Interactive az sign-in only · stored keys never exported', provider: 'azure' as CloudProvider },
					{ label: 'AWS CLI (aws)', description: 'Interactive aws/SSO sign-in only · stored keys never exported', provider: 'aws' as CloudProvider },
					{ label: 'Google Cloud CLI (gcloud)', description: 'Interactive gcloud sign-in only · stored keys never exported', provider: 'google' as CloudProvider },
				],
				{ placeHolder: intent === 'signIn' ? l10n.t('Choose a cloud CLI to sign in to') : l10n.t('Choose a cloud CLI for the Guarded Cloud Terminal') }
			);
			if (!picked) { return; }
			targetProvider = picked.provider;
		}
		const result = await callService<unknown>('prepareCloudTerminal', { workspaceId, provider: targetProvider, intent });
		if (!result.ok) {
			if (result.error.code === 'SCOPE_DENIED') {
				void window.showWarningMessage(l10n.t('CloudForge refused to launch a cloud CLI found inside the project folder.'));
			} else {
				void window.showErrorMessage(l10n.t('CloudForge could not prepare the Guarded Cloud Terminal ({0}).', result.error.code));
			}
			return;
		}
		const prep = parseCloudTerminalPrep(result.value);
		if (!prep) {
			void window.showErrorMessage(l10n.t('CloudForge received an invalid Guarded Cloud Terminal configuration.'));
			return;
		}
		if (prep.status === 'cliMissing') {
			void window.showWarningMessage(prep.detail ?? l10n.t('The cloud CLI was not found on this machine.'));
			return;
		}
		if (isProductionTerminalPrep(prep)) {
			const openProd = l10n.t('Open Production Terminal');
			const answer = await window.showWarningMessage(
				l10n.t('This project is linked to a Production cloud account ({0}). Open a Guarded Cloud Terminal?', prep.contextSummary),
				{ modal: true },
				openProd
			);
			if (answer !== openProd) {
				return;
			}
		}
		const cwd = workspace.workspaceFolders?.[0]?.uri;
		const targetName = cloudTerminalDisplayName(prep.provider);
		const existing = window.terminals.find(t => t.name === targetName);
		const terminal = existing ?? window.createTerminal({
			name: targetName,
			cwd,
			env: buildGuardedTerminalEnv(prep, process.env.PATH),
			message: buildGuardedTerminalBanner(prep),
		});
		terminal.show();
		if (intent === 'signIn') {
			const cmdToType = overrideCommand && /^[A-Za-z0-9_.\s-]{1,128}$/.test(overrideCommand) ? overrideCommand : prep.signInCommand;
			// Type without auto-executing when an explicit override command is passed so the user reviews first.
			terminal.sendText(cmdToType, !overrideCommand);
			const checkLabel = l10n.t('Check Sign-In & Refresh');
			void window.showInformationMessage(
				l10n.t('Complete sign-in in the Guarded Cloud Terminal, then check sign-in to refresh live cloud offerings.'),
				checkLabel
			).then(choice => {
				if (choice === checkLabel) {
					clearLiveOfferingsCaches(prep.provider);
					void commands.executeCommand('cloudforge.checkCloudSignIn', prep.provider);
				}
			});
		}
	}

	// Share only concurrent requests across open tabs. A connection change always
	// starts a new read, even if the provider and workspace identifiers are unchanged.
	const liveRegions = new Map<string, Promise<CanvasCloudRegionsPayload>>();
	function loadLiveRegions(workspaceId: string, provider: CloudProvider): Promise<CanvasCloudRegionsPayload> {
		const key = JSON.stringify([workspaceId, provider]);
		const pending = liveRegions.get(key);
		if (pending) { return pending; }
		const request = (async (): Promise<CanvasCloudRegionsPayload> => {
			const result = workspace.isTrusted ? await callService<unknown>('listLiveCloudRegions', { workspaceId, provider }) : undefined;
			const raw = result?.ok ? result.value : undefined;
			const live = parseLiveRegions(raw, provider);
			if (live) { return live; }
			const status = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
			const discovery = status === 'unlinked' || status === 'credentials' || status === 'signInRequired' || status === 'changed' || status === 'timedOut' ? status : 'failed';
			const offline = await loadCloudRegions(provider);
			return { provider, source: 'bundledPublicFallback', refreshedAt: '', stale: false, isFallback: true, regions: [], ...offline, discovery };
		})().finally(() => { if (liveRegions.get(key) === request) { liveRegions.delete(key); } });
		liveRegions.set(key, request);
		return request;
	}

	async function loadCloudRegions(provider: 'azure' | 'aws' | 'google'): Promise<CanvasCloudRegionsPayload | undefined> {
		const cached = cachedCloudRegions.get(provider);
		if (cached !== undefined) {
			return cached ?? undefined;
		}
		const result = await callService<unknown>('listCloudRegions', { provider });
		if (!result.ok) {
			return undefined;
		}
		const parsed = parseCloudRegionsPayload(result.value) ?? null;
		cachedCloudRegions.set(provider, parsed);
		return parsed ?? undefined;
	}

	async function inspectArchitectureDependencies(workspaceId: string, architectureId: string, sourceRevision: string) {
		const outcome = await inspectArchitectureDependenciesOutcome(workspaceId, architectureId, sourceRevision);
		return outcome.ok ? outcome.report : undefined;
	}

	async function inspectArchitectureDependenciesOutcome(workspaceId: string, architectureId: string, sourceRevision: string) {
		// The chosen engine decides which registry host unqualified sources (`hashicorp/azurerm`) resolve to.
		const engine = effectiveEngine(engineChoiceFor(architectureId));
		const result = await callService<unknown>('inspectDependencies', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
			...(engine ? { engine } : {}),
		});
		if (!result.ok) {
			return { ok: false as const, code: result.error.code };
		}
		const report = parseDependencyReport(result.value);
		return report ? { ok: true as const, report } : { ok: false as const, code: 'SERVICE_ERROR' };
	}

	async function readArchitectureModule(workspaceId: string, architectureId: string, sourceRevision: string, modulePath: readonly string[]) {
		const result = await callService<unknown>('readModule', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
			modulePath: [...modulePath],
		});
		if (!result.ok) {
			const msg = result.error.code === 'SCOPE_DENIED'
				? l10n.t('This module source escapes the granted workspace folder.')
				: result.error.code === 'STALE_SOURCE'
					? l10n.t(staleUserMessage(true))
					: result.error.code === 'WORKSPACE_UNAVAILABLE'
						? l10n.t('The child module folder is unavailable or contains no Terraform source.')
						: l10n.t('The requested module could not be inspected.');
			return { ok: false as const, message: msg, code: result.error.code };
		}
		const inspection = parseModuleInspection(result.value, currentArchitectureName);
		if (!inspection) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid module summary.') };
		}
		return { ok: true as const, inspection };
	}

	async function auditArchitectureExportReadiness(workspaceId: string, architectureId: string, sourceRevision: string) {
		const outcome = await auditArchitectureExportReadinessOutcome(workspaceId, architectureId, sourceRevision);
		return outcome.ok ? outcome.report : undefined;
	}

	async function auditArchitectureExportReadinessOutcome(workspaceId: string, architectureId: string, sourceRevision: string) {
		const result = await callService<unknown>('auditExportReadiness', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
		});
		if (!result.ok) {
			return { ok: false as const, code: result.error.code };
		}
		const report = parseExportAuditReport(result.value);
		return report ? { ok: true as const, report } : { ok: false as const, code: 'SERVICE_ERROR' };
	}

	async function diffArchitectureCatalogueSnapshots(
		fromKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string },
		toKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string },
		workspaceId: string,
		architectureId: string,
		sourceRevision: string
	) {
		const result = await callService<unknown>('diffCatalogueSnapshots', {
			fromKey,
			toKey,
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
		});
		if (!result.ok) {
			const message = result.error.code === 'STALE_SOURCE'
				? l10n.t(staleUserMessage(true))
				: l10n.t('Could not diff the selected provider schema snapshots.');
			return { ok: false as const, message, code: result.error.code };
		}
		const report = parseSchemaDiffReport(result.value);
		if (!report) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid schema diff.') };
		}
		return { ok: true as const, report };
	}

	let detectedEngineLabel: string | undefined;
	let detectedEngineVersions = new Map<EngineName, string | undefined>();
	async function detectLocalEngines() {
		const result = await callService<unknown>('detectEngines', {});
		if (!result.ok) {
			return [];
		}
		const engines = parseDetectedEngines(result.value);
		detectedEngineVersions = new Map(engines.filter(item => item.status === 'available').map(item => [item.engine, item.version]));
		const available = engines.find(item => item.status === 'available');
		if (available) {
			detectedEngineLabel = `${available.engine === 'openTofu' ? 'OpenTofu' : 'Terraform'}${available.version ? ` ${available.version}` : ''}`;
		}
		return engines;
	}

	/** The engine picked for an architecture (Studio Deploy tab, Deployment Center, Command Palette). */
	function engineChoiceFor(architectureId: string | undefined): EngineChoice {
		return architectureId ? parseEngineChoice(context.workspaceState.get(engineChoiceKey(architectureId))) : 'auto';
	}

	/** Engine label for the Deployment Center: the fixed choice, or the first installed engine on Auto. */
	function engineLabelFor(architectureId: string | undefined): string | undefined {
		const choice = engineChoiceFor(architectureId);
		if (choice === 'auto') {
			return detectedEngineLabel;
		}
		const version = detectedEngineVersions.get(choice);
		return `${engineName(choice)}${version ? ` ${version}` : detectedEngineVersions.size ? ' (not installed)' : ''}`;
	}

	let onEngineChoiceChangedHook: ((architectureId: string, choice: EngineChoice) => void) | undefined;
	async function setEngineChoice(architectureId: string, choice: EngineChoice): Promise<void> {
		await context.workspaceState.update(engineChoiceKey(architectureId), choice === 'auto' ? undefined : choice);
		onEngineChoiceChangedHook?.(architectureId, choice);
	}

	async function pickEngineChoice(architectureId: string, architectureName: string): Promise<EngineChoice | undefined> {
		if (!detectedEngineVersions.size) {
			await detectLocalEngines();
		}
		const current = engineChoiceFor(architectureId);
		const installed = [...detectedEngineVersions.keys()];
		const items = ENGINE_CHOICES.map(choice => ({
			label: choice === 'auto' ? l10n.t('Auto') : engineName(choice),
			description: choice === 'auto'
				? l10n.t('From the lock file, OpenTofu by default')
				: detectedEngineVersions.has(choice) ? detectedEngineVersions.get(choice) ?? l10n.t('installed') : l10n.t('not installed'),
			detail: engineChoiceProblem(choice, installed),
			choice,
			picked: choice === current,
		}));
		const picked = await window.showQuickPick(items, {
			title: l10n.t('Engine for {0}', architectureName),
			placeHolder: l10n.t('Which CLI plans and deploys this architecture? Switching may need Init Providers for the new engine.'),
		});
		if (!picked) {
			return undefined;
		}
		await setEngineChoice(architectureId, picked.choice);
		return picked.choice;
	}

	async function runArchitectureEngineValidate(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform'
	) {
		engine = effectiveEngine(engineChoiceFor(architectureId), engine);
		// A canvas opened before the service reconnected holds old ids: recover them the way saves do.
		const { result } = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('runEngineValidate', {
			...target,
			expectedSourceRevision: sourceRevision,
			...(engine ? { engine } : {}),
		}));
		if (!result.ok) {
			const message = result.error.code === 'STALE_SOURCE'
				? l10n.t(staleUserMessage(true))
				: result.error.code === 'SCOPE_DENIED'
					? lostProjectLinkMessage()
					: result.error.code === 'WORKSPACE_UNAVAILABLE'
					? l10n.t('No compatible local OpenTofu or Terraform CLI engine was found or validation returned unusable output.')
					: result.error.code === 'LIMIT_EXCEEDED'
						? l10n.t('CLI validation exceeded its time or output limit.')
						: l10n.t('Local CLI validation could not complete.');
			return { ok: false as const, message, code: result.error.code };
		}
		const report = parseEngineValidateReport(result.value);
		if (!report) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid CLI validation report.') };
		}
		syncProblems(provider.getGraph(), report);
		return { ok: true as const, report };
	}

	/** The input, target and state review of one architecture with one environment. */
	async function readDeployInventory(scope: { readonly workspaceId: string; readonly architectureId: string; readonly sourceRevision: string }, varFile: string | undefined): Promise<StudioInputInventory | undefined> {
		const reply = await callService<unknown>('studioInput', {
			workspaceId: scope.workspaceId, architectureId: scope.architectureId, expectedSourceRevision: scope.sourceRevision, action: 'inventory', name: 'inputs',
			...(varFile ? { file: varFile } : {}),
		});
		return reply.ok ? parseStudioInputInventory(reply.value) : undefined;
	}

	/**
	 * An architecture deployed before each environment had its own state has one state, and only the
	 * person knows whose resources it holds. Asks once and stores the answer beside the Terraform
	 * files; no state is moved. `clear` means there was nothing to ask.
	 */
	async function decideEnvironment(
		scope: { readonly workspaceId: string; readonly architectureId: string; readonly sourceRevision: string },
		varFile: string,
		known?: StudioInputInventory,
	): Promise<'decided' | 'dismissed' | 'clear' | 'failed'> {
		const inventory = known ?? await readDeployInventory(scope, varFile);
		if (!isEnvironmentUndecided(inventory?.stateSummary)) {
			return 'clear';
		}
		const name = environmentOfVarFile(varFile) ?? varFile;
		const count = inventory?.environments?.shared.resources ?? 0;
		const same = l10n.t('Yes, they are {0}', name);
		const separate = l10n.t('No, start {0} separately', name);
		const picked = await window.showWarningMessage(
			count === 1 ? l10n.t('Is the deployed resource {0}?', name) : l10n.t('Are the {0} deployed resources {1}?', count, name),
			{
				modal: true,
				detail: l10n.t('This architecture was deployed before each environment had its own state. If they are {0}, plans of {0} change those resources. If not, {0} gets a new, empty state and the deployed resources stay as they are. CloudForge asks this once and keeps the answer in cloudforge.environments.json.', name),
			},
			same, separate,
		);
		if (picked !== same && picked !== separate) {
			return 'dismissed';
		}
		const stored = await callService<unknown>('studioInput', {
			workspaceId: scope.workspaceId, architectureId: scope.architectureId, expectedSourceRevision: scope.sourceRevision, action: 'claimState', name: 'inputs', file: varFile, value: picked === same,
		});
		if (!stored.ok) {
			void window.showErrorMessage(l10n.t('The answer for {0} could not be saved ({1}). Refresh the architecture and try again.', name, stored.error.code));
			return 'failed';
		}
		void loadDeployAccounts();
		return 'decided';
	}

	/** Reads the review for a shared run, asking first whose resources are deployed when that is still open. */
	async function readDecidedInventory(scope: { readonly workspaceId: string; readonly architectureId: string; readonly sourceRevision: string }, varFile: string | undefined): Promise<StudioInputInventory | 'stopped' | undefined> {
		const inventory = await readDeployInventory(scope, varFile);
		if (!varFile || !isEnvironmentUndecided(inventory?.stateSummary)) {
			return inventory;
		}
		return await decideEnvironment(scope, varFile, inventory) === 'decided' ? readDeployInventory(scope, varFile) : 'stopped';
	}

	async function runArchitectureEnginePlan(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform',
		varFile?: string,
		cloud: 'linked' | 'off' = 'linked',
		retryInit = true
	): Promise<{ ok: true; report: CanvasEnginePlanReport } | { ok: false; message: string; code?: string; cloudProviders?: CloudProvider[] }> {
		engine = effectiveEngine(engineChoiceFor(architectureId), engine);
		const cloudProviders = cloud === 'linked' ? await linkedPlanProviders(workspaceId) : [];
		// A canvas opened before the service reconnected holds old ids: recover them the way saves do.
		const { result, target } = await callWritable({ workspaceId, architectureId }, scope => callService<unknown>('runEnginePlan', {
			...scope,
			expectedSourceRevision: sourceRevision,
			...(engine ? { engine } : {}),
			...(cloudProviders.length ? { cloudProviders } : {}),
			...(varFile ? { varFile } : {}),
		}));
		workspaceId = target.workspaceId;
		architectureId = target.architectureId;
		if (!result.ok) {
			if (result.error.code === 'DEPLOYMENT_UNSAFE' && varFile) {
				const decision = await decideEnvironment({ workspaceId, architectureId, sourceRevision }, varFile);
				if (decision === 'decided') {
					return runArchitectureEnginePlan(workspaceId, architectureId, sourceRevision, engine, varFile, cloud, retryInit);
				}
				if (decision === 'dismissed') {
					return { ok: false as const, message: l10n.t('No plan was made. First say whether the deployed resources are {0}.', environmentOfVarFile(varFile) ?? varFile) };
				}
			}
			if (result.error.code === 'INVALID_STATE' && cloudProviders.length) {
				return {
					ok: false as const,
					cloudProviders,
					message: l10n.t('A linked cloud account is not signed in as its link expects, so the plan did not run. Check the sign-in, or plan without cloud access.'),
				};
			}
			const message = result.error.code === 'STALE_SOURCE'
				? l10n.t(staleUserMessage(true))
				: result.error.code === 'SCOPE_DENIED'
					? lostProjectLinkMessage()
					: result.error.code === 'WORKSPACE_UNAVAILABLE'
					? l10n.t('No compatible local OpenTofu or Terraform CLI engine was found or plan capture returned unusable output.')
					: result.error.code === 'LIMIT_EXCEEDED'
						? l10n.t('Local plan capture exceeded its time or output limit.')
						: l10n.t('Local CLI plan capture could not complete.');
			return { ok: false as const, message, code: result.error.code };
		}
		const report = parseEnginePlanReport(result.value);
		if (!report) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid local plan report.') };
		}
		// The engine told the user to run init because a required provider has no selected version.
		// Do that once from the local mirror, then plan again. A second failure is shown as-is.
		if (retryInit && report.status === 'failed' && planNeedsInit(report.diagnostics)) {
			const init = await runArchitectureEngineInitOffline(workspaceId, architectureId, sourceRevision, engine, true);
			if (init.ok && init.report.status === 'initialized') {
				const refreshed = await showGraph(provider, treeView, workspaceId, architectureId);
				if (refreshed) {
					updateStatusBar(refreshed);
					syncProblems(refreshed);
					canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
					void providersView.refresh();
					return runArchitectureEnginePlan(refreshed.workspaceId, refreshed.architectureId, refreshed.sourceRevision, engine, varFile, cloud, false);
				}
			}
		}
		syncProblems(provider.getGraph(), report);
		return { ok: true as const, report };
	}

	/**
	 * Cloud providers to plan with: those the open graph uses that are linked to this project,
	 * unless the user turned linked accounts off for plans. The service checks each sign-in
	 * against its link before any CLI sees credentials.
	 */
	async function linkedPlanProviders(workspaceId: string, targetSummary?: TargetVerification): Promise<CloudProvider[]> {
		if (!workspace.getConfiguration('cloudforge').get<boolean>('plan.useLinkedCloudAccounts', true)) {
			return [];
		}
		const resourceTypes = provider.getGraph()?.nodes.map(node => node.resourceType) ?? [];
		const hasCloudTarget = targetSummary?.destinations.some(dest => dest.provider === 'azure' || dest.provider === 'aws' || dest.provider === 'google') ?? false;
		if (!resourceTypes.some(type => type) && !hasCloudTarget) {
			return [];
		}
		const listed = await callService<unknown>('listCloudConnections', { workspaceId });
		const connections = listed.ok ? parseCloudConnections(listed.value) : undefined;
		return connections ? planCloudProviders(resourceTypes, connections, targetSummary?.destinations) : [];
	}

	async function checkArchitectureOfflineMirrorReadiness(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string
	) {
		const engine = effectiveEngine(engineChoiceFor(architectureId));
		const result = await callService<unknown>('checkOfflineMirrorReadiness', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
			...(engine ? { engine } : {}),
		});
		if (!result.ok) {
			return undefined;
		}
		return parseOfflineMirrorReadiness(result.value);
	}

	async function runArchitectureEngineInit(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform'
	) {
		engine = effectiveEngine(engineChoiceFor(architectureId), engine);
		const proceed = l10n.t('Initialize & Download Providers');
		const choice = await window.showWarningMessage(
			l10n.t('Initialize providers for {0}?', currentArchitectureName),
			{
				modal: true,
				detail: l10n.t('This runs Terraform/OpenTofu init and downloads required provider plugins from the public registry over the network into this architecture\'s working directory. No cloud resources are created or changed.')
			},
			proceed
		);
		if (choice !== proceed) {
			return { ok: false as const, message: l10n.t('Provider initialization cancelled.'), code: 'CANCELLED' };
		}
		const result = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: l10n.t('CloudForge: Initializing providers for {0}…', currentArchitectureName),
				cancellable: false,
			},
			() => callService<unknown>('runEngineInit', {
				workspaceId,
				architectureId,
				expectedSourceRevision: sourceRevision,
				...(engine ? { engine } : {}),
			})
		);
		if (!result.ok) {
			const message = result.error.code === 'STALE_SOURCE'
				? l10n.t(staleUserMessage(true))
				: result.error.code === 'SCOPE_DENIED'
					? l10n.t('Provider initialization runs only on project architectures, not on linked repositories. Copy this architecture into your project first.')
					: result.error.code === 'WORKSPACE_UNAVAILABLE'
						? l10n.t('No compatible local OpenTofu or Terraform CLI engine was found.')
						: result.error.code === 'LIMIT_EXCEEDED'
							? l10n.t('Provider initialization exceeded its time or output limit.')
							: l10n.t('Provider initialization could not complete.');
			return { ok: false as const, message, code: result.error.code };
		}
		const report = parseEngineInitOfflineReport(result.value);
		if (!report) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid init report.') };
		}
		if (report.status === 'initialized') {
			const refreshed = await showGraph(provider, treeView, workspaceId, architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
			}
			void providersView.refresh();
		}
		return { ok: true as const, report };
	}

	/** Unified per-architecture `-var-file` selection shared across Studio, Deployment Center, Deployment Studio and Command Palette. */
	const selectedVarFileByArch = new Map<string, string | undefined>();
	/** Set once the project controller is ready: pasted Terraform joins the files the way a template does. */
	let addPastedTerraform: ((graph: CanvasGraphSnapshot, text: string) => Promise<{ ok: boolean; message: string; addresses?: readonly string[] }>) | undefined;
	let deployTargetGeneration = 0;
	let deployTargetInventory: StudioInputInventory | undefined;
	let deployFocusRowId: string | undefined;
	let lastProjectWorkspaceId: string | undefined;
	let onVarFileSelectedHook: ((architectureId: string, varFile: string | undefined) => void) | undefined;

	function normalizeVarFileName(value: unknown): string | undefined {
		return typeof value === 'string' && value.length > 0 && value.length <= 255
			&& !value.startsWith('.') && !/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value)
			&& /\.tfvars(\.json)?$/i.test(value)
			? value
			: undefined;
	}

	function isAutoVarFile(file: string): boolean {
		const lower = file.toLowerCase();
		return lower === 'terraform.tfvars' || lower === 'terraform.tfvars.json'
			|| lower.endsWith('.auto.tfvars') || lower.endsWith('.auto.tfvars.json');
	}

	function buildCanvasDeployContext(
		workspaceId: string,
		architectureId: string,
		inventory: StudioInputInventory | undefined,
		fallbackVarFiles: readonly string[] = [],
	): CanvasDeployContext {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const arch = project && project.workspaceId === workspaceId
			? project.architectures.find(item => item.architectureId === architectureId)
			: undefined;
		const isLinkedRepository = arch?.source === 'repository';
		const allFiles = inventory
			? inventory.files.map(f => ({ file: f.file, autoLoaded: f.autoLoaded }))
			: fallbackVarFiles.map(file => ({ file, autoLoaded: isAutoVarFile(file) }));
		const autoVarFiles = allFiles.filter(f => f.autoLoaded).map(f => f.file);
		const selectable = allFiles.filter(f => !f.autoLoaded).map(f => f.file);
		const storedSelection = selectedVarFileByArch.get(architectureId);
		const selectedVarFile = storedSelection && selectable.includes(storedSelection) ? storedSelection : undefined;
		const safeSummary = stripSignedInFromVerification(inventory?.targetSummary);
		const safeState = inventory?.stateSummary;
		const workspaceName = (safeState?.workspace && safeState.workspace !== 'unresolved' ? safeState.workspace : undefined) ?? inventory?.environment;
		return {
			varFiles: selectable,
			autoVarFiles,
			selectedVarFile,
			isLinkedRepository,
			...(workspaceName ? { environment: workspaceName } : {}),
			...(safeSummary ? { targetSummary: safeSummary } : {}),
			...(safeState ? { stateSummary: safeState } : {}),
			engineChoice: engineChoiceFor(architectureId),
		};
	}

	async function loadArchitectureDeployContext(workspaceId: string, architectureId: string): Promise<CanvasDeployContext> {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const arch = project && project.workspaceId === workspaceId
			? project.architectures.find(item => item.architectureId === architectureId)
			: undefined;
		const isLinkedRepository = arch?.source === 'repository';
		const graph = provider.getGraph();
		if (!isLinkedRepository && graph && graph.workspaceId === workspaceId && graph.architectureId === architectureId) {
			const selected = selectedVarFileByArch.get(architectureId);
			const res = await callService<unknown>('studioInput', {
				workspaceId, architectureId, expectedSourceRevision: graph.sourceRevision, action: 'inventory', name: 'inputs',
				...(selected ? { file: selected } : {}),
			});
			const parsed = res.ok ? parseStudioInputInventory(res.value) : undefined;
			if (parsed) {
				return buildCanvasDeployContext(workspaceId, architectureId, parsed);
			}
		}
		const varFiles: string[] = [];
		const folder = controller?.projectFolder();
		if (folder && arch && arch.source === 'local') {
			try {
				const entries = await workspace.fs.readDirectory(Uri.joinPath(folder, 'architectures', arch.displayName));
				for (const [name, type] of entries) {
					if (type === FileType.File && !name.startsWith('.') && /\.tfvars(\.json)?$/i.test(name)) {
						varFiles.push(name);
					}
				}
				varFiles.sort((a, b) => a.localeCompare(b));
			} catch {
				// Ignore unreadable architecture folders; varFiles stays empty.
			}
		}
		return buildCanvasDeployContext(workspaceId, architectureId, undefined, varFiles);
	}

	async function runArchitectureEngineInitOffline(
		workspaceId: string,
		architectureId: string,
		sourceRevision: string,
		engine?: 'openTofu' | 'terraform',
		createLockFile?: boolean
	) {
		engine = effectiveEngine(engineChoiceFor(architectureId), engine);
		const result = await callService<unknown>('runEngineInitOffline', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
			...(engine ? { engine } : {}),
			...(createLockFile ? { createLockFile: true } : {}),
		});
		if (!result.ok) {
			const message = result.error.code === 'STALE_SOURCE'
				? l10n.t(staleUserMessage(true))
				: result.error.code === 'SCOPE_DENIED'
					? l10n.t('Offline init runs only on project architectures, not on linked repositories, so it never changes a repository\'s lock file or provider cache.')
					: result.error.code === 'SCHEMA_UNAVAILABLE'
						? l10n.t('One or more locked providers are missing or unverified in the local offline mirror.')
						: result.error.code === 'WORKSPACE_UNAVAILABLE'
							? l10n.t('No compatible local OpenTofu or Terraform CLI engine was found.')
							: result.error.code === 'LIMIT_EXCEEDED'
								? l10n.t('Offline init exceeded its time or output limit.')
								: l10n.t('Offline mirror initialization could not complete.');
			return { ok: false as const, message, code: result.error.code };
		}
		const report = parseEngineInitOfflineReport(result.value);
		if (!report) {
			return { ok: false as const, message: l10n.t('The CloudForge service returned an invalid offline init report.') };
		}
		return { ok: true as const, report };
	}

	function planActionIcon(kind: CanvasEnginePlanActionKind): string {
		switch (kind) {
			case 'create': return '$(diff-added)';
			case 'update': return '$(diff-modified)';
			case 'replace': return '$(diff-renamed)';
			case 'delete': return '$(diff-removed)';
			case 'read': return '$(eye)';
			case 'no-op': return '$(dash)';
		}
	}

	async function runAndPresentLocalPlan(graph: ArchitectureGraph, cloud: 'linked' | 'off' = 'linked'): Promise<void> {
		const outcome = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: cloud === 'linked'
					? l10n.t('CloudForge: Running local plan for {0}…', currentArchitectureName)
					: l10n.t('CloudForge: Running credential-free local plan for {0}…', currentArchitectureName),
				cancellable: false,
			},
			() => runArchitectureEnginePlan(graph.workspaceId, graph.architectureId, graph.sourceRevision, undefined, selectedVarFileByArch.get(graph.architectureId), cloud)
		);
		if (!outcome.ok) {
			if (outcome.code === 'STALE_SOURCE') {
				await warnAfterStaleReload(graph);
				return;
			}
			if ('cloudProviders' in outcome && outcome.cloudProviders?.length) {
				const check = l10n.t('Check Sign-In');
				const withoutCloud = l10n.t('Plan Without Cloud');
				const picked = await window.showErrorMessage(outcome.message, check, withoutCloud);
				if (picked === check) {
					await commands.executeCommand('cloudforge.checkCloudSignIn', outcome.cloudProviders[0]);
				} else if (picked === withoutCloud) {
					await runAndPresentLocalPlan(graph, 'off');
				}
				return;
			}
			void window.showErrorMessage(outcome.message);
			return;
		}
		const report: CanvasEnginePlanReport = outcome.report;
		planOutput.clear();
		planOutput.append(formatEnginePlanReportText(report, currentArchitectureName));

		const engineLabel = report.engine === 'openTofu' ? 'OpenTofu' : 'Terraform';
		if (report.status === 'failed') {
			const openOutput = l10n.t('Open Plan Output');
			const showProblems = l10n.t('Show Problems');
			const firstDiag = report.diagnostics[0]?.summary;
			const msg = firstDiag
				? l10n.t('{0} {1} plan failed: {2}', engineLabel, report.engineVersion, firstDiag)
				: l10n.t('{0} {1} plan failed. Ensure providers are initialized locally and check Problems.', engineLabel, report.engineVersion);
			const choice = await window.showWarningMessage(msg, openOutput, showProblems);
			if (choice === openOutput) {
				planOutput.show(true);
			} else if (choice === showProblems) {
				await commands.executeCommand('workbench.actions.view.problems');
			}
			return;
		}

		type PlanPick =
			| { readonly label: string; readonly description?: string; readonly detail?: string; readonly pickKind: 'resource'; readonly address: string; readonly typeName: string; readonly name: string }
			| { readonly label: string; readonly description?: string; readonly pickKind: 'output' }
			| { readonly label: string; readonly description?: string; readonly pickKind: 'openOutput' };
		const picks: PlanPick[] = [];
		for (const rc of report.resourceChanges) {
			const attrs = rc.changedAttributePaths.length > 0 ? rc.changedAttributePaths.join(', ') : undefined;
			const sens = rc.hasSensitiveAttributes ? l10n.t('sensitive values redacted') : undefined;
			picks.push({
				label: `${planActionIcon(rc.actionKind)} ${rc.address}`,
				description: `${rc.actionKind}${sens ? ` · $(lock) ${sens}` : ''}`,
				detail: attrs ? l10n.t('Changed attributes: {0}', attrs) : undefined,
				pickKind: 'resource',
				address: rc.address,
				typeName: rc.typeName,
				name: rc.name,
			});
		}
		for (const out of report.outputChanges) {
			picks.push({
				label: `$(symbol-variable) output.${out.name}`,
				description: `${out.actions.join('/')}${out.sensitive ? ` · $(lock) ${l10n.t('sensitive')}` : ''}`,
				pickKind: 'output',
			});
		}
		picks.push({
			label: `$(output) ${l10n.t('Open Full Plan Output ({0} {1})', engineLabel, report.engineVersion)}`,
			description: l10n.t('{0} ms · rev {1}', report.durationMs, report.sourceRevision.slice(0, 8)),
			pickKind: 'openOutput',
		});

		const s = report.summary;
		const summaryTitle = l10n.t(
			'Local Plan: +{0} create · ~{1} update · +/-{2} replace · -{3} delete ({4} {5})',
			s.create,
			s.update,
			s.replace,
			s.delete,
			engineLabel,
			report.engineVersion
		);
		const picked = await window.showQuickPick(picks, {
			title: summaryTitle,
			placeHolder: report.truncated
				? l10n.t('Select a resource change to reveal it in Canvas & source (plan truncated at service bounds)')
				: l10n.t('Select a resource change to reveal it in Canvas & source'),
			matchOnDescription: true,
			matchOnDetail: true,
		});
		if (!picked) {
			return;
		}
		if (picked.pickKind === 'openOutput' || picked.pickKind === 'output') {
			planOutput.show(true);
			return;
		}
		const currentGraph = provider.getGraph();
		const targetNode = currentGraph?.nodes.find(node =>
			node.name === picked.address ||
			(node.resourceType === picked.typeName && (node.label === picked.name || node.name.endsWith(`.${picked.name}`)))
		);
		if (currentGraph && targetNode) {
			canvas.selectNode(targetNode.id);
			if (targetNode.hasSource) {
				await openNodeSource(currentGraph.workspaceId, currentGraph.architectureId, currentGraph.sourceRevision, targetNode.id);
			}
		} else {
			planOutput.show(true);
		}
	}

	async function cancelServiceValidation(): Promise<void> {
		const active = activeValidation;
		if (!active) {
			return;
		}
		active.cancelled = true;
		activeValidation = undefined;
		await callService<unknown>('cancelValidationRun', {
			workspaceId: active.workspaceId,
			runId: active.runId,
		});
	}

	// The webview and startup warm-up often arrive together. Share the in-flight
	// reads as well as their results. An invalidated request cannot refill the cache.
	function invalidateCatalogue(): void {
		cachedCatalogueSnapshots = undefined;
		cachedCatalogueTypes = undefined;
	}

	function loadCatalogueSnapshots(): Promise<readonly CanvasCatalogueSnapshot[]> {
		if (cachedCatalogueSnapshots) { return cachedCatalogueSnapshots; }
		const request = callService<unknown>('listCatalogueSnapshots', {}).then(result => {
			if (result.ok) { return parseCatalogueSnapshots(result.value); }
			if (cachedCatalogueSnapshots === request) { invalidateCatalogue(); }
			return [];
		});
		cachedCatalogueSnapshots = request;
		return request;
	}

	function loadCatalogueTypes(): Promise<readonly CanvasCatalogueTypes[]> {
		const graph = provider.getGraph();
		const preferred = context.workspaceState.get<Record<string, string>>(PALETTE_VERSIONS_KEY) ?? {};
		const schemaKeyText = schemaContext();
		if (cachedCatalogueTypes && catalogueContext === schemaKeyText) { return cachedCatalogueTypes; }
		catalogueContext = schemaKeyText;
		const request = loadCatalogueSnapshots().then(async snapshots => {
			const palette: { provider: CanvasCatalogueTypes['provider']; snapshot?: CanvasCatalogueSnapshot; versions: readonly string[] }[] = paletteSnapshots(snapshots, preferred).filter(item => item.provider !== 'azuread');
			if (identityLibraryOpened && graph && snapshots.some(s => s.address.endsWith('/hashicorp/azuread'))) {
				const report = await inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision);
				const directory = selectDirectorySnapshot(snapshots, report, graph.sourceRevision);
				if (directory) { palette.push({ provider: 'azuread', snapshot: directory, versions: [directory.version] }); }
			}
			const types = await Promise.all(palette.map(async ({ provider, snapshot, versions }): Promise<CanvasCatalogueTypes | undefined> => {
				if (!snapshot) { return { provider, version: '', resources: [], versions, bundled: true }; }
				const result = await callService<unknown>('listCatalogueTypes', {
					key: { address: snapshot.address, version: snapshot.version, formatVersion: snapshot.formatVersion, sha256: snapshot.sha256 },
				});
				const parsed = result.ok ? parseCatalogueTypes(result.value, provider, snapshot.version) : undefined;
				return parsed ? { ...parsed, versions } : undefined;
			}));
			if (types.includes(undefined) && cachedCatalogueTypes === request) { cachedCatalogueTypes = undefined; }
			return types.filter((entry): entry is CanvasCatalogueTypes => !!entry);
		});
		cachedCatalogueTypes = request;
		return request;
	}

	async function loadResourceSchema(kind: 'resource' | 'dataSource', typeName: string): Promise<FormSchema | null> {
		const graph = provider.getGraph();
		if (!graph) { return null; }
		const context = schemaContext();
		// The guarded service supplies both requirement addresses and exact lock entries.
		// Re-read for each selection: the graph's source hash need not include the lock file.
		const report = await inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision);
		const snapshots = await loadCatalogueSnapshots();
		const locked = selectLockedSnapshot(snapshots, typeName, report, graph.sourceRevision);
		const snap = typeName.startsWith('azuread_') ? selectDirectorySnapshot(snapshots, report, graph.sourceRevision) : locked;
		const selectionKey = `${context}:${kind}:${typeName}`;
		if (schemaContext() !== context) { return null; }
		if (!snap) { selectedSchemaKeys.delete(selectionKey); return null; }
		const cacheKey = `${selectionKey}:${snap.address}:${snap.version}:${snap.sha256}:${!!locked}`;
		if (locked) { selectedSchemaKeys.set(selectionKey, cacheKey); } else { selectedSchemaKeys.delete(selectionKey); }
		selectedSchemaSnapshots.set(cacheKey, snap);
		const cached = cachedLiveSchemas.get(cacheKey);
		if (cached !== undefined) {
			return cached;
		}
		const result = await callService<unknown>('getResourceFormSchema', {
			key: {
				address: snap.address,
				version: snap.version,
				formatVersion: snap.formatVersion,
				sha256: snap.sha256,
			},
			kind,
			typeName,
		});
		if (!result.ok) {
			cachedLiveSchemas.set(cacheKey, null);
			return null;
		}
		const bundled = lookupBundledSchema({ kind: kind === 'dataSource' ? 'data' : 'resource', resourceType: typeName });
		let adapted = mapRustFormSchemaToCanvasFormSchema(result.value, bundled) ?? null;
		if (adapted && (adapted.kind !== kind || adapted.typeName !== typeName || adapted.providerVersion !== snap.version)) { return null; }
		if (adapted && locked) {
			adapted = { ...adapted, selection: { sourceRevision: graph.sourceRevision, address: snap.address, snapshotSha256: snap.sha256, lockedVersionVerified: true } };
			const coverage = await callService<unknown>('getCatalogueCoverage', {
				key: { address: snap.address, version: snap.version, formatVersion: snap.formatVersion, sha256: snap.sha256 },
				kind,
				typeName,
			});
			const parsed = coverage.ok ? parseFormCoverage(coverage.value) : undefined;
			if (parsed) {
				adapted = { ...adapted, coverage: parsed };
			}
		}
		cachedLiveSchemas.set(cacheKey, adapted);
		return adapted;
	}

	let focusModeActive = false;
	let savedZenCenterLayout: { readonly hadWorkspace: boolean; readonly value: unknown } | undefined;
	let savedZenShowTabs: { readonly hadWorkspace: boolean; readonly value: unknown } | undefined;

	async function setCanvasFocusMode(desired?: boolean): Promise<boolean> {
		const next = desired === undefined ? !focusModeActive : desired;
		if (next === focusModeActive) {
			return focusModeActive;
		}
		const zenConfig = workspace.getConfiguration('zenMode');
		const hasWorkspace = (workspace.workspaceFolders?.length ?? 0) > 0;
		const target = hasWorkspace ? ConfigurationTarget.Workspace : ConfigurationTarget.Global;
		if (next) {
			const centerInspect = zenConfig.inspect<boolean>('centerLayout');
			const tabsInspect = zenConfig.inspect<string>('showTabs');
			savedZenCenterLayout = { hadWorkspace: hasWorkspace, value: hasWorkspace ? centerInspect?.workspaceValue : centerInspect?.globalValue };
			savedZenShowTabs = { hadWorkspace: hasWorkspace, value: hasWorkspace ? tabsInspect?.workspaceValue : tabsInspect?.globalValue };
			try {
				// Fire-and-forget: don't block the (slow) Zen transition on settings-file writes.
				void zenConfig.update('centerLayout', false, target).then(undefined, () => undefined);
				void zenConfig.update('showTabs', 'none', target).then(undefined, () => undefined);
			} catch {
				// Proceed with Zen Mode even if settings are read-only.
			}
			const graph = provider.getGraph();
			canvas.show(graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined, false);
			await commands.executeCommand('workbench.action.toggleZenMode');
			focusModeActive = true;
			canvas.setFocusMode(true);
		} else {
			focusModeActive = false;
			try {
				await commands.executeCommand('workbench.action.toggleZenMode');
			} finally {
				const restoreTarget = savedZenCenterLayout?.hadWorkspace ? ConfigurationTarget.Workspace : ConfigurationTarget.Global;
				// Fire-and-forget the restore so exiting focus mode isn't blocked on settings writes.
				if (savedZenCenterLayout !== undefined) {
					void zenConfig.update('centerLayout', savedZenCenterLayout.value, restoreTarget).then(undefined, () => undefined);
					savedZenCenterLayout = undefined;
				}
				if (savedZenShowTabs !== undefined) {
					void zenConfig.update('showTabs', savedZenShowTabs.value, restoreTarget).then(undefined, () => undefined);
					savedZenShowTabs = undefined;
				}
			}
			canvas.setFocusMode(false);
		}
		return focusModeActive;
	}

	/** Reloads the open architecture and rebases the canvas. A history restore does not use this. */
	async function reloadOpenArchitecture(workspaceId: string, architectureId: string): Promise<ArchitectureGraph | undefined> {
		await cancelServiceValidation();
		const refreshed = await showGraph(provider, treeView, workspaceId, architectureId);
		if (refreshed) {
			updateStatusBar(refreshed);
			syncProblems(refreshed);
			canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
		}
		return refreshed;
	}

	/** A command hit a stale revision. Reload, then say whether the canvas caught up. */
	async function warnAfterStaleReload(before: { readonly workspaceId: string; readonly architectureId: string; readonly sourceRevision: string }): Promise<void> {
		const refreshed = await reloadOpenArchitecture(before.workspaceId, before.architectureId);
		const landed = !!refreshed && refreshed.workspaceId === before.workspaceId && refreshed.sourceRevision !== before.sourceRevision;
		void window.showWarningMessage(l10n.t(staleUserMessage(landed)));
	}

	let revealHistoryFile = async (_architectureId: string, _fileName: string, _stepId?: string): Promise<void> => undefined;
	// Unsaved canvas edits survive a crash or a closed tab, like VS Code's backups of unsaved editors.
	const canvasBackups = new CanvasBackupStore(context.globalStorageUri);
	const canvasPictures = new CanvasPictures(context.storageUri && Uri.joinPath(context.storageUri, 'canvas-pictures'));
	context.subscriptions.push(canvasPictures);
	const heldBackups = new Set<string>();
	const sessionTimelineRef: { refresh?: () => void } = {};
	const canvasReadyForBadges: { current?: () => void } = {};
	// Quick sketches live in global storage, one file each. None reopens on its own: the start
	// canvas always begins empty, and a sketch closed without saving goes to Deleted.
	const sketchStore = new SketchStore(context.globalStorageUri.fsPath);
	const openSketch = new OpenSketch(sketchStore);
	// Reusable components belong to the open project and are kept in its folder, a named canvas part per file.
	const componentShelf = new ComponentShelf(context.globalStorageUri.fsPath, () => {
		const controller = projectControllerRef.current;
		const folder = controller?.projectFolder();
		return controller?.current && folder ? { folder: folder.fsPath, name: controller.current.displayName } : undefined;
	});
	void componentShelf.purgeDeleted().catch(() => undefined);
	void sketchStore.discardDrafts().then(() => sketchStore.purgeDeleted()).catch(() => undefined);
	// Earlier versions reopened the last sketch from this key.
	void context.globalState.update('cloudforge.openSketchId', undefined);
	let canvasAsk: ((ask: import('./canvas/protocol').CanvasAsk) => Promise<import('./canvas/protocol').CanvasAnswer>) | undefined;
	let selectedNode: string | undefined;
	let studioRequest: ((message: import('./canvas/studioAi').StudioRequest) => void) | undefined;
	const canvas: CloudForgeCanvasTabs = new CloudForgeCanvasTabs(context, {
		sketches: createSketchHost(context, sketchStore, openSketch),
		components: {
			list() { return componentShelf.list(); },
			async save(name, architecture) {
				const result = await componentShelf.save(name, architecture);
				if (result.ok) { return { ok: true, id: result.sketch.id }; }
				return {
					ok: false, message: result.reason === 'full' ? l10n.t('This project has all the components it can hold. Delete one you no longer use.')
						: result.reason === 'tooLarge' ? l10n.t('This selection is too large to keep as a component.')
							: l10n.t('The component could not be saved.')
				};
			},
			async rename(componentId, name) { await componentShelf.rename(componentId, name); },
			async delete(componentId) { await componentShelf.delete(componentId); },
			async moveIn() {
				const { moved, failed } = await componentShelf.moveIn();
				return failed ? l10n.t('Moved {0} components into this project. {1} could not be moved and stay where they were.', moved, failed) : l10n.t('Moved into this project.');
			},
		},
		async onCreateProjectFromSetup(setup) {
			const controller = projectControllerRef.current;
			if (!controller) {
				return { ok: false, message: l10n.t('CloudForge projects are not available in this window.') };
			}
			const result = await controller.createProjectFromSetup({
				name: setup.name,
				location: setup.location,
				startFrom: setup.startFrom,
				...(setup.files ? { files: setup.files } : {}),
				...(setup.startFrom === 'sketch' && setup.layout ? { layout: { templateName: l10n.t('Sketch'), layout: setup.layout, remaps: {}, placement: 'asIs' } } : {}),
			});
			if (!result.ok) {
				return result;
			}
			if (setup.startFrom === 'sketch') {
				// The drawing now lives in the project; the start canvas goes back to blank.
				await openSketch.moved(result.projectName, setup.sketchId);
				canvas.refreshStartScreen(true);
			}
			return { ok: true };
		},
		onCanvasPicture: (graph, picture) => void canvasPictures.save(`name:${graph.architectureName}`, picture),
		onCanvasBackup(graph, files, recovered) {
			const key = graph.workspaceId + '|' + graph.architectureId;
			if (heldBackups.has(key)) {
				// A backup from an earlier session waits for the person: newer edits never replace it.
				// It goes once its recovered changes are saved.
				if (!recovered || files.length) {
					return;
				}
				heldBackups.delete(key);
			}
			void canvasBackups.update(graph.workspaceId, graph.architectureId, files);
		},
		async takeCanvasBackup(graph) {
			const backup = await canvasBackups.read(graph.workspaceId, graph.architectureId);
			if (!backup) {
				return undefined;
			}
			const key = graph.workspaceId + '|' + graph.architectureId;
			heldBackups.add(key);
			const names = backup.files.map(file => file.fileName).join(', ');
			const review = l10n.t('Review and save');
			const discard = l10n.t('Discard');
			const choice = await window.showInformationMessage(
				l10n.t('CloudForge kept unsaved canvas changes to {0} from {1}. Review them before saving, or discard them.', names, new Date(backup.savedMs).toLocaleString()),
				review, discard);
			if (choice === review) {
				return backup;
			}
			if (choice === discard) {
				const sure = await window.showWarningMessage(l10n.t('Discard the unsaved canvas changes to {0}? They are not in history and cannot be brought back.', names), { modal: true }, discard);
				if (sure === discard) {
					heldBackups.delete(key);
					await canvasBackups.discard(graph.workspaceId, graph.architectureId);
				}
			}
			// Dismissed: the backup stays and is offered again next time the canvas opens.
			return undefined;
		},
		onSelectNode(nodeId) {
			// Only for the AI Studio; native tree selection stays non-destructive.
			selectedNode = nodeId ?? undefined;
		},
		onDirtyChanged(graph) {
			workingChanged(graph?.architectureId);
		},
		onCanvasClosed(graph) {
			// Closing the canvas never deletes history; a layout change still waiting is recorded now.
			void changeRecorder.flushArchitecture({ workspaceId: graph.workspaceId, architectureId: graph.architectureId });
			workingChanged(graph.architectureId);
		},
		onAutoWrite(graph) {
			changeRecorder.markAuto({ workspaceId: graph.workspaceId, architectureId: graph.architectureId });
		},
		onSessionSteps() {
			sessionTimelineRef.refresh?.();
		},
		onViewStateSaved(graph, state) {
			// Moves, resizes and drawings: one layout revision once the person pauses.
			changeRecorder.noteLayout({ workspaceId: graph.workspaceId, architectureId: graph.architectureId }, canvasHistoryDocument(state as unknown as Record<string, unknown>));
			sharingRef.current?.layouts.note({ workspaceId: graph.workspaceId, architectureId: graph.architectureId, name: graph.architectureName });
		},
		onCanvasChecks(graph, findings) {
			syncCanvasChecks(graph.workspaceId, graph.architectureId, findings);
		},
		onOpenSource: openNodeSource,
		onOpenSourceLocation: openSourceLocation,
		onPlanStudioRestore: (ref, revisionId, scope, files) => restorePanel.planForStudio(ref, revisionId, scope, files),
		onApplyStudioRestore: (ref, token) => restorePanel.apply(ref, token),
		onCompareHistoryFile: async (workspaceId, architectureId, fileName, stepId) => {
			if (stepId && /^[0-9a-f]{32}$/.test(stepId)) {
				await commands.executeCommand('cloudforge.restoreCenter.diffRevisionFile', workspaceId, architectureId, stepId, fileName);
				return;
			}
			await revealHistoryFile(architectureId, fileName, stepId);
		},
		async onRefresh(workspaceId, architectureId) {
			await reloadOpenArchitecture(workspaceId, architectureId);
		},
		async onRequestValidation(graph, scope, nodeId, onUpdate) {
			await cancelServiceValidation();
			const started = await callService<unknown>('startValidationRun', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: graph.sourceRevision,
			});
			if (!started.ok) {
				if (started.error.code === 'STALE_SOURCE' || started.error.code === 'SCOPE_DENIED' || started.error.code === 'WORKSPACE_UNAVAILABLE') {
					return { handled: true, errorCode: started.error.code };
				}
				return { handled: false, errorCode: started.error.code };
			}
			const startInfo = parseValidationStart(started.value);
			if (!startInfo) {
				return { handled: false };
			}

			const attempt = ++validationAttempt;
			const previousRunId = lastValidationRunId;
			lastValidationRunId = startInfo.runId;
			const startedAtMs = Date.now();
			const handle = { workspaceId: graph.workspaceId, runId: startInfo.runId, cancelled: false };
			activeValidation = handle;

			const accumulatedEvents: ServicePollEvent[] = [];
			let cursor = 0;

			for (let pollIdx = 0; pollIdx < 240; pollIdx++) {
				if (handle.cancelled || activeValidation !== handle) {
					break;
				}
				const polled = await callService<unknown>('pollValidationRun', {
					workspaceId: graph.workspaceId,
					runId: startInfo.runId,
					cursor,
					maxEvents: 256,
					includeSnapshot: true,
				});
				if (!polled.ok) {
					if (activeValidation === handle) {
						activeValidation = undefined;
					}
					if (polled.error.code === 'SCOPE_DENIED') {
						return { handled: true, errorCode: 'SCOPE_DENIED' };
					}
					return { handled: pollIdx > 0, errorCode: polled.error.code };
				}
				const parsed = parseValidationPoll(polled.value);
				if (!parsed) {
					break;
				}
				cursor = parsed.nextCursor;
				for (const ev of parsed.events) {
					accumulatedEvents.push(ev);
				}
				const runView = mapServiceValidationPollToRun(parsed, {
					graph,
					scope,
					targetNodeId: scope === 'resource' ? (nodeId ?? null) : null,
					attempt,
					previousRunId,
					startedAtMs,
					accumulatedEvents,
				});
				onUpdate(runView);

				if (parsed.state !== 'running' && !parsed.hasMore) {
					break;
				}
				if (!parsed.hasMore) {
					await new Promise<void>(resolve => setTimeout(resolve, 40));
				}
			}
			if (activeValidation === handle) {
				activeValidation = undefined;
			}
			return { handled: true };
		},
		onCancelValidation: cancelServiceValidation,
		async onPreviewDraftSave(workspaceId, architectureId, expectedSourceRevision, fileName, contents, removeAddresses, renames, baseContents, focusedOnly) {
			const dirtyError = dirtyBufferSaveError(workspaceId, architectureId, [fileName]);
			if (dirtyError) {
				return { ok: false, error: dirtyError };
			}
			// Focused save first: the service folds the canvas draft into the file on disk and keeps
			// comments and fields the canvas does not show. If the file on disk does not parse, fall
			// back to the whole-file preview so the user can still save.
			const focused = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('previewFocusedSave', {
				...target, expectedSourceRevision, fileName, contents,
				...(removeAddresses?.length ? { removeAddresses: [...removeAddresses] } : {}),
				...(renames?.length ? { renames: renames.map(({ from, to }) => ({ from, to })) } : {}),
				...(baseContents !== undefined ? { baseContents } : {}),
			}));
			let result = focused.result;
			if (!focusedOnly && !result.ok && (result.error.code === 'UNSUPPORTED_FORMAT' || result.error.code === 'INVALID_PARAMS')) {
				result = await callService<unknown>('previewDraftSave', { ...focused.target, expectedSourceRevision, fileName, contents });
			}
			if (!result.ok) {
				return { ok: false, error: draftSaveErrorMessage(result.error.code) };
			}
			const preview = parseDraftSavePreview(result.value);
			if (!preview) {
				return { ok: false, error: draftSaveErrorMessage('SERVICE_ERROR') };
			}
			focusedSaveToken = preview.merge ? preview.previewToken : undefined;
			if (removeAddresses?.length) { rememberRemoval(preview.previewToken); }
			return { ok: true, preview };
		},
		async onApplyDraftSave(workspaceId, architectureId, expectedSourceRevision, fileName, contents, previewToken) {
			const dirtyError = dirtyBufferSaveError(workspaceId, architectureId, [fileName]);
			if (dirtyError) {
				return { ok: false, error: dirtyError };
			}
			// A focused preview holds the merged text in the service; only the token goes back.
			const focused = focusedSaveToken !== undefined && focusedSaveToken === previewToken;
			focusedSaveToken = undefined;
			// Edits saved a moment ago become their own restore point, so going back to before a delete keeps them.
			if (removalPreviews.delete(previewToken)) { await changeRecorder.flushArchitecture({ workspaceId, architectureId }); }
			const call = await callWritable({ workspaceId, architectureId }, target => focused
				? callService<unknown>('applyFocusedSave', { ...target, expectedSourceRevision, fileName, previewToken })
				: callService<unknown>('applyDraftSave', { ...target, expectedSourceRevision, fileName, contents, previewToken }));
			const result = call.result;
			if (!result.ok) {
				return { ok: false, error: draftSaveErrorMessage(result.error.code) };
			}
			const applied = parseDraftSaveApply(result.value);
			if (!applied) {
				return { ok: false, error: draftSaveErrorMessage('SERVICE_ERROR') };
			}
			// Re-read the architecture so both the native CloudForge Graph tree and Canvas reflect
			// the newly saved file and updated sourceRevision. Return the refreshed snapshot so the
			// canvas posts `draftSaveApplied` before projecting the new revision.
			const refreshed = await showGraph(provider, treeView, call.target.workspaceId, call.target.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				return {
					ok: true,
					applied,
					refreshedGraph: toCanvasSnapshot(refreshed, currentArchitectureName),
					notice: {
						kind: 'info' as const,
						message: isLinkedArchitecture(call.target)
							? l10n.t('Saved {0} ({1} bytes) into the linked repository, revision {2}. Review and commit it in Source Control.', applied.fileName, applied.bytesWritten, applied.newSourceRevision.slice(0, 8))
							: l10n.t('Saved {0} ({1} bytes) and refreshed architecture to revision {2}.', applied.fileName, applied.bytesWritten, applied.newSourceRevision.slice(0, 8)),
					},
				};
			}
			return { ok: true, applied };
		},
		async onPreviewSaveAll(workspaceId, architectureId, expectedSourceRevision, files) {
			const targetFiles = files.map(file => file.fileName);
			const dirtyError = dirtyBufferSaveError(workspaceId, architectureId, targetFiles);
			if (dirtyError) {
				return { ok: false, error: dirtyError };
			}
			const call = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('previewFocusedSaveBatch', {
				...target, expectedSourceRevision,
				files: files.map(file => ({
					fileName: file.fileName,
					contents: file.contents,
					...(file.removeAddresses?.length ? { removeAddresses: [...file.removeAddresses] } : {}),
					...(file.renames?.length ? { renames: file.renames.map(({ from, to }) => ({ from, to })) } : {}),
					...(file.baseContents !== undefined ? { baseContents: file.baseContents } : {}),
				})),
			}));
			const result = call.result;
			if (!result.ok) {
				return { ok: false, error: draftSaveErrorMessage(result.error.code) };
			}
			const preview = parseSaveAllPreview(result.value);
			if (preview) {
				rememberSaveAllTargets(preview.previewToken, targetFiles);
				if (files.some(file => file.removeAddresses?.length)) { rememberRemoval(preview.previewToken); }
			}
			return preview ? { ok: true, preview } : { ok: false, error: draftSaveErrorMessage('SERVICE_ERROR') };
		},
		async onPreviewBlockMoves(workspaceId, architectureId, expectedSourceRevision, moves) {
			const dirtyError = dirtyBufferSaveError(workspaceId, architectureId, undefined, 'allHcl');
			if (dirtyError) {
				return { ok: false, error: dirtyError };
			}
			const result = await callService<unknown>('previewBlockMoves', {
				workspaceId, architectureId, expectedSourceRevision,
				moves: moves.map(({ address, toFile }) => ({ address, toFile })),
			});
			if (!result.ok) {
				const code = result.error.code;
				return {
					ok: false, error: code === 'UNSUPPORTED_FORMAT'
						? { code, message: l10n.t('A Terraform file in this architecture has syntax errors. Fix it in the code editor before organising files.') }
						: code === 'INVALID_PARAMS'
							? { code, message: l10n.t('A block to move was not found, or is declared more than once. Refresh and try again.') }
							: draftSaveErrorMessage(code)
				};
			}
			const preview = parseSaveAllPreview(result.value);
			if (preview) {
				rememberSaveAllTargets(preview.previewToken, 'allHcl');
			}
			return preview ? { ok: true, preview } : { ok: false, error: draftSaveErrorMessage('SERVICE_ERROR') };
		},
		async onApplySaveAll(workspaceId, architectureId, expectedSourceRevision, previewToken) {
			const trackedTargets = saveAllPreviewTargets.get(previewToken);
			const dirtyError = trackedTargets === 'allHcl'
				? dirtyBufferSaveError(workspaceId, architectureId, undefined, 'allHcl')
				: dirtyBufferSaveError(workspaceId, architectureId, trackedTargets ?? undefined, trackedTargets ? 'targets' : 'allHcl');
			if (dirtyError) {
				return { ok: false, error: dirtyError };
			}
			saveAllPreviewTargets.delete(previewToken);
			const historyStartedAt = Date.now();
			if (removalPreviews.delete(previewToken)) { await changeRecorder.flushArchitecture({ workspaceId, architectureId }); }
			// The merged text of every file stays in the service; only the token goes back.
			const call = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('applyFocusedSaveBatch', { ...target, expectedSourceRevision, previewToken }));
			const result = call.result;
			if (!result.ok) {
				return { ok: false, error: draftSaveErrorMessage(result.error.code) };
			}
			const applied = parseSaveAllApply(result.value);
			if (!applied) {
				return { ok: false, error: draftSaveErrorMessage('SERVICE_ERROR') };
			}
			if (applied.files.length > 1) {
				await forgeHistory?.recordSave({
					architectureName: currentArchitectureName,
					startedAt: historyStartedAt,
					fileNames: applied.files.map(file => file.fileName),
				});
			}
			const refreshed = await showGraph(provider, treeView, call.target.workspaceId, call.target.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				return {
					ok: true,
					applied,
					refreshedGraph: toCanvasSnapshot(refreshed, currentArchitectureName),
					notice: {
						kind: 'info' as const,
						message: isLinkedArchitecture(call.target)
							? l10n.t('Saved {0} files into the linked repository, revision {1}. Review and commit them in Source Control.', applied.files.length, applied.newSourceRevision.slice(0, 8))
							: l10n.t('Saved {0} files and refreshed architecture to revision {1}.', applied.files.length, applied.newSourceRevision.slice(0, 8)),
					},
				};
			}
			return { ok: true, applied };
		},
		onLoadCatalogueSnapshots: loadCatalogueSnapshots,
		onLoadCatalogueTypes: loadCatalogueTypes,
		onSelectPaletteVersion(provider, version) {
			const current = { ...(context.workspaceState.get<Record<string, string>>(PALETTE_VERSIONS_KEY) ?? {}) };
			if (version) { current[provider] = version; } else { delete current[provider]; }
			void context.workspaceState.update(PALETTE_VERSIONS_KEY, current).then(() => {
				cachedCatalogueTypes = undefined;
				canvas.refreshCatalogueTypes();
			});
		},
		onLoadResourceSchema: loadResourceSchema,
		async onAddTerraform(graph, text) {
			return addPastedTerraform ? addPastedTerraform(graph, text) : { ok: false, message: l10n.t('Open an architecture of a CloudForge project first.') };
		},
		async onStudioInput(graph, request) {
			const { action, name, file, revision, sourceRevision } = request;
			const { workspaceId, architectureId } = graph;
			let value = request.value;
			if (action === 'claimState') {
				const decision = await decideEnvironment({ workspaceId, architectureId, sourceRevision }, file!);
				return decision === 'decided' || decision === 'clear' ? { stored: true } : { error: decision === 'dismissed' ? l10n.t('No change made.') : l10n.t('The answer could not be saved. Reload and try again.') };
			}
			if (action === 'store' && file) {
				// A secret belongs to one environment, so it must be clear which state that environment has.
				const decision = await decideEnvironment({ workspaceId, architectureId, sourceRevision }, file);
				if (decision === 'dismissed' || decision === 'failed') { return { error: l10n.t('No change made.') }; }
			}
			const environment = environmentOfVarFile(file);
			if (action === 'store') {
				value = await askSecret(environment ? l10n.t('Protect {0} for {1}', name, environment) : l10n.t('Protect {0} for this architecture', name), l10n.t('Stored in Windows Credential Manager. Terraform can retain values in plans and state.'));
				if (!value) { return { error: l10n.t('No change made.') }; }
			} else if (action === 'setMany') {
				const count = Object.keys(request.values).length;
				if (!await window.showWarningMessage(count === 1 ? l10n.t('Save 1 value to {0}?', file!) : l10n.t('Save {0} values to {1}?', count, file!), { modal: true, detail: Object.keys(request.values).join(', ') }, l10n.t('Confirm'))) { return { error: l10n.t('No change made.') }; }
			} else if (action === 'forget' || action === 'set' || action === 'clear') {
				const title = action === 'forget' ? environment ? l10n.t('Forget the protected value for {0} in {1}?', name, environment) : l10n.t('Forget the protected value for {0}?', name) : l10n.t('Save the reviewed change to {0} in {1}?', name, file!);
				if (!await window.showWarningMessage(title, { modal: true }, l10n.t('Confirm'))) { return { error: l10n.t('No change made.') }; }
			}
			const current = provider.getGraph();
			if (!current || current.workspaceId !== workspaceId || current.architectureId !== architectureId || current.sourceRevision !== sourceRevision) {
				return { error: l10n.t('The active architecture changed. Reload before editing.') };
			}
			// The project may have reconnected since the canvas opened: recover its ids once, as saving does.
			let scope: WritableTarget = { workspaceId, architectureId };
			const studioInput = async (params: Record<string, unknown>) => {
				const called = await callWritable(scope, target => callService<unknown>('studioInput', { ...target, expectedSourceRevision: sourceRevision, ...params }));
				scope = called.target;
				return called.result;
			};
			const snapshot = captureActiveBuffers(current);
			if (action !== 'inventory' && (!snapshot || snapshot.incomplete || snapshot.entries.some(entry => entry.dirty && (entry.kind === 'hcl' || entry.relativePath.toLowerCase() === file?.toLowerCase())))) {
				return { error: l10n.t('Save or revert pending Terraform edits before changing this input.') };
			}
			if (action === 'setMany') {
				// The service writes one input at a time and returns the new revision of the file for the next one.
				const saved: string[] = []; let at = revision;
				for (const [input, next] of Object.entries(request.values)) {
					const written = await studioInput({ action: 'set', name: input, file, revision: at, value: next });
					const reply = written.ok ? written.value as { revision?: unknown } | undefined : undefined;
					if (typeof reply?.revision !== 'string') { return { saved, revision: at, error: !written.ok && written.error.code === 'STALE_SOURCE' ? l10n.t('{0} changed while saving. Open the table again to continue.', file!) : l10n.t('{0} could not be saved to {1}. Check its declaration and the file.', input, file!) }; }
					at = reply.revision; saved.push(input);
				}
				return { saved, revision: at };
			}
			const result = await studioInput({ action, name, file, revision, value });
			return result.ok ? result.value : { error: result.error.code === 'STALE_SOURCE' ? l10n.t('File changed. Reload before saving.') : l10n.t('Cannot access this input ({0}). Check the declaration and file syntax.', result.error.code) };
		},
		async onReadResourceValues(workspaceId, architectureId, sourceRevision) {
			const { result } = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('readResourceValues', { ...target, expectedSourceRevision: sourceRevision }));
			return result.ok ? result.value : undefined;
		},
		async onListRecoveryHistory(workspaceId, architectureId) {
			// The Studio History tab shows Restore Center revisions when the service has them.
			const revisions = await revisionService.history({ workspaceId, architectureId }, 200);
			if (revisions.ok && revisions.value.revisions.length > 0) {
				const activeEditor = window.activeTextEditor;
				const activePath = activeEditor?.document.uri.scheme === 'file' ? activeEditor.document.uri.fsPath : undefined;
				const baseScope = historyViewScope(revisions.value.architectureName, activePath);
				return {
					ok: true as const,
					snapshots: [],
					steps: studioHistorySteps(revisions.value, baseScope.fileName),
					scope: {
						...baseScope,
						restore: l10n.t('Every save, layout change, AI change and template import of this architecture. Restore… previews the plan in Studio. Terraform never runs during a restore.'),
						source: 'revisions' as const,
					},
				};
			}
			const listResult = await callService<unknown>('listRecoverySnapshots', { workspaceId, architectureId });
			if (!listResult.ok) {
				return { ok: false as const, message: errorMessage(listResult.error.code) };
			}
			const snapshots = parseRecoverySnapshots(listResult.value);
			if (!snapshots) {
				return { ok: false as const, message: l10n.t('CloudForge received an unexpected recovery history.') };
			}
			const project = projectControllerRef.current?.current;
			const architectureName = project?.architectures.find(item => item.architectureId === architectureId)?.displayName
				?? (provider.getGraph()?.architectureId === architectureId ? currentArchitectureName : '');
			const activeEditor = window.activeTextEditor;
			const activePath = activeEditor?.document.uri.scheme === 'file' ? activeEditor.document.uri.fsPath : undefined;
			const scope = historyViewScope(architectureName, activePath);
			return {
				ok: true as const,
				snapshots,
				steps: forgeHistory?.rowsFor(workspaceId, architectureId, snapshots, scope.fileName, architectureName) ?? [],
				scope,
			};
		},
		async onRestoreRecoverySnapshot(snapshotId) {
			await commands.executeCommand('cloudforge.restoreFromHistory', snapshotId);
		},
		async onRenderResourceDraft(resourceId, draft) {
			const typeName = typeof draft.typeName === 'string' ? draft.typeName : '';
			const graph = provider.getGraph();
			const previousKey = selectedSchemaKey('resource', typeName);
			if (!graph?.nodes.some(node => node.id === resourceId && node.resourceType === typeName)) { return null; }
			const schema = await loadResourceSchema('resource', typeName);
			const currentKey = selectedSchemaKey('resource', typeName);
			const snap = currentKey ? selectedSchemaSnapshots.get(currentKey) : undefined;
			if (!schema || !snap || !previousKey || previousKey !== currentKey || provider.getGraph() !== graph) {
				return null;
			}
			const result = await callService<unknown>('renderResourceDraft', {
				key: { address: snap.address, version: snap.version, formatVersion: snap.formatVersion, sha256: snap.sha256 },
				draft,
			});
			return result.ok ? parseSchemaPreview(result.value, resourceId, snap.version) ?? null : null;
		},
		onLoadCloudRegions: loadCloudRegions,
		onLoadLiveRegions: loadLiveRegions,
		onLoadAzureVmSizes: loadAzureVmSizes,
		onLoadAzureVmPrices: loadAzureVmPrices,
		onLoadAzureAksVersions: loadAzureAksVersions,
		onLoadAzureDiskSkus: loadAzureDiskSkus,
		onLoadAzureVmImages: loadAzureVmImages,
		onLoadAwsInstanceTypes: loadAwsInstanceTypes,
		onLoadAwsEksVersions: loadAwsEksVersions,
		onLoadGcpMachineTypes: loadGcpMachineTypes,
		onLoadGcpGkeVersions: loadGcpGkeVersions,
		onLoadAzurePostgresSkus: loadAzurePostgresSkus,
		onLoadAwsRdsOfferings: loadAwsRdsOfferings,
		onLoadGcpSqlTiers: loadGcpSqlTiers,
		onLoadAzureStorageSkus: loadAzureStorageSkus,
		onLoadAwsAvailabilityZones: loadAwsAvailabilityZones,
		onLoadGcpZones: loadGcpZones,
		onLoadAzureResourceGroups: loadAzureResourceGroups,
		onLoadAzureExistingResources: loadAzureExistingResources,
		onLoadAwsVpcs: loadAwsVpcs,
		onLoadGcpNetworks: loadGcpNetworks,
		onInspectDependencies: inspectArchitectureDependenciesOutcome,
		onReadModule: readArchitectureModule,
		onAuditExportReadiness: auditArchitectureExportReadinessOutcome,
		onDiffCatalogueSnapshots: diffArchitectureCatalogueSnapshots,
		onDetectEngines: detectLocalEngines,
		onRunEngineValidate: runArchitectureEngineValidate,
		onRunEnginePlan: runArchitectureEnginePlan,
		onCheckOfflineMirrorReadiness: checkArchitectureOfflineMirrorReadiness,
		onRunEngineInit: runArchitectureEngineInit,
		onRunEngineInitOffline: runArchitectureEngineInitOffline,
		onLoadDeployContext: loadArchitectureDeployContext,
		onSelectVarFile: (architectureId, varFile) => onVarFileSelectedHook?.(architectureId, varFile),
		onSetEngineChoice: (architectureId, choice) => { void setEngineChoice(architectureId, choice); },
		onOpenCloudAccounts: async targetProvider => { await commands.executeCommand('cloudforge.openCloudAccounts', targetProvider); },
		onKeepPage: async page => { await documents?.keep(page); },
		async onExportArtifact(format, suggestedFileName, content, encoding) {
			const folder = workspace.workspaceFolders?.[0]?.uri;
			const defaultUri = folder ? Uri.joinPath(folder, suggestedFileName) : Uri.file(suggestedFileName);
			const filters: Record<string, string[]> = format === 'bundle'
				? { 'CloudForge Project Bundle': ['zip'] }
				: format === 'svg'
				? { 'SVG Diagram': ['svg'] }
				: format === 'pptx'
				? { [l10n.t('PowerPoint Presentation')]: ['pptx'] }
				: format === 'html'
				? { [l10n.t('Encrypted Document')]: ['html'] }
				: format === 'png'
					? { 'PNG Image': ['png'] }
					: format === 'bicep'
						? { 'Azure Bicep': ['bicep'] }
						: format === 'arm'
							? { 'Azure ARM JSON': ['json'] }
							: format === 'cloudformation'
								? { 'CloudFormation YAML': ['yaml', 'yml'] }
								: format === 'k8s'
									? { 'Kubernetes YAML': ['yaml', 'yml'] }
									: { 'Markdown Report': ['md'] };
			const target = await window.showSaveDialog({
				defaultUri,
				filters,
				saveLabel: l10n.t('Export'),
				title: format === 'bundle' ? l10n.t('Export CloudForge Project Bundle') : l10n.t('Export CloudForge Architecture'),
			});
			if (!target) {
				return { ok: false, message: l10n.t('Export cancelled.') };
			}
			try {
				const bytes = encoding === 'base64'
					? Buffer.from(content, 'base64')
					: Buffer.from(content, 'utf8');
				await workspace.fs.writeFile(target, bytes);
				const openAction = l10n.t('Open File');
				void window.showInformationMessage(l10n.t('Exported {0}.', suggestedFileName), openAction).then(choice => {
					if (choice === openAction) {
						// A web page is for the browser; as text it is only its encrypted form.
						void (format === 'html' ? env.openExternal(target) : commands.executeCommand('vscode.open', target));
					}
				});
				return { ok: true, message: l10n.t('Saved {0}.', target.path.split('/').pop() ?? suggestedFileName) };
			} catch {
				return { ok: false, message: l10n.t('Could not write the exported file.') };
			}
		},
		async onRenameArchitecture(workspaceId, architectureId, name) {
			const controller = projectControllerRef.current;
			if (!controller) {
				return { ok: false, message: l10n.t('Open a CloudForge project to rename its architectures.') };
			}
			if (!controller.current) {
				await controller.refresh();
			}
			if (!controller.current?.architectures.some(item => item.architectureId === architectureId)) {
				// The project reconnected under new ids since this canvas opened: follow the canvas's architecture by name.
				architectureId = (await recoverWritableTarget({ workspaceId, architectureId }))?.architectureId ?? architectureId;
			}
			return controller.renameArchitecture(architectureId, name);
		},
		startContext() {
			const controller = projectControllerRef.current;
			return buildStartScreenContext(controller?.current, controller?.activeArchitectureId);
		},
		async onStartAction(action, architectureId) {
			// Each button maps to one fixed command; the webview never names a command itself.
			switch (action) {
				case 'createProject':
					await commands.executeCommand('cloudforge.createProject');
					return;
				case 'openProject':
					await commands.executeCommand('workbench.action.files.openFolder');
					return;
				case 'createArchitecture':
					await commands.executeCommand('cloudforge.createArchitecture');
					return;
				case 'switchArchitecture':
					await commands.executeCommand('cloudforge.switchArchitecture');
					return;
				case 'openSketch':
					await commands.executeCommand('cloudforge.openSketch');
					return;
				case 'openArchitecture':
					if (architectureId && projectControllerRef.current?.current?.architectures.some(item => item.architectureId === architectureId)) {
						await projectControllerRef.current.openArchitectureCanvas(architectureId);
					}
					return;
			}
		},
		async onRunHostAction(action, fromArchitecture, varFile) {
			switch (action) {
				case 'formatArchitecture':
					await commands.executeCommand('cloudforge.formatArchitecture');
					return;
				case 'exportPortableBundle':
					await commands.executeCommand('cloudforge.exportPortableBundle');
					return;
				case 'upgradeProvider':
					await commands.executeCommand('cloudforge.upgradeProvider');
					return;
				case 'openProviderLibrary':
					await commands.executeCommand('cloudforge.openProviderLibrary');
					return;
				case 'browseIdentities':
					identityLibraryOpened = true;
					cachedCatalogueTypes = undefined;
					canvas.refreshCatalogueTypes();
					return;
				case 'discoverIdentities': {
					const graph = provider.getGraph();
					if (!fromArchitecture || !workspace.isTrusted || !graph) { return; }
					const choices = [
						{ label: 'Microsoft Entra · Service principals', provider: 'azuread', description: 'Microsoft Graph · Application.Read.All' },
						{ label: 'Microsoft Entra · Applications', provider: 'applications', description: 'Microsoft Graph · Application.Read.All' },
						{ label: 'Azure · Managed identities', provider: 'azure', description: 'Azure Resource Manager · principal IDs' },
						{ label: 'AWS · IAM roles', provider: 'aws', description: 'IAM · role names' },
						{ label: 'Google Cloud · Service accounts', provider: 'google', description: 'IAM · service account emails' },
					];
					const choice = await window.showQuickPick(choices, { title: 'Read identities from the default linked account', placeHolder: 'Choose a read-only lookup. No permissions will be requested automatically.' });
					if (!choice || graph !== provider.getGraph()) { return; }
					const response = await window.withProgress({ location: ProgressLocation.Notification, title: choice.label }, () =>
						callService<unknown>('listCloudIdentities', { workspaceId: graph.workspaceId, provider: choice.provider }));
					if (graph !== provider.getGraph() || !workspace.isTrusted) { return; }
					const value = response.ok && isRecord(response.value) ? response.value : undefined;
					if (!value || value.provider !== choice.provider || value.status !== 'ok' || !Array.isArray(value.items)) {
						const reason = value?.status;
						void window.showWarningMessage(reason === 'denied' ? 'This identity lookup requires read access. Check the selected account and permissions.' :
							reason === 'throttled' ? 'The directory is busy. Try again later.' : reason === 'unsupported' ? 'This cloud endpoint is not supported for identity discovery.' :
							'Identity inventory unavailable. Check the linked project account, sign-in and network.');
						return;
					}
					const items = value.items.slice(0, 200).flatMap(row => isRecord(row) && isSafeText(row.name, 512) && typeof row.selector === 'string' && /^[A-Za-z0-9._+@=,-]{1,384}$/.test(row.selector)
						? [{ label: row.name, description: row.selector }] : []);
					if (!items.length) { void window.showInformationMessage('No identities found for this account.'); return; }
					const selected = await window.showQuickPick(items, { title: choice.label + (value.partial ? ' · Partial list' : ''), placeHolder: 'Select an identity to reference. This does not import it.', matchOnDescription: true });
					if (selected && graph === provider.getGraph() && workspace.isTrusted) {
						const lookup = choice.provider === 'azuread' ? 'azuread_service_principal' : choice.provider === 'applications' ? 'azuread_application' : undefined;
						if (lookup) {
							const action = await window.showQuickPick(['Copy object ID', 'Add Terraform data source'], { title: 'Reference an existing identity', placeHolder: 'Adding a lookup requires AzureAD. Copying an ID adds no provider.' });
							if (!action || graph !== provider.getGraph() || !workspace.isTrusted) { return; }
							if (action === 'Add Terraform data source') {
								const schema = await loadResourceSchema('dataSource', lookup);
								if (graph !== provider.getGraph() || !workspace.isTrusted) { return; }
								if (!schema?.attributes.some(attr => attr.name === 'object_id' && attr.access !== 'computedOnly' && !attr.sensitive)) {
									void window.showWarningMessage('Import a matching Microsoft Entra ID schema supporting object_id before adding this lookup.');
									return;
								}
								canvas.postDirectoryLookup(graph.architectureId, graph.sourceRevision, lookup, selected.description, schema.providerVersion);
								return;
							}
						}
						await env.clipboard.writeText(selected.description);
						void window.showInformationMessage('Identity reference copied.');
					}
					return;
				}
				case 'chooseAzureSubscription':
					if (fromArchitecture && workspace.isTrusted) {
						await commands.executeCommand('cloudforge.linkCloudConnection', 'azure', '', true);
					}
					return;
				case 'openTemplateLibrary':
					// From an architecture's tab the library adds there; from an unsaved drawing it creates one.
					await commands.executeCommand('cloudforge.openTemplateLibrary', fromArchitecture ? 'architecture' : 'new');
					return;
				case 'saveAsTemplate':
					await commands.executeCommand('cloudforge.templates.saveArchitecture');
					return;
				case 'deployArchitecture':
					await commands.executeCommand('cloudforge.deployArchitecture', varFile ?? null);
					return;
				case 'destroyDeployment':
					await commands.executeCommand('cloudforge.destroyDeployment', varFile ?? null);
					return;
				case 'checkCloudDrift':
					await commands.executeCommand('cloudforge.checkCloudDrift', varFile ?? null);
					return;
			}
		},
		async onSaveSelectionAsTemplate(addresses) {
			await commands.executeCommand('cloudforge.templates.saveSelection', [...addresses]);
		},
		async onSaveAsNewArchitecture(files, layout) {
			const created = await projectControllerRef.current?.createArchitectureFromCanvas(
				files.map(file => ({ fileName: file.fileName, contents: file.contents })),
				{ templateName: l10n.t('Canvas'), layout, remaps: {}, placement: 'asIs' },
			);
			if (created) {
				// The drawing now lives in its own architecture tab; the start canvas goes back to blank.
				await openSketch.moved(projectControllerRef.current?.current?.displayName ?? l10n.t('this project'));
				canvas.refreshStartScreen(true);
			}
		},
		onToggleFocusMode: setCanvasFocusMode,
		isFocusModeActive: () => focusModeActive,
		onCanvasReady(readyGraph) {
			const active = provider.getGraph();
			if (active && active.workspaceId === readyGraph.workspaceId && active.architectureId === readyGraph.architectureId) {
				scheduleLiveBufferProjection(active, false);
				canvasReadyForBadges.current?.();
				void commands.executeCommand('cloudforge.aiStudio.refreshComments');
			}
		},
		onStudioRequest: message => studioRequest?.(message),
		async onCanvasComment(action, id) {
			await commands.executeCommand('cloudforge.aiStudio.canvasComment', action, id);
		},
		onCanvasAsk: ask => canvasAsk ? canvasAsk(ask) : Promise.resolve({ requestId: ask.requestId, problem: 'AI Studio is not available.' }),
		async onCanvasModel() {
			await commands.executeCommand('cloudforge.aiStudio.chooseCommentModel');
		},
	}, {
		current: () => provider.getGraph(),
		isCurrent: scope => {
			const graph = provider.getGraph();
			return graph?.workspaceId === scope.workspaceId && graph.architectureId === scope.architectureId;
		},
		activate: async graph => {
			const controller = projectControllerRef.current;
			const project = controller?.current;
			if (!controller || !project) {
				return false;
			}
			if (project.workspaceId === graph.workspaceId) {
				return controller.openArchitecture(graph.architectureId, false);
			}
			// The project reconnected and its architectures have new ids: follow this tab's
			// architecture by name instead of asking the user to reopen it from the project.
			const matches = project.architectures.filter(item => item.displayName === graph.architectureName);
			if (matches.length !== 1) {
				return false;
			}
			canvasRef.current?.rebind(graph, { workspaceId: project.workspaceId, architectureId: matches[0].architectureId });
			return controller.openArchitecture(matches[0].architectureId, false);
		},
	});
	canvasRef.current = canvas;

	/** The architecture a document's file belongs to, which is often not the open one. */
	function architectureOfDocument(uri: Uri): { readonly architectureId: string; readonly name: string } | undefined {
		const graph = provider.getGraph();
		const open = graph ? { architectureId: graph.architectureId, name: currentArchitectureName } : undefined;
		const controller = projectControllerRef.current;
		const project = controller?.current;
		if (uri.scheme === 'untitled' || (uri.scheme === 'file' && !project)) {
			return open;
		}
		if (uri.scheme !== 'file' || !project) {
			return undefined;
		}
		const owner = architectureForFile(uri.fsPath, project, controller?.projectFolder()?.fsPath, index => {
			const folder = workspace.workspaceFolders?.[index]?.uri;
			return folder?.scheme === 'file' ? folder.fsPath : undefined;
		});
		if (owner) {
			// After a reconnect the open graph keeps its old ids until its next save; match it by name.
			return graph && graph.workspaceId !== project.workspaceId && owner.displayName === currentArchitectureName
				? open : { architectureId: owner.architectureId, name: owner.displayName };
		}
		// A repository with several architectures: the path cannot tell which, so offer the open one, by name.
		return graph && isLinkedArchitecture(graph) ? open : undefined;
	}

	const terraformProviders = registerTerraformEditorProviders({
		getArchitectureOf: architectureOfDocument,
		getActiveSnapshot() {
			const graph = provider.getGraph();
			return graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined;
		},
		getCachedSchema(kind, typeName) {
			const key = selectedSchemaKey(kind, typeName);
			return key ? cachedLiveSchemas.get(key) ?? undefined : undefined;
		},
		listCachedSchemas() {
			const out: FormSchema[] = [];
			for (const [selection, key] of selectedSchemaKeys) {
				if (!selection.startsWith(schemaContext() + ':')) { continue; }
				const schema = cachedLiveSchemas.get(key);
				if (schema) {
					out.push(schema);
				}
			}
			return out;
		},
	});
	terraformProvidersRef.current = terraformProviders;

	function resolveNodeIdFromActiveEditor(graph: ArchitectureGraph): string | undefined {
		const editor = window.activeTextEditor;
		if (!editor) {
			return undefined;
		}
		const doc = editor.document;
		const lowerPath = doc.uri.path.toLowerCase();
		if (!lowerPath.endsWith('.tf') && !lowerPath.endsWith('.tofu') && doc.languageId !== 'terraform' && doc.languageId !== 'hcl') {
			return undefined;
		}
		if (architectureOfDocument(doc.uri)?.architectureId !== graph.architectureId) {
			return undefined;
		}
		const pos = editor.selection.active;
		const ref = extractTerraformReferenceAtPosition(doc.lineAt(pos.line).text, pos.character);
		if (ref) {
			const matchedRef = matchReferenceToGraphNode(ref, graph.nodes);
			if (matchedRef) {
				return matchedRef.id;
			}
		}
		const blocks = parseTerraformDocumentBlocks(doc.getText());
		const block = findTerraformBlockAtLine(blocks, pos.line);
		if (block) {
			const pathStr = doc.uri.path;
			const slashIdx = pathStr.lastIndexOf('/');
			const baseName = slashIdx >= 0 ? pathStr.slice(slashIdx + 1) : pathStr;
			const matchedBlock = matchBlockToGraphNode(block, graph.nodes, baseName);
			if (matchedBlock) {
				return matchedBlock.id;
			}
		}
		return undefined;
	}

	context.subscriptions.push(provider, treeView, problems, planOutput, readinessOutput, schemaDiffOutput, canvas, statusBar, terraformProviders);
	context.subscriptions.push(treeView.onDidChangeSelection(event => {
		const resource = event.selection.find(item => item.type === 'resource');
		const graph = provider.getGraph();
		if (!resource || !graph) {
			return;
		}
		canvas.selectNode(resource.node.id);
		void openNodeSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, resource.node.id);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.showProofStatus', () => {
		return window.showInformationMessage(l10n.t('The CloudForge built-in extension is active.'));
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.openCanvas', () => {
		const graph = provider.getGraph();
		canvas.show(graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined, false);
	}));
	// A Problems row's code link (and the quick fix below) open the Studio form on the issue's field.
	context.subscriptions.push(commands.registerCommand(SHOW_ISSUE_COMMAND, async (...args: unknown[]) => {
		const target = parseIssueTarget(args);
		if (!target) {
			return;
		}
		// A row of another architecture in this project opens that architecture first.
		const controller = projectControllerRef.current;
		if (provider.getGraph()?.architectureId !== target.architectureId && controller?.current?.architectures.some(item => item.architectureId === target.architectureId)) {
			await controller.openArchitecture(target.architectureId, false);
		}
		const graph = provider.getGraph();
		if (!graph || graph.architectureId !== target.architectureId) {
			void window.showInformationMessage(l10n.t('Open this architecture in CloudForge to see the issue in the Studio form.'));
			return;
		}
		if (!graph.nodes.some(node => node.id === target.resourceId) && !draftIssueIds.get(target.architectureId)?.has(target.resourceId)) {
			void window.showInformationMessage(l10n.t('This resource is no longer in the architecture. Run the checks again.'));
			return;
		}
		canvas.revealNode(toCanvasSnapshot(graph, currentArchitectureName), target.resourceId, target.fieldPath);
	}));
	context.subscriptions.push(languages.registerCodeActionsProvider({ pattern: '**/*.{tf,tf.json}' }, {
		provideCodeActions(_document, _range, codeActionContext) {
			const actions: CodeAction[] = [];
			const seen = new Set<string>();
			for (const diagnostic of codeActionContext.diagnostics) {
				const code = diagnostic.code;
				if (typeof code !== 'object' || code.target.scheme !== 'command' || code.target.path !== SHOW_ISSUE_COMMAND) {
					continue;
				}
				let args: unknown;
				try { args = JSON.parse(code.target.query); } catch { continue; }
				const target = Array.isArray(args) ? parseIssueTarget(args) : undefined;
				const key = target && JSON.stringify(target);
				if (!target || !key || seen.has(key)) {
					continue;
				}
				seen.add(key);
				const action = new CodeAction(target.fieldPath ? l10n.t('Show {0} in the Studio form', target.fieldPath) : l10n.t('Show this resource in the Studio form'), CodeActionKind.QuickFix);
				action.diagnostics = [diagnostic];
				action.command = { command: SHOW_ISSUE_COMMAND, title: action.title, arguments: args as unknown[] };
				actions.push(action);
			}
			return actions;
		},
	}, { providedCodeActionKinds: [CodeActionKind.QuickFix] }));
	context.subscriptions.push(commands.registerCommand('cloudforge.revealNodeInCanvas', async (arg?: unknown) => {
		const graph = provider.getGraph();
		if (!graph || graph.nodes.length === 0) {
			void window.showInformationMessage(l10n.t('Open an architecture before revealing a resource in the Canvas.'));
			return;
		}
		let nodeId: string | undefined;
		if (typeof arg === 'string' && arg.length > 0) {
			nodeId = arg;
		} else {
			nodeId = resolveNodeIdFromActiveEditor(graph);
		}
		if (!nodeId) {
			const picked = await window.showQuickPick(
				graph.nodes.map(node => ({
					label: node.label,
					description: `${node.resourceType ?? node.kind}${node.sourceFile ? ` · ${node.sourceFile}${node.sourceLine ? `:${node.sourceLine}` : ''}` : ''}`,
					nodeId: node.id,
				})),
				{
					title: l10n.t('Reveal Resource in Canvas ({0})', currentArchitectureName),
					placeHolder: l10n.t('Choose a resource to select on the CloudForge Architecture Canvas'),
					matchOnDescription: true,
				}
			);
			if (!picked) {
				return;
			}
			nodeId = picked.nodeId;
		}
		const target = graph.nodes.find(node => node.id === nodeId);
		if (!target) {
			return;
		}
		canvas.revealNode(toCanvasSnapshot(graph, currentArchitectureName), target.id);
	}));
	async function applyWorkspacePreset(requestedId?: unknown): Promise<void> {
		let presetId: WorkspacePresetId | undefined = isWorkspacePresetId(requestedId) ? requestedId : undefined;
		if (!presetId) {
			const picked = await window.showQuickPick(
				WORKSPACE_PRESETS.map(preset => ({
					label: `${preset.icon} ${preset.label}`,
					description: preset.description,
					detail: preset.detail,
					presetId: preset.id,
				})),
				{
					title: l10n.t('CloudForge Workspace Layout'),
					placeHolder: l10n.t('Choose a workspace layout preset'),
				}
			);
			if (!picked) {
				return;
			}
			presetId = picked.presetId;
		}
		const preset = findWorkspacePreset(presetId);
		const graph = provider.getGraph();
		if (preset.focusMode) {
			canvas.show(graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined, false);
			await setCanvasFocusMode(true);
			return;
		}
		if (focusModeActive) {
			await setCanvasFocusMode(false);
		}
		if (preset.hideSecondarySidebar) {
			await commands.executeCommand('workbench.action.closeAuxiliaryBar').then(undefined, () => undefined);
		}
		if (preset.hideBottomPanel) {
			await commands.executeCommand('workbench.action.closePanel').then(undefined, () => undefined);
		}
		if (preset.showPrimarySidebar) {
			await commands.executeCommand('cloudforge.projects.focus').then(undefined, () => undefined);
		}
		if (preset.editorLayout) {
			await commands.executeCommand('vscode.setEditorLayout', preset.editorLayout).then(undefined, () => undefined);
		}
		canvas.show(graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined, false);
		if (preset.id === 'architecture-code') {
			const sourceNode = graph?.nodes.find(node => node.hasSource);
			if (graph && sourceNode) {
				await commands.executeCommand('workbench.action.focusSecondEditorGroup').then(undefined, () => undefined);
				await openNodeSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, sourceNode.id);
			} else {
				const tfFiles = await workspace.findFiles('**/*.tf', '**/.terraform/**', 1);
				if (tfFiles.length > 0) {
					await window.showTextDocument(tfFiles[0], { viewColumn: ViewColumn.Two, preserveFocus: true }).then(undefined, () => undefined);
				}
			}
		}
	}

	context.subscriptions.push(commands.registerCommand('cloudforge.toggleCanvasFocusMode', () => {
		return setCanvasFocusMode();
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.applyWorkspacePreset', (presetId?: unknown) => {
		return applyWorkspacePreset(presetId);
	}));
	context.subscriptions.push({
		dispose() {
			if (focusModeActive) {
				void setCanvasFocusMode(false);
			}
		}
	});
	// Live reverse sync: saving a Terraform source file in Code OSS refreshes the open CloudForge Canvas.
	let tfSaveRefreshTimer: ReturnType<typeof setTimeout> | undefined;
	let beforeRefresh: (() => Promise<void>) | undefined;
	const isTerraformUri = (uri: Uri) => {
		const lower = uri.path.toLowerCase();
		// `terraform init` writes module copies under .terraform; they are not the architecture's files.
		if (lower.includes('/.terraform/') || lower.includes('/.terragrunt-cache/')) {
			return false;
		}
		return lower.endsWith('.tf') || lower.endsWith('.tf.json') || lower.endsWith('.tfvars') || lower.endsWith('.tfvars.json');
	};
	const scheduleTfRefresh = () => {
		const current = provider.getGraph();
		if (!current) {
			return;
		}
		if (tfSaveRefreshTimer) {
			clearTimeout(tfSaveRefreshTimer);
		}
		tfSaveRefreshTimer = setTimeout(() => {
			tfSaveRefreshTimer = undefined;
			const active = provider.getGraph();
			if (!active) {
				return;
			}
			void showGraph(provider, treeView, active.workspaceId, active.architectureId).then(async refreshed => {
				await beforeRefresh?.();
				if (refreshed) {
					updateStatusBar(refreshed);
					syncProblems(refreshed);
					canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
				}
			});
		}, 250);
	};
	scheduleTfRefreshRef.current = scheduleTfRefresh;
	let bufferStatusTimer: ReturnType<typeof setTimeout> | undefined;
	const scheduleBufferStatusRefresh = () => {
		if (bufferStatusTimer) {
			clearTimeout(bufferStatusTimer);
		}
		bufferStatusTimer = setTimeout(() => {
			bufferStatusTimer = undefined;
			const active = provider.getGraph();
			if (active) {
				updateStatusBarContent(active);
			}
			refreshRestoreForWorkingCopy();
		}, 150);
	};
	context.subscriptions.push(
		workspace.onDidChangeTextDocument(event => {
			if (event.document.uri.scheme === 'file' && classifySourceBufferKind(event.document.uri.path)) {
				scheduleBufferStatusRefresh();
				const active = provider.getGraph();
				if (active) {
					scheduleLiveBufferProjection(active, true);
				}
			}
		}),
		workspace.onDidOpenTextDocument(doc => {
			if (doc.uri.scheme === 'file' && classifySourceBufferKind(doc.uri.path)) {
				scheduleBufferStatusRefresh();
				const active = provider.getGraph();
				if (active) {
					scheduleLiveBufferProjection(active, true);
				}
			}
		}),
		workspace.onDidCloseTextDocument(doc => {
			if (doc.uri.scheme === 'file' && classifySourceBufferKind(doc.uri.path)) {
				scheduleBufferStatusRefresh();
				const active = provider.getGraph();
				if (active) {
					scheduleLiveBufferProjection(active, true);
				}
			}
		}),
		window.onDidChangeActiveTextEditor(() => { canvas.reloadHistory(); restoreCenter?.refresh(); }),
		provider.onDidChangeGraph(() => { canvas.reloadHistory(); restoreCenter?.refresh(); }),
		workspace.onDidSaveTextDocument(doc => {
			if (doc.uri.scheme === 'file' && classifySourceBufferKind(doc.uri.path)) {
				scheduleBufferStatusRefresh();
				const active = provider.getGraph();
				if (active) {
					const snapshot = captureActiveBuffers(active);
					if (snapshot && snapshot.dirtyCount === 0) {
						liveProjectionCoordinator.cancel();
						lastLiveDirty = false;
					}
				}
			}
			if (isTerraformUri(doc.uri)) {
				scheduleTfRefresh();
			}
		}),
	);
	// Changes from outside the editor (git pull, another tool, a file deleted in Explorer) refresh
	// the canvas too. Rust re-reads the architecture, so a change outside it is a cheap no-op.
	const tfWatcher = workspace.createFileSystemWatcher('**/*.{tf,tf.json,tfvars,tfvars.json}');
	context.subscriptions.push(
		tfWatcher,
		tfWatcher.onDidChange(uri => { if (isTerraformUri(uri)) { scheduleTfRefresh(); } }),
		tfWatcher.onDidCreate(uri => { if (isTerraformUri(uri)) { scheduleTfRefresh(); } }),
		tfWatcher.onDidDelete(uri => { if (isTerraformUri(uri)) { problems.delete(uri); canvasProblems.delete(uri); scheduleTfRefresh(); } }),
	);
	context.subscriptions.push({
		dispose() {
			if (tfSaveRefreshTimer) {
				clearTimeout(tfSaveRefreshTimer);
				tfSaveRefreshTimer = undefined;
			}
			if (bufferStatusTimer) {
				clearTimeout(bufferStatusTimer);
				bufferStatusTimer = undefined;
			}
			liveProjectionCoordinator.dispose();
		}
	});
	// Ctrl+S / Cmd+S in the Studio tab saves canvas changes to the .tf files, the same as its Save button.
	context.subscriptions.push(commands.registerCommand('cloudforge.saveStudio', async () => {
		if (!canvas.requestSave()) {
			await commands.executeCommand('workbench.action.files.save');
		}
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.validateArchitecture', () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before running validation.'));
			return;
		}
		canvas.triggerValidation(toCanvasSnapshot(graph, currentArchitectureName), 'architecture');
	}));
	/**
	 * Stage 15 guarded deploy, shown in the Deployment Center (rocket in the activity bar): plan with
	 * normal refresh and locking, review the plan there, then a native confirmation owned by Electron
	 * main that names the account, then apply of exactly that plan. Saving or generating Terraform
	 * never reaches this path. The Command Palette commands run the same steps in one go.
	 */
	const DEPLOY_RUNS_KEY = 'cloudforge.deploy.runs';
	/** Set once the FinOps center is active; the Deployment Studio reads list-price costs from it. */
	let deployCosts: FinOpsService | undefined;
	let deployPhase: DeploymentPhase = 'idle';
	let driftCheckRunning = false;
	let deployReviewed: ReviewedPlan | undefined;
	let deployProgress: DeploymentProgress | undefined;
	let deployFinished: RunRecord | undefined;
	/** The plan being applied (or last applied), kept for the plan graph after the review ends. */
	let deployRunPlan: ReviewedPlan | undefined;
	let deployStartedAt: number | undefined;
	let deployPlanStartedAt: number | undefined;
	let deployEndedAt: number | undefined;
	/** Live events from the service for the current run (sanitized there; bounded here). */
	let deployEvents: DeploymentEvent[] = [];
	let deployCursorGap = false;
	/** A reviewed plan discarded before apply. */
	let deployCancelled = false;
	/** Past run shown in the Studio instead of the live one (presentation state only). */
	let deployViewingHistory: string | undefined;
	let deployGroupBy: GroupBy = 'scope';
	let deployCollapsed = new Set<string>();
	/** The run being applied, kept so a window reload can pick it up again. */
	const DEPLOY_ACTIVE_KEY = 'cloudforge.deploy.active';
	let deployShowConnected = context.workspaceState.get<boolean>('cloudforge.deploy.showConnected') !== false;
	let deployNotice: DeploymentCenterState['notice'];
	let deployAccounts: { linked: string[]; unlinked: string[] } = { linked: [], unlinked: [] };
	/** Region on each linked account (AWS profile / Google configuration), for the globe's AWS and Google pins. */
	let deployAccountRegions: AccountRegions = {};
	/** Where each resource deploys (globe view), keyed by architecture and saved revision. */
	let deployPlacements: { key: string; byAddress: Record<string, Placement> } | undefined;
	let deployPlacementsLoading: string | undefined;
	function placementFields(): Pick<PlanGraphPage, 'placements' | 'accountRegions'> {
		const graph = provider.getGraph();
		if (!graph) { return {}; }
		const key = `${graph.architectureId}@${graph.sourceRevision}|${deployAccountRegions.aws ?? ''}|${deployAccountRegions.google ?? ''}`;
		if (deployPlacements?.key === key) { return { placements: deployPlacements.byAddress, accountRegions: deployAccountRegions }; }
		if (deployPlacementsLoading !== key) {
			deployPlacementsLoading = key;
			void (async () => {
				const { result } = await callWritable({ workspaceId: graph.workspaceId, architectureId: graph.architectureId }, target => callService<unknown>('readResourceValues', { ...target, expectedSourceRevision: graph.sourceRevision }));
				const parsed = result.ok ? parseCostInputs(result.value) : undefined;
				if (deployPlacementsLoading !== key) { return; }
				deployPlacementsLoading = undefined;
				deployPlacements = { key, byAddress: parsed ? placementsFromInputs(parsed.inputs, deployAccountRegions) : {} };
				refreshDeployCenter();
			})();
		}
		return deployPlacements ? { placements: deployPlacements.byAddress, accountRegions: deployAccountRegions } : {};
	}
	let deployRuns = parseRunHistory(context.workspaceState.get<unknown>(DEPLOY_RUNS_KEY));
	/** Risky changes marked reviewed, bound to one plan id (a new plan starts empty). Webview memory only. */
	let deployAcks: { id?: string; set: Set<string> } = { set: new Set() };
	const acknowledged = (): Set<string> => deployReviewed && deployAcks.id === deployReviewed.plan.deploymentId ? deployAcks.set : new Set();
	function onDeployAck(address: string, on: boolean): void {
		if (!deployReviewed || deployPhase !== 'planned' || !riskyChanges(deployReviewed.plan).includes(address)) { return; }
		if (deployAcks.id !== deployReviewed.plan.deploymentId) { deployAcks = { id: deployReviewed.plan.deploymentId, set: new Set() }; }
		if (on) { deployAcks.set.add(address); } else { deployAcks.set.delete(address); }
		deployNotice = undefined;
		refreshDeployCenter();
	}
	function reviewedImpact(): ReturnType<typeof riskImpact> {
		const graph = provider.getGraph();
		return deployReviewed && graph && graph.architectureId === deployReviewed.architectureId ? riskImpact(deployReviewed.plan, graph) : [];
	}
	/** List-price cost of the reviewed plan, only when the FinOps estimate is of the same saved files. */
	function reviewedCost(operations?: readonly PlanOperation[]): PlanCost | undefined {
		const latest = deployCosts?.latest();
		const graphNow = provider.getGraph();
		if (!latest || !graphNow || latest.estimate.sourceRevision !== graphNow.sourceRevision) { return undefined; }
		const ops = operations ?? (deployReviewed ? deployReviewed.plan.changes.filter(c => c.actionKind !== 'noOp' && c.actionKind !== 'read').map(c => ({ address: c.address, action: c.actionKind, status: 'planned' as const, inGraph: true })) : []);
		const baseline = parseBaseline(context.workspaceState.get(baselineKey(deployReviewed?.architectureName ?? currentArchitectureName)));
		return planCost(ops, costByAddress(latest.estimate, latest.currency), latest.currency, baseline ? { currency: baseline.currency, recordedAt: baseline.recordedAt, items: baseline.items } : undefined);
	}

	// Stage 13 app-wide deployment coordinator state (separate from Stage 15 local deploy & validation runs).
	let coordinatorRuns: readonly CoordinatorRunSummary[] = [];
	let coordinatorBatches: readonly CoordinatorBatchSummary[] = [];
	let coordinatorSelectedRun: CoordinatorRunSnapshot | undefined;
	let coordinatorSelectedBatch: CoordinatorBatchSnapshot | undefined;
	let coordinatorOperations: readonly CoordinatorOperation[] = [];
	let coordinatorNextOpCursor: string | undefined;
	let coordinatorEvents: readonly CoordinatorEvent[] = [];
	let coordinatorLastSeq = 0;
	let coordinatorCursorGap = false;
	let coordinatorBatchEvents: readonly CoordinatorEvent[] = [];
	let coordinatorBatchLastSeq = 0;
	let coordinatorBatchCursorGap = false;
	let coordinatorLoadingMoreOps = false;
	let coordinatorUnavailableMessage: string | undefined;
	const coordinatorArchIdByLocalId = new Map<string, string>();
	let coordinatorPollTimer: ReturnType<typeof setTimeout> | undefined;
	let coordinatorPollGeneration = 0;
	let coordinatorViewRefresh: ReturnType<typeof setTimeout> | undefined;

	function deployCenterState(): DeploymentCenterState {
		const graph = provider.getGraph();
		const effectiveVerification = deployReviewed?.targetVerification ?? deployReviewed?.plan.targetVerification ?? deployTargetInventory?.targetSummary;
		const effectiveState = deployReviewed?.stateSummary ?? deployReviewed?.plan.stateSummary ?? deployTargetInventory?.stateSummary;
		const linkedAccountsDisabled = !workspace.getConfiguration('cloudforge').get<boolean>('plan.useLinkedCloudAccounts', true);
		const checks = readinessChecks({
			...(graph ? { architectureName: currentArchitectureName } : {}),
			saveInFlight: graph ? canvas.hasSaveInFlight(graph) : false,
			canvasUnsaved: graph ? canvas.hasUnsavedChangesFor(graph) : false,
			editorsUnsaved: graph ? !!dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl') : false,
			linkedAccounts: deployAccounts.linked,
			unlinkedClouds: deployAccounts.unlinked,
			...(effectiveVerification ? { targetSummary: effectiveVerification } : {}),
			...(effectiveState ? { stateSummary: effectiveState } : {}),
			...(deployTargetInventory ? { inputConflicts: deployTargetInventory.review.conflicts, inputMissing: deployTargetInventory.review.missing } : {}),
			linkedAccountsDisabled,
		});
		const selectedVarFile = graph ? selectedVarFileByArch.get(graph.architectureId) : undefined;
		const varFiles = deployTargetInventory?.files.map(item => ({ file: item.file, autoLoaded: item.autoLoaded }));
		const inputSummary = deployReviewed?.inputSummary ?? deployReviewed?.plan.inputSummary ?? (deployTargetInventory
			? {
				environment: (effectiveState?.workspace && effectiveState.workspace !== 'unresolved' ? effectiveState.workspace : undefined) ?? deployTargetInventory.environment,
				...(selectedVarFile ? { selectedFile: selectedVarFile } : {}),
				autoFiles: deployTargetInventory.files.filter(f => f.autoLoaded).map(f => f.file),
			}
			: undefined);
		return {
			phase: deployPhase,
			...(graph ? { architectureId: graph.architectureId } : {}),
			checks,
			...(deployReviewed ? { reviewed: deployReviewed } : {}),
			...(deployProgress ? { progress: deployProgress } : {}),
			...(deployFinished ? { finished: deployFinished } : {}),
			history: deployRuns,
			...(deployNotice ? { notice: deployNotice } : {}),
			...(effectiveVerification ? { targetVerification: effectiveVerification } : {}),
			...(effectiveState ? { stateSummary: effectiveState } : {}),
			...(engineLabelFor(graph?.architectureId) ? { engineLabel: engineLabelFor(graph?.architectureId) } : {}),
			...(inputSummary ? { inputSummary } : {}),
			...(varFiles ? { varFiles } : {}),
			...(deployTargetInventory?.environments !== undefined ? { environments: deployTargetInventory.environments } : {}),
			...(selectedVarFile ? { selectedVarFile } : {}),
			...(deployFocusRowId ? { focusRowId: deployFocusRowId } : {}),
			coordinator: {
				runs: coordinatorRuns,
				...(coordinatorBatches.length ? { batches: coordinatorBatches } : {}),
				...(coordinatorSelectedRun ? { selectedRun: coordinatorSelectedRun } : {}),
				...(coordinatorSelectedBatch ? { selectedBatch: coordinatorSelectedBatch } : {}),
				...(coordinatorBatchEvents.length ? { selectedBatchEvents: coordinatorBatchEvents } : {}),
				...(coordinatorBatchCursorGap ? { selectedBatchCursorGap: true } : {}),
				...(() => {
					const localArchs = (projectControllerRef.current?.current?.architectures ?? [])
						.filter(item => item.source === 'local');
					if (!localArchs.length) {
						return {};
					}
					return {
						batchArchitectures: localArchs.map(item => {
							const mappedArchId = coordinatorArchIdByLocalId.get(item.architectureId) ?? item.architectureId;
							const activeRun = coordinatorRuns.find(run => isCoordinatorRunActive(run.status) && (run.architectureId === mappedArchId || run.architectureId === item.architectureId));
							return {
								architectureId: item.architectureId,
								displayName: item.displayName,
								...(activeRun ? { activeRunId: activeRun.runId } : {}),
							};
						}),
					};
				})(),
				operations: coordinatorOperations,
				...(coordinatorNextOpCursor ? { nextOperationCursor: coordinatorNextOpCursor } : {}),
				events: coordinatorEvents,
				...(graph ? { currentSourceRevision: graph.sourceRevision } : {}),
				...(graph && coordinatorArchIdByLocalId.has(graph.architectureId)
					? { currentCoordinatorArchitectureId: coordinatorArchIdByLocalId.get(graph.architectureId) }
					: {}),
				...(coordinatorUnavailableMessage ? { unavailableMessage: coordinatorUnavailableMessage } : {}),
				...(coordinatorCursorGap ? { cursorGap: true } : {}),
				...(coordinatorLoadingMoreOps ? { loadingMoreOps: true } : {}),
			},
			now: Date.now(),
			...(deployReviewed && deployPhase === 'planned' ? (() => { const cost = reviewedCost(); return { acknowledged: [...acknowledged()], impact: reviewedImpact(), ...(cost ? { cost } : {}) }; })() : {}),
		};
	}

	let deployCenterRefresh: ReturnType<typeof setTimeout> | undefined;
	function refreshDeployCenter(): void {
		if (deployCenterRefresh) { clearTimeout(deployCenterRefresh); }
		deployCenterRefresh = setTimeout(() => { deployCenterRefresh = undefined; deploymentCenter.update(deployCenterState()); deployPlanPanel.update(planGraphPage()); }, 150);
	}

	/** Updates only the Deployment Center webview for coordinator updates (never triggers cloud scans or canvas relayout). */
	function refreshCoordinatorView(): void {
		if (coordinatorViewRefresh) { clearTimeout(coordinatorViewRefresh); }
		coordinatorViewRefresh = setTimeout(() => {
			coordinatorViewRefresh = undefined;
			deploymentCenter.update(deployCenterState());
		}, 80);
	}

	function stopCoordinatorPolling(): void {
		coordinatorPollGeneration++;
		if (coordinatorPollTimer) {
			clearTimeout(coordinatorPollTimer);
			coordinatorPollTimer = undefined;
		}
	}

	function upsertCoordinatorRunSummary(run: CoordinatorRunSnapshot): void {
		const existing = coordinatorRuns.find(item => item.runId === run.runId);
		const updated: CoordinatorRunSummary = {
			type: 'run',
			runId: run.runId,
			architectureId: run.architectureId,
			displayName: run.displayName,
			status: run.status,
			sourceRevision: run.sourceRevision,
			target: run.target,
			createdAt: run.createdAt ?? existing?.createdAt ?? new Date().toISOString(),
			updatedAt: run.updatedAt ?? new Date().toISOString(),
		};
		coordinatorRuns = [updated, ...coordinatorRuns.filter(item => item.runId !== run.runId)];
	}

	function upsertCoordinatorBatchSummary(batch: CoordinatorBatchSnapshot): void {
		const existing = coordinatorBatches.find(item => item.batchId === batch.batchId);
		const existingByRunId = new Map((existing?.children ?? []).map(child => [child.runId, child]));
		const updated: CoordinatorBatchSummary = {
			type: 'batch',
			batchId: batch.batchId,
			status: batch.status,
			createdAt: batch.createdAt ?? existing?.createdAt ?? new Date().toISOString(),
			updatedAt: batch.updatedAt ?? new Date().toISOString(),
			children: batch.children.map(child => {
				const prev = existingByRunId.get(child.runId);
				return {
					childKey: child.childKey,
					runId: child.runId,
					architectureId: child.architectureId ?? prev?.architectureId ?? child.childKey,
					displayName: child.displayName ?? prev?.displayName ?? child.childKey,
					status: child.status,
				};
			}),
		};
		coordinatorBatches = [updated, ...coordinatorBatches.filter(item => item.batchId !== batch.batchId)];
	}

	function coordinatorErrorMessage(code: string): string {
		switch (code) {
			case 'IDEMPOTENCY_CONFLICT': return l10n.t('This deployment request key was already used with different inputs.');
			case 'PLAN_MISMATCH': return l10n.t('The deployment plan changed and must be reviewed again before approving.');
			case 'DEPLOYMENT_UNSAFE': return l10n.t('CloudForge blocked this shared deployment because its targets or state could not be verified safely.');
			case 'STALE_SOURCE': return l10n.t('The Terraform files changed on disk. Reload the architecture and start a new shared run.');
			case 'SCOPE_DENIED': return l10n.t('Shared runs are available only for active project architectures in this window.');
			case 'INVALID_STATE': return l10n.t('This shared deployment action is not valid in the run\'s current state.');
			case 'SERVICE_UNAVAILABLE': return l10n.t('The shared deployment coordinator is currently unavailable.');
			case 'CANCELLED': return l10n.t('Cancelled. Nothing was changed.');
			default: return l10n.t('The CloudForge deployment coordinator could not complete the request.');
		}
	}

	async function promptSaveDirtyArchitectureBuffers(graph: ArchitectureGraph): Promise<{ readonly ok: boolean; readonly savedAny: boolean }> {
		const rootFsPath = resolveActiveArchitectureRoot(graph);
		const normalizedRoot = rootFsPath ? rootFsPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/' : undefined;
		const workspaceRoots = (workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/');
		const isDeploymentInputFile = (filePath: string): boolean => {
			const normalized = filePath.replace(/\\/g, '/').toLowerCase();
			return /\.(tf|tofu|tfvars)(\.json)?$/i.test(normalized) || /(?:^|\/)\.terraform\.lock\.hcl$/i.test(normalized);
		};
		const dirtyDocs = workspace.textDocuments.filter(doc => {
			if (!doc.isDirty || doc.uri.scheme !== 'file') {
				return false;
			}
			const normalized = doc.uri.fsPath.replace(/\\/g, '/').toLowerCase();
			if (normalizedRoot && normalized.startsWith(normalizedRoot)) {
				return true;
			}
			return isDeploymentInputFile(doc.uri.fsPath) && workspaceRoots.some(root => normalized.startsWith(root));
		});
		if (!dirtyDocs.length) {
			return { ok: true, savedAny: false };
		}
		const saveLabel = l10n.t('Save & Continue');
		const fileLabels = dirtyDocs.slice(0, 8).map(doc => {
			const normalized = doc.uri.fsPath.replace(/\\/g, '/');
			return normalized.slice(normalized.lastIndexOf('/') + 1) || 'file';
		});
		const extra = dirtyDocs.length > fileLabels.length ? l10n.t(' (+{0} more)', dirtyDocs.length - fileLabels.length) : '';
		const picked = await window.showWarningMessage(
			l10n.t('Save unsaved Terraform files before starting a shared deployment run?'),
			{
				modal: true,
				detail: l10n.t('CloudForge captures only saved files on disk. Unsaved files: {0}{1}.', fileLabels.join(', '), extra),
			},
			saveLabel,
		);
		if (picked !== saveLabel) {
			return { ok: false, savedAny: false };
		}
		for (const doc of dirtyDocs) {
			const saved = await doc.save();
			if (!saved) {
				return { ok: false, savedAny: false };
			}
		}
		return { ok: true, savedAny: true };
	}

	async function buildCoordinatorCloudProviders(workspaceId: string, targetSummary?: TargetVerification): Promise<CoordinatorCloudProviderRef[]> {
		if (targetSummary?.status === 'localOnly') {
			return [];
		}
		const out: CoordinatorCloudProviderRef[] = [];
		const seen = new Set<string>();
		const aliasRe = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
		const pushProvider = (provider: CoordinatorCloudProvider, alias?: string) => {
			const validAlias = alias && aliasRe.test(alias) ? alias : undefined;
			const key = `${provider}:${validAlias ?? ''}`;
			if (seen.has(key) || out.length >= 99) {
				return;
			}
			seen.add(key);
			out.push(validAlias ? { provider, alias: validAlias } : { provider });
		};
		const cloudDests = (targetSummary?.destinations ?? []).filter(
			dest => (dest.provider === 'azure' || dest.provider === 'aws' || dest.provider === 'google') && dest.status === 'verified',
		);
		if (cloudDests.length) {
			for (const dest of cloudDests) {
				pushProvider(dest.provider as CoordinatorCloudProvider, dest.alias);
			}
			return out;
		}
		const fallback = await linkedPlanProviders(workspaceId, targetSummary);
		for (const provider of fallback) {
			pushProvider(provider);
		}
		return out;
	}

	async function refreshCoordinatorRuns(): Promise<void> {
		const res = await callService<unknown>('coordinatorListRuns', { limit: 50 });
		if (!res.ok) {
			if (res.error.code === 'SERVICE_UNAVAILABLE') {
				coordinatorUnavailableMessage = l10n.t('Shared deployment coordinator is unavailable.');
			} else {
				coordinatorUnavailableMessage = coordinatorErrorMessage(res.error.code);
			}
			refreshCoordinatorView();
			return;
		}
		const parsed = parseCoordinatorListRuns(res.value);
		if (!parsed) {
			coordinatorUnavailableMessage = l10n.t('The deployment coordinator returned an invalid runs list.');
			refreshCoordinatorView();
			return;
		}
		coordinatorUnavailableMessage = undefined;
		coordinatorRuns = parsed.entries.filter((entry): entry is CoordinatorRunSummary => entry.type === 'run');
		coordinatorBatches = parsed.entries.filter((entry): entry is CoordinatorBatchSummary => entry.type === 'batch');
		refreshCoordinatorView();
	}

	function scheduleCoordinatorPoll(runId: string, gen: number): void {
		if (coordinatorPollTimer) {
			clearTimeout(coordinatorPollTimer);
		}
		coordinatorPollTimer = setTimeout(() => {
			coordinatorPollTimer = undefined;
			void pollSelectedCoordinatorRun(runId, gen);
		}, 2000);
	}

	async function refreshSelectedCoordinatorOperations(runId: string, gen: number): Promise<void> {
		const res = await callService<unknown>('coordinatorGetRun', { runId, operationLimit: 100 });
		if (gen !== coordinatorPollGeneration || coordinatorSelectedRun?.runId !== runId || !res.ok) {
			return;
		}
		const fetched = parseCoordinatorGetRun(res.value);
		if (!fetched) {
			return;
		}
		if (!isCoordinatorRunTerminal(coordinatorSelectedRun.status)) {
			coordinatorSelectedRun = fetched.run;
		}
		coordinatorOperations = fetched.operations;
		coordinatorNextOpCursor = fetched.nextOperationCursor;
		upsertCoordinatorRunSummary(coordinatorSelectedRun);
		refreshCoordinatorView();
	}

	async function pollSelectedCoordinatorRun(runId: string, gen: number): Promise<void> {
		if (gen !== coordinatorPollGeneration || coordinatorSelectedRun?.runId !== runId || !isCoordinatorRunActive(coordinatorSelectedRun.status)) {
			return;
		}
		const res = await callService<unknown>('coordinatorPollRun', {
			runId,
			afterSeq: coordinatorLastSeq,
			maxEvents: 100,
		});
		if (gen !== coordinatorPollGeneration || coordinatorSelectedRun?.runId !== runId) {
			return;
		}
		if (!res.ok) {
			if (res.error.code === 'SERVICE_UNAVAILABLE') {
				coordinatorUnavailableMessage = l10n.t('Shared deployment coordinator is unavailable.');
			}
			stopCoordinatorPolling();
			refreshCoordinatorView();
			return;
		}
		const polled = parseCoordinatorPollRun(res.value);
		if (!polled) {
			stopCoordinatorPolling();
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid poll update.') };
			refreshCoordinatorView();
			return;
		}
		const prevStatus = coordinatorSelectedRun.status;
		const prevPlanDigest = coordinatorSelectedRun.plan?.planDigest;
		const reconciled = reconcileCoordinatorPoll({
			run: coordinatorSelectedRun,
			operations: coordinatorOperations,
			events: coordinatorEvents,
			lastSeq: coordinatorLastSeq,
			cursorGap: coordinatorCursorGap,
		}, polled);
		coordinatorSelectedRun = reconciled.run;
		coordinatorOperations = reconciled.operations;
		coordinatorEvents = reconciled.events;
		coordinatorLastSeq = reconciled.lastSeq;
		coordinatorCursorGap = reconciled.cursorGap === true;
		upsertCoordinatorRunSummary(reconciled.run);
		refreshCoordinatorView();

		const enteredApproval = reconciled.run.status === 'awaitingApproval'
			&& (prevStatus !== 'awaitingApproval' || reconciled.run.plan?.planDigest !== prevPlanDigest || coordinatorOperations.length === 0);
		if (enteredApproval || polled.cursorGap) {
			await refreshSelectedCoordinatorOperations(runId, gen);
			if (gen !== coordinatorPollGeneration || coordinatorSelectedRun?.runId !== runId) {
				return;
			}
		}

		if (isCoordinatorRunTerminal(coordinatorSelectedRun.status)) {
			stopCoordinatorPolling();
			return;
		}
		scheduleCoordinatorPoll(runId, gen);
	}

	async function selectCoordinatorRun(runId: string): Promise<void> {
		stopCoordinatorPolling();
		const res = await callService<unknown>('coordinatorGetRun', { runId, operationLimit: 100 });
		if (!res.ok) {
			deployNotice = { tone: 'error', text: coordinatorErrorMessage(res.error.code) };
			refreshCoordinatorView();
			return;
		}
		const fetched = parseCoordinatorGetRun(res.value);
		if (!fetched) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid run snapshot.') };
			refreshCoordinatorView();
			return;
		}
		coordinatorUnavailableMessage = undefined;
		coordinatorSelectedBatch = undefined;
		coordinatorBatchEvents = [];
		coordinatorBatchLastSeq = 0;
		coordinatorBatchCursorGap = false;
		coordinatorSelectedRun = fetched.run;
		coordinatorOperations = fetched.operations;
		coordinatorNextOpCursor = fetched.nextOperationCursor;
		coordinatorEvents = [];
		coordinatorLastSeq = 0;
		coordinatorCursorGap = false;
		coordinatorLoadingMoreOps = false;
		upsertCoordinatorRunSummary(fetched.run);
		refreshCoordinatorView();
		if (isCoordinatorRunActive(fetched.run.status)) {
			const gen = ++coordinatorPollGeneration;
			scheduleCoordinatorPoll(runId, gen);
		}
	}

	async function loadMoreCoordinatorOperations(runId: string, cursor: string): Promise<void> {
		if (coordinatorLoadingMoreOps || coordinatorSelectedRun?.runId !== runId) {
			return;
		}
		coordinatorLoadingMoreOps = true;
		refreshCoordinatorView();
		const res = await callService<unknown>('coordinatorGetRun', {
			runId,
			operationCursor: cursor,
			operationLimit: 100,
		});
		coordinatorLoadingMoreOps = false;
		if (coordinatorSelectedRun?.runId !== runId) {
			refreshCoordinatorView();
			return;
		}
		if (!res.ok) {
			deployNotice = { tone: 'error', text: coordinatorErrorMessage(res.error.code) };
			refreshCoordinatorView();
			return;
		}
		const fetched = parseCoordinatorGetRun(res.value);
		if (!fetched) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid operations page.') };
			refreshCoordinatorView();
			return;
		}
		if (!isCoordinatorRunTerminal(coordinatorSelectedRun.status)) {
			coordinatorSelectedRun = fetched.run;
		}
		const existingRefs = new Set(coordinatorOperations.map(op => op.resourceRef));
		coordinatorOperations = [
			...coordinatorOperations,
			...fetched.operations.filter(op => !existingRefs.has(op.resourceRef)),
		];
		coordinatorNextOpCursor = fetched.nextOperationCursor;
		upsertCoordinatorRunSummary(coordinatorSelectedRun);
		refreshCoordinatorView();
	}

	async function startSharedDeploymentRun(graph: ArchitectureGraph): Promise<void> {
		if (canvas.hasSaveInFlight(graph)) {
			deployNotice = { tone: 'warn', text: l10n.t('Wait for the Studio save to finish before starting a shared run.') };
			refreshCoordinatorView();
			return;
		}
		if (canvas.hasUnsavedChangesFor(graph)) {
			deployNotice = { tone: 'warn', text: l10n.t('Save Studio canvas changes to Terraform before starting a shared run.') };
			refreshCoordinatorView();
			return;
		}
		const savedBuffers = await promptSaveDirtyArchitectureBuffers(graph);
		if (!savedBuffers.ok) {
			return;
		}
		let activeGraph = graph;
		if (savedBuffers.savedAny) {
			const refreshed = await readArchitecture(graph.workspaceId, graph.architectureId);
			if (!refreshed) {
				return;
			}
			activeGraph = refreshed;
		}
		const selectedVarFile = selectedVarFileByArch.get(activeGraph.architectureId);
		const runInventory = await readDecidedInventory(activeGraph, selectedVarFile);
		if (runInventory === 'stopped') {
			return;
		}
		const effectiveState = runInventory?.stateSummary;
		const effectiveVerification = runInventory?.targetSummary;
		const terraformWorkspace = (effectiveState?.workspace && effectiveState.workspace !== 'unresolved' ? effectiveState.workspace : undefined) ?? 'default';
		const variableFiles = selectedVarFile ? [selectedVarFile] : [];
		const cloudProviders = await buildCoordinatorCloudProviders(activeGraph.workspaceId, effectiveVerification);
		const engine = effectiveEngine(engineChoiceFor(activeGraph.architectureId), detectedEngineLabel?.startsWith('OpenTofu')
			? 'openTofu'
			: detectedEngineLabel?.startsWith('Terraform')
				? 'terraform'
				: undefined);

		const res = await callService<unknown>('coordinatorStartRun', {
			workspaceId: activeGraph.workspaceId,
			architectureId: activeGraph.architectureId,
			requestKey: createCoordinatorRequestKey(),
			expectedSourceRevision: activeGraph.sourceRevision,
			...(engine ? { engine } : {}),
			target: {
				terraformWorkspace,
				variableFiles,
				cloudProviders,
			},
		});
		if (!res.ok) {
			const text = coordinatorErrorMessage(res.error.code);
			deployNotice = { tone: res.error.code === 'STALE_SOURCE' ? 'warn' : 'error', text };
			refreshCoordinatorView();
			if (res.error.code === 'STALE_SOURCE') {
				await warnAfterStaleReload(activeGraph);
			} else {
				void window.showErrorMessage(text);
			}
			return;
		}
		const started = parseCoordinatorStartRun(res.value);
		if (!started) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid run response.') };
			refreshCoordinatorView();
			return;
		}
		coordinatorArchIdByLocalId.set(activeGraph.architectureId, started.run.architectureId);
		coordinatorUnavailableMessage = undefined;
		upsertCoordinatorRunSummary(started.run);
		deployNotice = started.reusedActive
			? { tone: 'info', text: l10n.t('Opened the active shared run already in progress for this architecture.') }
			: { tone: 'info', text: l10n.t('Shared deployment run started.') };
		await selectCoordinatorRun(started.runId);
		void refreshCoordinatorRuns();
	}

	async function approveSharedDeploymentRun(runId: string, planDigest: string): Promise<void> {
		const res = await callService<unknown>('coordinatorApprovePlan', { runId, planDigest });
		if (!res.ok) {
			if (res.error.code === 'CANCELLED') {
				deployNotice = { tone: 'info', text: l10n.t('Approval cancelled. Nothing was changed.') };
				refreshCoordinatorView();
				return;
			}
			const text = coordinatorErrorMessage(res.error.code);
			deployNotice = { tone: res.error.code === 'PLAN_MISMATCH' ? 'warn' : 'error', text };
			refreshCoordinatorView();
			if (res.error.code === 'PLAN_MISMATCH') {
				void selectCoordinatorRun(runId);
			} else {
				void window.showErrorMessage(text);
			}
			return;
		}
		const parsed = parseCoordinatorRunEnvelope(res.value);
		if (!parsed) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid approval response.') };
			refreshCoordinatorView();
			return;
		}
		coordinatorSelectedRun = parsed.run;
		upsertCoordinatorRunSummary(parsed.run);
		deployNotice = { tone: 'info', text: l10n.t('Plan approved. Shared apply is now running.') };
		refreshCoordinatorView();
		if (isCoordinatorRunActive(parsed.run.status)) {
			const gen = ++coordinatorPollGeneration;
			scheduleCoordinatorPoll(parsed.run.runId, gen);
		} else {
			stopCoordinatorPolling();
		}
	}

	async function cancelSharedDeploymentRun(runId: string): Promise<void> {
		const cancelLabel = l10n.t('Cancel Run');
		const picked = await window.showWarningMessage(
			l10n.t('Cancel this shared deployment run?'),
			{
				modal: true,
				detail: l10n.t('Cancellation asks the worker to stop, but does not roll back already-applied resources.'),
			},
			cancelLabel,
		);
		if (picked !== cancelLabel) {
			return;
		}
		const res = await callService<unknown>('coordinatorCancelRun', { runId });
		if (!res.ok) {
			const text = coordinatorErrorMessage(res.error.code);
			deployNotice = { tone: 'error', text };
			refreshCoordinatorView();
			void window.showErrorMessage(text);
			return;
		}
		const parsed = parseCoordinatorRunEnvelope(res.value);
		if (!parsed) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid cancellation response.') };
			refreshCoordinatorView();
			return;
		}
		if (!coordinatorSelectedRun || coordinatorSelectedRun.runId !== runId || !isCoordinatorRunTerminal(coordinatorSelectedRun.status)) {
			coordinatorSelectedRun = parsed.run;
		}
		upsertCoordinatorRunSummary(coordinatorSelectedRun);
		deployNotice = { tone: 'warn', text: l10n.t('Cancellation requested. Cancellation does not roll back already-applied resources.') };
		refreshCoordinatorView();
		if (isCoordinatorRunTerminal(coordinatorSelectedRun.status)) {
			stopCoordinatorPolling();
		}
	}

	function makeBatchChildKey(displayName: string, used: Set<string>): string {
		let base = displayName.replace(/[^A-Za-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
		if (!base || base === '.' || base === '..') {
			base = 'architecture';
		}
		let candidate = base;
		let suffix = 2;
		while (used.has(candidate)) {
			candidate = `${base.slice(0, 48)}-${suffix++}`;
		}
		used.add(candidate);
		return candidate;
	}

	async function promptSaveDirtyBatchBuffers(
		projectFolder: Uri | undefined,
		selectedArchs: readonly { readonly architectureId: string; readonly displayName: string }[],
	): Promise<{ readonly ok: boolean; readonly savedAny: boolean }> {
		const archRoots = projectFolder
			? selectedArchs
				.filter(arch => isPathComponent(arch.displayName))
				.map(arch => Uri.joinPath(projectFolder, 'architectures', arch.displayName).fsPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/')
			: [];
		const workspaceRoots = (workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/');
		const isDeploymentInputFile = (filePath: string): boolean => {
			const normalized = filePath.replace(/\\/g, '/').toLowerCase();
			return /\.(tf|tofu|tfvars)(\.json)?$/i.test(normalized) || /(?:^|\/)\.terraform\.lock\.hcl$/i.test(normalized);
		};
		const dirtyDocs = workspace.textDocuments.filter(doc => {
			if (!doc.isDirty || doc.uri.scheme !== 'file') {
				return false;
			}
			const normalized = doc.uri.fsPath.replace(/\\/g, '/').toLowerCase();
			if (archRoots.some(root => normalized.startsWith(root))) {
				return true;
			}
			return isDeploymentInputFile(doc.uri.fsPath) && workspaceRoots.some(root => normalized.startsWith(root));
		});
		if (!dirtyDocs.length) {
			return { ok: true, savedAny: false };
		}
		const saveLabel = l10n.t('Save & Continue');
		const fileLabels = dirtyDocs.slice(0, 8).map(doc => {
			const normalized = doc.uri.fsPath.replace(/\\/g, '/');
			return normalized.slice(normalized.lastIndexOf('/') + 1) || 'file';
		});
		const extra = dirtyDocs.length > fileLabels.length ? l10n.t(' (+{0} more)', dirtyDocs.length - fileLabels.length) : '';
		const picked = await window.showWarningMessage(
			l10n.t('Save unsaved Terraform files before starting a shared deployment batch?'),
			{
				modal: true,
				detail: l10n.t('CloudForge captures only saved files on disk. Unsaved files: {0}{1}.', fileLabels.join(', '), extra),
			},
			saveLabel,
		);
		if (picked !== saveLabel) {
			return { ok: false, savedAny: false };
		}
		for (const doc of dirtyDocs) {
			const saved = await doc.save();
			if (!saved) {
				return { ok: false, savedAny: false };
			}
		}
		return { ok: true, savedAny: true };
	}

	function scheduleCoordinatorBatchPoll(batchId: string, gen: number): void {
		if (coordinatorPollTimer) {
			clearTimeout(coordinatorPollTimer);
		}
		coordinatorPollTimer = setTimeout(() => {
			coordinatorPollTimer = undefined;
			void pollSelectedCoordinatorBatch(batchId, gen);
		}, 2000);
	}

	async function pollSelectedCoordinatorBatch(batchId: string, gen: number): Promise<void> {
		if (gen !== coordinatorPollGeneration || coordinatorSelectedBatch?.batchId !== batchId || !isCoordinatorBatchActive(coordinatorSelectedBatch.status)) {
			return;
		}
		const res = await callService<unknown>('coordinatorPollRun', {
			batchId,
			afterSeq: coordinatorBatchLastSeq,
			maxEvents: 100,
		});
		if (gen !== coordinatorPollGeneration || coordinatorSelectedBatch?.batchId !== batchId) {
			return;
		}
		if (!res.ok) {
			if (res.error.code === 'SERVICE_UNAVAILABLE') {
				coordinatorUnavailableMessage = l10n.t('Shared deployment coordinator is unavailable.');
			}
			stopCoordinatorPolling();
			refreshCoordinatorView();
			return;
		}
		const polled = parseCoordinatorPollBatch(res.value);
		if (!polled) {
			stopCoordinatorPolling();
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid batch poll update.') };
			refreshCoordinatorView();
			return;
		}
		const reconciled = reconcileCoordinatorBatchPoll({
			batch: coordinatorSelectedBatch,
			events: coordinatorBatchEvents,
			lastSeq: coordinatorBatchLastSeq,
			cursorGap: coordinatorBatchCursorGap,
		}, polled);
		coordinatorSelectedBatch = reconciled.batch;
		coordinatorBatchEvents = reconciled.events;
		coordinatorBatchLastSeq = reconciled.lastSeq;
		coordinatorBatchCursorGap = reconciled.cursorGap === true;
		upsertCoordinatorBatchSummary(reconciled.batch);
		refreshCoordinatorView();

		if (polled.cursorGap && !polled.snapshot) {
			const refreshRes = await callService<unknown>('coordinatorGetRun', { batchId });
			if (gen !== coordinatorPollGeneration || coordinatorSelectedBatch?.batchId !== batchId) {
				return;
			}
			const fetched = refreshRes.ok ? parseCoordinatorBatchEnvelope(refreshRes.value) : undefined;
			if (fetched && !isCoordinatorBatchTerminal(coordinatorSelectedBatch.status)) {
				coordinatorSelectedBatch = fetched.batch;
				upsertCoordinatorBatchSummary(fetched.batch);
				refreshCoordinatorView();
			}
		}

		if (isCoordinatorBatchTerminal(coordinatorSelectedBatch.status)) {
			stopCoordinatorPolling();
			void refreshCoordinatorRuns();
			return;
		}
		scheduleCoordinatorBatchPoll(batchId, gen);
	}

	async function selectCoordinatorBatch(batchId: string): Promise<void> {
		stopCoordinatorPolling();
		const res = await callService<unknown>('coordinatorGetRun', { batchId });
		if (!res.ok) {
			deployNotice = { tone: 'error', text: coordinatorErrorMessage(res.error.code) };
			refreshCoordinatorView();
			return;
		}
		const fetched = parseCoordinatorBatchEnvelope(res.value);
		if (!fetched) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid batch snapshot.') };
			refreshCoordinatorView();
			return;
		}
		coordinatorUnavailableMessage = undefined;
		coordinatorSelectedRun = undefined;
		coordinatorOperations = [];
		coordinatorNextOpCursor = undefined;
		coordinatorEvents = [];
		coordinatorLastSeq = 0;
		coordinatorCursorGap = false;
		coordinatorLoadingMoreOps = false;
		coordinatorSelectedBatch = fetched.batch;
		coordinatorBatchEvents = [];
		coordinatorBatchLastSeq = 0;
		coordinatorBatchCursorGap = false;
		upsertCoordinatorBatchSummary(fetched.batch);
		refreshCoordinatorView();
		if (isCoordinatorBatchActive(fetched.batch.status)) {
			const gen = ++coordinatorPollGeneration;
			scheduleCoordinatorBatchPoll(batchId, gen);
		}
	}

	async function startSharedDeploymentBatch(selection: readonly { readonly architectureId: string; readonly dependsOn?: string }[]): Promise<void> {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		if (!project) {
			deployNotice = { tone: 'warn', text: l10n.t('Open a CloudForge project before starting an architecture batch.') };
			refreshCoordinatorView();
			return;
		}
		const localById = new Map(project.architectures.filter(item => item.source === 'local').map(item => [item.architectureId, item]));
		const selectedArchs = selection.map(item => localById.get(item.architectureId)).filter((item): item is NonNullable<typeof item> => !!item);
		if (selectedArchs.length !== selection.length) {
			deployNotice = { tone: 'warn', text: l10n.t('Shared batches can include only local project architectures.') };
			refreshCoordinatorView();
			return;
		}
		const activeGraph = provider.getGraph();
		if (activeGraph && selectedArchs.some(arch => arch.architectureId === activeGraph.architectureId)) {
			if (canvas.hasSaveInFlight(activeGraph)) {
				deployNotice = { tone: 'warn', text: l10n.t('Wait for the Studio save to finish before starting a shared batch.') };
				refreshCoordinatorView();
				return;
			}
			if (canvas.hasUnsavedChangesFor(activeGraph)) {
				deployNotice = { tone: 'warn', text: l10n.t('Save Studio canvas changes to Terraform before starting a shared batch.') };
				refreshCoordinatorView();
				return;
			}
		}
		const savedBuffers = await promptSaveDirtyBatchBuffers(controller?.projectFolder(), selectedArchs);
		if (!savedBuffers.ok) {
			return;
		}

		const engine = detectedEngineLabel?.startsWith('OpenTofu')
			? 'openTofu'
			: detectedEngineLabel?.startsWith('Terraform')
				? 'terraform'
				: undefined;
		const usedKeys = new Set<string>();
		const keyByArchId = new Map<string, string>();
		const children: {
			readonly childKey: string;
			readonly workspaceId: string;
			readonly architectureId: string;
			readonly expectedSourceRevision: string;
			readonly engine?: 'terraform' | 'openTofu';
			readonly target: {
				readonly terraformWorkspace: string;
				readonly variableFiles: readonly string[];
				readonly cloudProviders: readonly CoordinatorCloudProviderRef[];
			};
		}[] = [];

		for (const item of selection) {
			const arch = localById.get(item.architectureId)!;
			const archGraph = await readArchitecture(project.workspaceId, item.architectureId);
			if (!archGraph) {
				deployNotice = { tone: 'error', text: l10n.t('Could not read architecture {0} before starting the batch.', arch.displayName) };
				refreshCoordinatorView();
				return;
			}
			const selectedVarFile = selectedVarFileByArch.get(item.architectureId);
			const archInventory = await readDecidedInventory({ workspaceId: project.workspaceId, architectureId: item.architectureId, sourceRevision: archGraph.sourceRevision }, selectedVarFile);
			if (archInventory === 'stopped') {
				return;
			}
			const terraformWorkspace = (archInventory?.stateSummary?.workspace && archInventory.stateSummary.workspace !== 'unresolved'
				? archInventory.stateSummary.workspace
				: undefined) ?? 'default';
			const variableFiles = selectedVarFile ? [selectedVarFile] : [];
			const cloudProviders = await buildCoordinatorCloudProviders(project.workspaceId, archInventory?.targetSummary);
			const childKey = makeBatchChildKey(arch.displayName, usedKeys);
			keyByArchId.set(item.architectureId, childKey);
			children.push({
				childKey,
				workspaceId: project.workspaceId,
				architectureId: item.architectureId,
				expectedSourceRevision: archGraph.sourceRevision,
				...(effectiveEngine(engineChoiceFor(item.architectureId), engine) ? { engine: effectiveEngine(engineChoiceFor(item.architectureId), engine) } : {}),
				target: {
					terraformWorkspace,
					variableFiles,
					cloudProviders,
				},
			});
		}

		const dependencies: { readonly childKey: string; readonly dependsOn: string }[] = [];
		for (const item of selection) {
			if (!item.dependsOn) {
				continue;
			}
			const childKey = keyByArchId.get(item.architectureId);
			const depKey = keyByArchId.get(item.dependsOn);
			if (!childKey || !depKey || childKey === depKey) {
				deployNotice = { tone: 'error', text: l10n.t('Invalid batch dependency selection.') };
				refreshCoordinatorView();
				return;
			}
			dependencies.push({ childKey, dependsOn: depKey });
		}

		const res = await callService<unknown>('coordinatorStartBatch', {
			requestKey: createCoordinatorRequestKey(),
			children,
			dependencies,
		});
		if (!res.ok) {
			const text = coordinatorErrorMessage(res.error.code);
			deployNotice = { tone: res.error.code === 'STALE_SOURCE' ? 'warn' : 'error', text };
			refreshCoordinatorView();
			void window.showErrorMessage(text);
			return;
		}
		const started = parseCoordinatorStartBatch(res.value);
		if (!started) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid batch response.') };
			refreshCoordinatorView();
			return;
		}
		coordinatorUnavailableMessage = undefined;
		deployNotice = { tone: 'info', text: l10n.t('Shared deployment batch started. Review and approve each child run individually.') };
		await selectCoordinatorBatch(started.batchId);
		void refreshCoordinatorRuns();
	}

	async function cancelSharedDeploymentBatch(batchId: string): Promise<void> {
		const cancelLabel = l10n.t('Cancel Batch');
		const picked = await window.showWarningMessage(
			l10n.t('Cancel this shared deployment batch?'),
			{
				modal: true,
				detail: l10n.t('Cancellation prevents queued children from starting and asks active workers to stop, but does not roll back already-applied resources.'),
			},
			cancelLabel,
		);
		if (picked !== cancelLabel) {
			return;
		}
		const res = await callService<unknown>('coordinatorCancelRun', { batchId });
		if (!res.ok) {
			const text = coordinatorErrorMessage(res.error.code);
			deployNotice = { tone: 'error', text };
			refreshCoordinatorView();
			void window.showErrorMessage(text);
			return;
		}
		const parsed = parseCoordinatorBatchEnvelope(res.value);
		if (!parsed) {
			deployNotice = { tone: 'error', text: l10n.t('The deployment coordinator returned an invalid batch cancellation response.') };
			refreshCoordinatorView();
			return;
		}
		if (!coordinatorSelectedBatch || coordinatorSelectedBatch.batchId !== batchId || !isCoordinatorBatchTerminal(coordinatorSelectedBatch.status)) {
			coordinatorSelectedBatch = parsed.batch;
		}
		upsertCoordinatorBatchSummary(coordinatorSelectedBatch);
		deployNotice = { tone: 'warn', text: l10n.t('Batch cancellation requested. Queued children will not start; cancellation does not roll back already-applied resources.') };
		refreshCoordinatorView();
		if (isCoordinatorBatchTerminal(coordinatorSelectedBatch.status)) {
			stopCoordinatorPolling();
		}
		void refreshCoordinatorRuns();
	}

	function planGraphPage(): PlanGraphPage {
		const history = deployRuns.filter(run => !provider.getGraph() || run.architectureId === provider.getGraph()!.architectureId).map(run => ({
			id: run.id,
			title: describeRunState(run.state, run.kind),
			state: run.state,
			startedAt: run.startedAt,
			durationMs: run.durationMs,
			counts: run.state === 'cancelled' ? `${run.operations?.length ?? 0} planned changes, none applied` : `${run.add} added, ${run.change} changed, ${run.remove} destroyed${run.errors ? `, ${run.errors} errors` : ''} (${formatDuration(run.durationMs)})`,
			detailed: !!run.operations,
		}));
		const past = deployViewingHistory ? deployRuns.find(run => run.id === deployViewingHistory) : undefined;
		if (past) {
			return historyPage(past, history);
		}
		const reviewed = deployReviewed ?? (deployPhase === 'running' || deployPhase === 'finished' || deployCancelled ? deployRunPlan : undefined);
		const graph = provider.getGraph();
		const plan = reviewed?.plan;
		const left = reviewed && deployPhase === 'planned' ? secondsLeft(reviewed, Date.now()) : undefined;
		const planDetails = plan && plan.status !== 'failed' ? buildPlanGraph(plan, graph && graph.architectureId === reviewed!.architectureId ? graph : undefined, { includeContext: deployShowConnected, phase: deployPhase, groupBy: deployGroupBy, collapsed: deployCollapsed, ...(deployProgress ? { progress: deployProgress } : {}) }) : undefined;
		const finalState = deployCancelled ? 'cancelled' as const : deployFinished?.state ?? deployProgress?.state;
		const applyStartedAt = deployProgress?.startedAtUnixMs ?? deployStartedAt;
		const diagnostics = [...(plan?.diagnostics ?? []), ...(deployProgress?.diagnostics ?? [])];
		return {
			architectureName: reviewed?.architectureName ?? currentArchitectureName,
			phase: deployPhase,
			destroy: plan?.destroy ?? false,
			...(plan ? { engine: `${plan.engine} ${plan.engineVersion}`.trim(), summary: plan.summary } : {}),
			steps: deploySteps(deployPhase, deployProgress, deployFinished),
			...(planDetails ? { graph: planDetails } : {}),
			...(left !== undefined ? { expiresInSeconds: left } : {}),
			canApprove: deployPhase === 'planned' && !!deployReviewed && reviewGate(deployReviewed.plan, acknowledged()).pending.length === 0,
			...(deployProgress ? { durationMs: deployProgress.durationMs } : {}),
			...(deployNotice ? { notice: deployNotice } : {}),
			includeContext: deployShowConnected,
			tiles: planDetails ? planTiles(plan!, deployPhase, planDetails.operations) : [],
			activity: runActivity({ phase: deployPhase, ...(reviewed ? { preparedAt: reviewed.preparedAt } : {}), ...(deployStartedAt !== undefined && (deployPhase === 'running' || deployPhase === 'finished') ? { startedAt: deployStartedAt } : {}), ...(deployProgress ? { progress: deployProgress } : {}), ...(deployFinished ? { finished: deployFinished } : {}), ...(plan ? { engine: `${plan.engine} ${plan.engineVersion}`.trim() } : {}) }),
			...(plan ? { target: describeTargets(plan.targets.map(({ signedInAs: _omit, ...target }) => target), stripSignedInFromVerification(reviewed?.targetVerification ?? plan.targetVerification)) } : {}),
			...(jobStatus(deployPhase, finalState) ? { job: jobStatus(deployPhase, finalState)! } : {}),
			stages: stageTimeline({ phase: deployPhase, ...(plan ? { plan } : {}), ...(deployPlanStartedAt ? { planStartedAt: deployPlanStartedAt } : {}), ...(reviewed ? { preparedAt: reviewed.preparedAt } : {}), ...(deployStartedAt ? { startedAt: deployStartedAt } : {}), ...(deployProgress ? { progress: deployProgress } : {}), events: deployEvents, ...(finalState ? { finalState } : {}), ...(deployEndedAt ? { endedAt: deployEndedAt } : {}), now: Date.now() }),
			timings: Object.fromEntries(resourceTimings(deployEvents, deployProgress?.resources)),
			log: { entries: logEntries(deployEvents), raw: rawEventLines(deployEvents), diagnostics: diagnosticViews(diagnostics), gap: deployCursorGap },
			...(applyStartedAt ? { applyStartedAt } : {}),
			history,
			canExport: deployPhase === 'running' || deployPhase === 'finished',
			...(() => {
				// Only an estimate of the same saved files is shown; otherwise none (never a stale price).
				if (!planDetails) { return {}; }
				const cost = reviewedCost(planDetails.operations);
				return cost ? { cost } : {};
			})(),
			...(plan && plan.status !== 'failed' ? { check: planCheck(plan) } : {}),
			...(deployReviewed && deployPhase === 'planned' ? (() => { const gate = reviewGate(deployReviewed.plan, acknowledged()); return { review: { ...gate, acknowledged: [...acknowledged()] }, impact: reviewedImpact() }; })() : {}),
			stats: runStats(deployRuns.filter(run => !graph || run.architectureId === graph.architectureId)),
			...placementFields(),
		};
	}

	/** Rebuilds a stored run from its operations and events, laid over the current architecture graph. */
	function historyPage(run: RunRecord, history: PlanGraphPage['history']): PlanGraphPage {
		const events = run.events ?? [];
		const resources = progressFromEvents(events);
		const terminal = run.state === 'cancelled' ? undefined : (run.state === 'lost' ? 'interrupted' : run.state);
		const progress: DeploymentProgress | undefined = terminal ? { deploymentId: run.id, state: terminal, destroy: run.kind === 'destroy', durationMs: run.durationMs, resources, outputs: [], diagnostics: run.diagnostics ?? [], changeSummary: { add: run.add, change: run.change, remove: run.remove }, startedAtUnixMs: run.startedAt } : undefined;
		const plan = {
			status: 'ready' as const, destroy: run.kind === 'destroy', deploymentId: run.id, engine: run.engine.split(' ')[0] ?? '', engineVersion: run.engine.split(' ').slice(1).join(' '),
			summary: { create: 0, update: 0, replace: 0, delete: 0, ...Object.fromEntries((['create', 'update', 'replace', 'delete'] as const).map(a => [a, (run.operations ?? []).filter(op => op.action === a).length])) },
			changes: (run.operations ?? []).map(op => ({ address: op.address, actionKind: op.action })), targets: [], diagnostics: [],
		};
		const graph = provider.getGraph();
		const phase = run.state === 'cancelled' ? 'idle' as const : 'finished' as const;
		const planDetails = buildPlanGraph(plan, graph && graph.architectureId === run.architectureId ? graph : undefined, { includeContext: deployShowConnected, phase, groupBy: deployGroupBy, collapsed: deployCollapsed, ...(progress ? { progress } : {}) });
		const finalState = run.state;
		const reviewedAt = run.startedAt;
		return {
			architectureName: run.architectureName,
			phase,
			destroy: run.kind === 'destroy',
			engine: run.engine,
			summary: plan.summary,
			steps: deploySteps('finished', progress, run),
			graph: planDetails,
			canApprove: false,
			durationMs: run.durationMs,
			notice: { tone: 'info', text: run.operations ? `Past run from ${new Date(run.startedAt).toLocaleString()}. Statuses come from the events stored with it.` : 'This older run kept only its summary.' },
			includeContext: deployShowConnected,
			tiles: planTiles(plan, 'finished', planDetails.operations),
			activity: [],
			target: run.target,
			job: jobStatus(phase === 'idle' ? 'idle' : 'finished', finalState) ?? 'cancelled',
			stages: stageTimeline({ phase: run.state === 'cancelled' ? 'idle' : 'finished', plan, preparedAt: reviewedAt, ...(progress ? { progress, startedAt: run.startedAt } : {}), events, finalState, endedAt: run.startedAt + run.durationMs, now: Date.now() }),
			timings: Object.fromEntries(resourceTimings(events)),
			log: { entries: logEntries(events), raw: rawEventLines(events), diagnostics: diagnosticViews(run.diagnostics ?? []), gap: false },
			applyStartedAt: run.startedAt,
			history,
			viewingHistory: run.id,
			canExport: !!run.operations,
			...(graph && graph.architectureId === run.architectureId ? placementFields() : {}),
		};
	}

	async function exportRun(): Promise<void> {
		const page = planGraphPage();
		const past = deployViewingHistory ? deployRuns.find(run => run.id === deployViewingHistory) : undefined;
		const events = past ? past.events ?? [] : deployEvents;
		const operations = (page.graph?.operations ?? []).map(op => ({ address: op.address, action: op.action, status: op.status }));
		const diagnostics = past ? past.diagnostics ?? [] : [...(deployRunPlan?.plan.diagnostics ?? []), ...(deployProgress?.diagnostics ?? [])];
		const record = buildRunExport({ architectureName: page.architectureName, destroy: page.destroy, status: page.job ?? 'unknown', ...(page.engine ? { engine: page.engine } : {}), ...(page.target ? { target: page.target } : {}), ...(page.applyStartedAt ? { startedAt: page.applyStartedAt } : {}), ...(page.durationMs !== undefined ? { durationMs: page.durationMs } : {}), operations, diagnostics, events });
		const target = await window.showSaveDialog({ title: l10n.t('Export deployment run'), filters: { JSON: ['json'] }, defaultUri: Uri.file(`${page.architectureName.replace(/[^\w.-]+/g, '-')}-deployment.json`) });
		if (target) {
			await workspace.fs.writeFile(target, Buffer.from(JSON.stringify(record, null, 2), 'utf8'));
			void window.showInformationMessage(l10n.t('Exported the deployment run (addresses, statuses and sanitized messages only).'));
		}
	}

	function invalidateDeployReview(clearFocus = false): void {
		deployTargetGeneration++;
		if (clearFocus) {
			deployFocusRowId = undefined;
		}
		if (deployReviewed && deployPhase === 'planned') {
			deployReviewed = undefined;
			deployPhase = 'idle';
			reviewedProviders = [];
		}
	}

	function setSelectedVarFileForArchitecture(architectureId: string, varFile: string | undefined): void {
		selectedVarFileByArch.set(architectureId, normalizeVarFileName(varFile));
		invalidateDeployReview(false);
		void loadDeployAccounts();
	}
	onVarFileSelectedHook = setSelectedVarFileForArchitecture;
	onEngineChoiceChangedHook = () => {
		// A plan reviewed with the other engine no longer matches what Deploy would run.
		invalidateDeployReview(false);
		void loadDeployAccounts();
		// Unqualified provider sources resolve to the chosen engine's registry, so the Providers view changes too.
		void providersView.refresh();
	};

	/** Target verification and account display names for Deployment Center and Studio, with stale-response protection. */
	async function loadDeployAccounts(): Promise<void> {
		const gen = ++deployTargetGeneration;
		const graph = provider.getGraph();
		if (!graph) {
			deployAccounts = { linked: [], unlinked: [] };
			deployAccountRegions = {};
			deployTargetInventory = undefined;
			refreshDeployCenter();
			return;
		}
		const { workspaceId, architectureId, sourceRevision } = graph;
		const isCurrent = () => gen === deployTargetGeneration
			&& provider.getGraph()?.architectureId === architectureId
			&& provider.getGraph()?.sourceRevision === sourceRevision;
		let chosenVarFile = selectedVarFileByArch.get(architectureId);
		const inputsRes = await callService<unknown>('studioInput', {
			workspaceId,
			architectureId,
			expectedSourceRevision: sourceRevision,
			action: 'inventory',
			name: 'inputs',
			...(chosenVarFile ? { file: chosenVarFile } : {}),
		});
		if (!isCurrent()) { return; }
		let inventory = inputsRes.ok ? parseStudioInputInventory(inputsRes.value) : undefined;
		if (!inventory && chosenVarFile) {
			// The previously selected .tfvars file may have been removed or renamed; reset selection and retry once.
			selectedVarFileByArch.set(architectureId, undefined);
			chosenVarFile = undefined;
			const retryRes = await callService<unknown>('studioInput', {
				workspaceId,
				architectureId,
				expectedSourceRevision: sourceRevision,
				action: 'inventory',
				name: 'inputs',
			});
			if (!isCurrent()) { return; }
			inventory = retryRes.ok ? parseStudioInputInventory(retryRes.value) : undefined;
		}
		deployTargetInventory = inventory;

		const linked: string[] = [];
		const unlinked: string[] = [];
		const regions: { aws?: string; google?: string } = {};
		const targetDests = inventory?.targetSummary?.destinations ?? [];
		const cloudDests = targetDests.filter(dest => dest.provider === 'azure' || dest.provider === 'aws' || dest.provider === 'google');
		if (cloudDests.length > 0) {
			for (const dest of cloudDests) {
				const cloud = dest.provider as CloudProvider;
				if ((cloud === 'aws' || cloud === 'google') && (!dest.alias || !regions[cloud])) {
					const region = dest.binding?.region ?? (dest.locations.length === 1 ? dest.locations[0] : undefined);
					if (region) { regions[cloud] = region; }
				}
				const scopeLabel = `${providerLabel(cloud)}${dest.alias ? ` (${dest.alias})` : ''}`;
				if (dest.linked !== false && dest.status === 'verified') {
					linked.push(`${scopeLabel}: ${dest.targetName ?? 'linked'}`);
				} else {
					unlinked.push(scopeLabel);
				}
			}
		} else if (!inventory?.targetSummary) {
			const used = providersInUse(graph.nodes.map(node => node.resourceType));
			const listed = used.length ? await callService<unknown>('listCloudConnections', { workspaceId }) : undefined;
			if (!isCurrent()) { return; }
			const connections = listed?.ok ? parseCloudConnections(listed.value) ?? [] : [];
			for (const cloud of used) {
				const connection = connections.find(item => item.provider === cloud && item.linked);
				const b = connection?.binding;
				if (b?.region && (cloud === 'aws' || cloud === 'google')) { regions[cloud] = b.region; }
				if (connection && b) {
					linked.push(`${providerLabel(cloud)}: ${b.label ?? b.subscriptionId ?? b.profile ?? b.projectId ?? 'linked'}`);
				} else {
					unlinked.push(providerLabel(cloud));
				}
			}
		}
		deployAccounts = { linked, unlinked };
		deployAccountRegions = regions;
		refreshDeployCenter();
		canvas.postDeployContext(architectureId, buildCanvasDeployContext(workspaceId, architectureId, inventory));
	}

	function setDeployPhase(phase: DeploymentPhase, notice?: DeploymentCenterState['notice']): void {
		deployPhase = phase;
		deployNotice = notice;
		refreshDeployCenter();
	}

	/**
	 * What a plan and a check of the cloud both start from: saved files, complete inputs, known targets and
	 * a state that belongs to this architecture. Undefined when it was refused or overtaken.
	 */
	async function reviewSavedInputs(
		graph: ArchitectureGraph,
		verb: string,
		options: { readonly varFile?: string; readonly varFileExplicit?: boolean },
		refuse: (text: string, tone: 'info' | 'warn' | 'error') => void,
	): Promise<{ inventory: StudioInputInventory; effectiveVarFile: string | undefined; isStale: () => boolean } | undefined> {
		if (canvas.hasSaveInFlight(graph)) {
			refuse(l10n.t('Wait for the save to finish before you {0}.', verb), 'warn');
			return undefined;
		}
		if (canvas.hasUnsavedChangesFor(graph)) {
			refuse(l10n.t('Save the Studio changes to Terraform before you {0}. CloudForge only uses saved files.', verb), 'warn');
			return undefined;
		}
		if (dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl')) {
			refuse(l10n.t('Save or discard unsaved Terraform editor changes before you {0}.', verb), 'warn');
			return undefined;
		}
		const effectiveVarFile = options.varFileExplicit
			? normalizeVarFileName(options.varFile)
			: selectedVarFileByArch.get(graph.architectureId);
		if (options.varFileExplicit) {
			selectedVarFileByArch.set(graph.architectureId, effectiveVarFile);
		}
		const gen = ++deployTargetGeneration;
		const isStale = () => gen !== deployTargetGeneration
			|| provider.getGraph()?.architectureId !== graph.architectureId
			|| provider.getGraph()?.sourceRevision !== graph.sourceRevision;
		const inputs = await callService<unknown>('studioInput', {
			workspaceId: graph.workspaceId, architectureId: graph.architectureId, expectedSourceRevision: graph.sourceRevision, action: 'inventory', name: 'inputs', ...(effectiveVarFile ? { file: effectiveVarFile } : {})
		});
		if (isStale()) { return undefined; }
		if (!inputs.ok) { showServiceError(inputs.error); return undefined; }
		const inventory = parseStudioInputInventory(inputs.value);
		if (!inventory) {
			refuse(l10n.t('CloudForge could not parse the deployment input review.'), 'warn');
			return undefined;
		}
		deployTargetInventory = inventory;
		refreshDeployCenter();
		canvas.postDeployContext(graph.architectureId, buildCanvasDeployContext(graph.workspaceId, graph.architectureId, inventory));
		const { review, targetSummary, stateSummary } = inventory;
		const linkedAccountsDisabled = !workspace.getConfiguration('cloudforge').get<boolean>('plan.useLinkedCloudAccounts', true);
		if (linkedAccountsDisabled && targetSummary?.status !== 'localOnly') {
			refuse(l10n.t('Linked cloud accounts are disabled in settings. Enable cloudforge.plan.useLinkedCloudAccounts to verify cloud targets. Proven local-only roots remain usable.'), 'warn');
			return undefined;
		}
		if (effectiveVarFile && isEnvironmentUndecided(stateSummary)) {
			const decision = await decideEnvironment(graph, effectiveVarFile, inventory);
			if (decision === 'decided') {
				return reviewSavedInputs(graph, verb, options, refuse);
			}
			refuse(l10n.t('No plan was made. First say whether the deployed resources are {0}.', environmentOfVarFile(effectiveVarFile) ?? effectiveVarFile), 'info');
			return undefined;
		}
		if (stateSummary && isStateSummaryBlocked(stateSummary)) {
			refuse(l10n.t('Local state safety check blocked planning: {0}', stateSummary.blockers[0]?.message ?? l10n.t('Local state safety verification failed.')), 'error');
			return undefined;
		}
		if (review.conflicts.length || review.missing.length) {
			const conflictLines = review.conflictDetails.length
				? review.conflictDetails.map(detail => detail.sources.length ? `${detail.name} (${detail.sources.join(' vs ')})` : detail.name)
				: review.conflicts;
			const details = [
				conflictLines.length ? l10n.t('Conflicting inputs — {0}', conflictLines.join('; ')) : '',
				review.missing.length ? l10n.t('Missing inputs — {0}', review.missing.join(', ')) : '',
			].filter(Boolean);
			refuse(l10n.t('Check Studio Variables before planning. {0}', details.join('. ')), 'warn');
			return undefined;
		}
		if (targetSummary && (targetSummary.status === 'unresolved' || targetSummary.blockers.length > 0)) {
			refuse(l10n.t('Deployment target verification blocked planning: {0}', targetSummary.blockers[0]?.message ?? l10n.t('Deployment targets could not be verified.')), 'error');
			return undefined;
		}
		return { inventory, effectiveVarFile, isStale };
	}

	/**
	 * Asks the cloud whether anything differs from what was deployed. The plan behind it is thrown away by the
	 * service, so nothing changes and a plan that waits for approval stays valid.
	 */
	async function checkCloudDrift(graph: ArchitectureGraph, options: { readonly varFile?: string; readonly varFileExplicit?: boolean }): Promise<void> {
		let answered = false;
		const show = (drift: Omit<CloudDriftView, 'architectureId' | 'resources'> & { readonly resources?: CloudDriftView['resources'] }) => {
			answered = drift.stage !== 'checking';
			canvas.postCloudDrift({ architectureId: graph.architectureId, resources: [], ...drift });
		};
		const refuse = (message: string) => { show({ stage: 'failed', message }); void window.showWarningMessage(message); };
		if (driftCheckRunning || deployPhase === 'planning' || deployPhase === 'confirming' || deployPhase === 'running') {
			refuse(l10n.t('Wait for the plan, deployment or check that is running, then check the cloud again.'));
			return;
		}
		driftCheckRunning = true;
		try {
			show({ stage: 'checking' });
			const saved = await reviewSavedInputs(graph, l10n.t('check the cloud'), options, refuse);
			if (!saved) { return; }
			const { inventory, effectiveVarFile, isStale } = saved;
			if (inventory.stateSummary?.ownershipStatus === 'new') {
				refuse(l10n.t('Nothing has been deployed from this architecture yet, so there is nothing to compare.'));
				return;
			}
			const cloudProviders = await linkedPlanProviders(graph.workspaceId, inventory.targetSummary);
			const engine = effectiveEngine(engineChoiceFor(graph.architectureId));
			const checked = await window.withProgress(
				{ location: { viewId: 'cloudforge.deploy' }, title: l10n.t('CloudForge: Checking the cloud for {0}…', currentArchitectureName) },
				() => callService<unknown>('checkCloudDrift', {
					inputRevision: inventory.reviewRevision,
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
					...(cloudProviders.length ? { cloudProviders } : {}),
					...(effectiveVarFile ? { varFile: effectiveVarFile } : {}),
					...(engine ? { engine } : {}),
				})
			);
			if (isStale() || (!checked.ok && checked.error.code === 'STALE_SOURCE')) { return; }
			if (!checked.ok) {
				refuse(checked.error.code === 'SCOPE_DENIED' ? l10n.t('The cloud can be checked for project architectures, not for linked repositories.')
					: checked.error.code === 'WORKSPACE_UNAVAILABLE' ? l10n.t('No compatible local Terraform or OpenTofu engine was found, or its answer was unusable. Initialise providers first.')
						: checked.error.code === 'LIMIT_EXCEEDED' ? l10n.t('The check exceeded its time or output limit.')
							: l10n.t('CloudForge could not check the cloud. Check that the linked cloud account is signed in and that no deployment is running.'));
				return;
			}
			const answer = parseCloudDrift(checked.value);
			if (!answer) { refuse(l10n.t('The CloudForge service returned an answer that could not be read.')); return; }
			if (answer.failed) { refuse(answer.problem ? l10n.t('The check failed: {0}', answer.problem) : l10n.t('The check failed. Initialise providers and try again.')); return; }
			const environment = environmentOfVarFile(effectiveVarFile);
			show({ stage: 'checked', checkedAt: Date.now(), resources: answer.resources, ...(answer.truncated ? { truncated: true } : {}), ...(environment ? { environment } : {}) });
		} finally {
			driftCheckRunning = false;
			if (!answered) { show({ stage: 'failed', message: l10n.t('The check stopped because the files or the linked account changed. Check again.') }); }
		}
	}

	/** Step 1: plan and keep it for review. Returns the reviewed plan when there is something to apply. */
	async function planDeployment(
		graph: ArchitectureGraph,
		destroy: boolean,
		options: { readonly varFile?: string; readonly varFileExplicit?: boolean; readonly standaloneCommand?: boolean } = {},
	): Promise<{ reviewed: ReviewedPlan; cloudProviders: CloudProvider[] } | undefined> {
		const saved = await reviewSavedInputs(graph, destroy ? l10n.t('destroy') : l10n.t('deploy'), options, (text, tone) => {
			setDeployPhase('idle', { tone, text });
			if (tone !== 'info') { void window.showWarningMessage(text); }
		});
		if (!saved) { return undefined; }
		const { inventory, effectiveVarFile, isStale } = saved;
		const { review, reviewRevision, targetSummary, stateSummary } = inventory;
		const autoFiles = inventory.files.filter(f => f.autoLoaded).map(f => f.file);
		if (review.rows.length || options.standaloneCommand) {
			const sectionLines: string[] = [];
			if (effectiveVarFile) {
				sectionLines.push(l10n.t('Environment: {0} ({1})', environmentOfVarFile(effectiveVarFile) ?? effectiveVarFile, effectiveVarFile));
			} else if (options.standaloneCommand) {
				sectionLines.push(l10n.t('Environment: none (automatic variable files only)'));
			}
			sectionLines.push(autoFiles.length
				? l10n.t('Automatic variable files: {0}', autoFiles.join(', '))
				: l10n.t('Automatic variable files: none'));
			if (targetSummary) {
				const targetDesc = targetSummary.status === 'localOnly'
					? l10n.t('Local-only (no cloud providers)')
					: targetSummary.destinations.map(dest => `${dest.providerType ?? dest.provider}${dest.alias ? `.${dest.alias}` : ''}${dest.targetName ? ` (${dest.targetName})` : ''}`).join(', ');
				sectionLines.push(l10n.t('Targets: {0}', targetDesc || l10n.t('Unverified destination')));
			}
			if (stateSummary) {
				const reuseNote = stateSummary.ownershipStatus === 'owned'
					? l10n.t(' (updates what is already deployed there; other environments are not touched)')
					: l10n.t(' (new local state)');
				sectionLines.push(l10n.t('Local state: {0}{1}', stateSummary.stateLabel, reuseNote));
			}
			const actualWorkspace = (stateSummary?.workspace && stateSummary.workspace !== 'unresolved' ? stateSummary.workspace : undefined) ?? inventory.environment;
			if (review.rows.length) {
				sectionLines.push('', ...review.rows.map(row => row.name + ' — ' + row.sources.join(' → ') + (row.winningSource ? ` [${row.winningSource}]` : '')));
			}
			const detail = sectionLines.join('\n') + '\n\n' + l10n.t('Later sources override earlier ones. Only automatic files and the selected variable file are included. Studio previews are excluded and the Studio environment label has no authority. Protected inputs may persist in plans and state.');
			if (!await window.showInformationMessage(l10n.t('Review saved inputs for {0} · workspace {1}', currentArchitectureName, actualWorkspace), {
				modal: true, detail
			}, l10n.t('Continue to plan'))) { return undefined; }
			if (isStale()) { return undefined; }
		}
		const buffers = captureActiveBuffers(graph);
		if (!buffers || buffers.incomplete || buffers.dirtyCount) {
			void window.showWarningMessage(l10n.t('Save or revert all Terraform inputs before planning.'));
			return undefined;
		}
		deployReviewed = undefined;
		deployProgress = undefined;
		deployFinished = undefined;
		deployRunPlan = undefined;
		deployEvents = [];
		deployCursorGap = false;
		deployCancelled = false;
		deployEndedAt = undefined;
		deployViewingHistory = undefined;
		deployPlanStartedAt = Date.now();
		setDeployPhase('planning');
		const cloudProviders = await linkedPlanProviders(graph.workspaceId, targetSummary);
		if (isStale()) { return undefined; }
		let view: DeploymentView = { architectureId: graph.architectureId, architectureName: currentArchitectureName, destroy, stage: 'planning', targets: [], changes: [], planDiagnostics: [], times: { planStarted: Date.now() } };
		const showView = (next: DeploymentView) => { view = next; canvas.postDeployment(view); };
		showView(view);
		const deployEngine = effectiveEngine(engineChoiceFor(graph.architectureId));
		const prepared = await window.withProgress(
			{
				location: { viewId: 'cloudforge.deploy' },
				title: destroy
					? l10n.t('CloudForge: Planning destroy for {0}…', currentArchitectureName)
					: l10n.t('CloudForge: Planning deployment for {0}…', currentArchitectureName),
			},
			() => callService<unknown>('prepareDeployment', {
				inputRevision: reviewRevision,
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: graph.sourceRevision,
				...(cloudProviders.length ? { cloudProviders } : {}),
				...(destroy ? { destroy: true } : {}),
				...(effectiveVarFile ? { varFile: effectiveVarFile } : {}),
				...(deployEngine ? { engine: deployEngine } : {}),
			})
		);
		if (isStale()) { return undefined; }
		if (!prepared.ok) {
			showView({ ...view, stage: 'planFailed', planDiagnostics: [{ severity: 'error', summary: l10n.t('CloudForge could not prepare the deployment.') }], times: { ...view.times, planFinished: Date.now() } });
			const code = prepared.error.code;
			if (code === 'STALE_SOURCE') {
				setDeployPhase('idle', { tone: 'warn', text: l10n.t('The Terraform files changed while planning. Plan again.') });
				await warnAfterStaleReload(graph);
				return undefined;
			}
			const text = code === 'DEPLOYMENT_UNSAFE' ? l10n.t('CloudForge blocked this deployment because its targets or state could not be verified safely.')
				: code === 'SCOPE_DENIED' ? l10n.t('Deploy runs only on project architectures, not on linked repositories.')
				: code === 'INVALID_STATE' ? l10n.t('CloudForge could not prepare the deployment. Check that the linked cloud account is signed in, no other deployment is running, and the architecture has no remote backend block (local state only for now).')
					: code === 'WORKSPACE_UNAVAILABLE' ? l10n.t('No compatible local Terraform or OpenTofu engine was found, or the plan output was unusable. Initialise providers first.')
						: code === 'LIMIT_EXCEEDED' ? l10n.t('The deployment plan exceeded its time or output limit.')
							: l10n.t('CloudForge could not prepare the deployment.');
			setDeployPhase('idle', { tone: 'error', text });
			void window.showErrorMessage(text);
			return undefined;
		}
		const plan = parsePreparedDeployment(prepared.value);
		if (!plan) {
			showView({ ...view, stage: 'planFailed', planDiagnostics: [{ severity: 'error', summary: l10n.t('The CloudForge service returned an invalid deployment plan.') }], times: { ...view.times, planFinished: Date.now() } });
			const text = l10n.t('The CloudForge service returned an invalid deployment plan.');
			setDeployPhase('idle', { tone: 'error', text });
			void window.showErrorMessage(text);
			return undefined;
		}
		const effectiveVerification = plan.targetVerification ?? targetSummary;
		const effectiveState = plan.stateSummary ?? stateSummary;
		const effectiveInputs = plan.inputSummary ?? {
			environment: (effectiveState?.workspace && effectiveState.workspace !== 'unresolved' ? effectiveState.workspace : undefined) ?? inventory.environment,
			...(effectiveVarFile ? { selectedFile: effectiveVarFile } : {}),
			autoFiles,
		};
		showView(viewForPlan(view, plan, Date.now()));
		deployOutput.clear();
		deployOutput.append(formatPreparedDeployment(plan, currentArchitectureName));
		if (plan.status === 'failed') {
			const first = plan.diagnostics[0]?.summary;
			const text = first ? l10n.t('The deployment plan failed: {0}', first) : l10n.t('The deployment plan failed. Initialise providers and check the log.');
			deployReviewed = {
				plan, architectureId: graph.architectureId, architectureName: currentArchitectureName, preparedAt: Date.now(), sourceRevision: graph.sourceRevision,
				...(effectiveVarFile ? { varFile: effectiveVarFile } : {}),
				environment: effectiveInputs.environment,
				...(effectiveVerification ? { targetVerification: effectiveVerification } : {}),
				...(effectiveState ? { stateSummary: effectiveState } : {}),
				inputSummary: effectiveInputs,
			};
			setDeployPhase('idle', { tone: 'error', text });
			const openLog = l10n.t('Open Deploy Log');
			void window.showErrorMessage(text, openLog).then(picked => { if (picked === openLog) { deployOutput.show(true); } });
			return undefined;
		}
		if (plan.status === 'noChanges' || !plan.deploymentId) {
			const text = destroy ? l10n.t('Nothing to destroy: the state has no resources.') : l10n.t('Nothing to deploy: the cloud already matches the Terraform.');
			setDeployPhase('idle', { tone: 'info', text });
			void window.showInformationMessage(text);
			return undefined;
		}
		if (effectiveState && isStateSummaryBlocked(effectiveState)) {
			const firstBlocker = effectiveState.blockers[0]?.message ?? l10n.t('Local state safety verification failed.');
			const text = l10n.t('Local state safety check blocked deployment: {0}', firstBlocker);
			setDeployPhase('idle', { tone: 'error', text });
			void window.showErrorMessage(text);
			return undefined;
		}
		deployReviewed = {
			plan, architectureId: graph.architectureId, architectureName: currentArchitectureName, preparedAt: Date.now(), sourceRevision: graph.sourceRevision,
			...(effectiveVarFile ? { varFile: effectiveVarFile } : {}),
			environment: effectiveInputs.environment,
			...(effectiveVerification ? { targetVerification: effectiveVerification } : {}),
			...(effectiveState ? { stateSummary: effectiveState } : {}),
			inputSummary: effectiveInputs,
		};
		setDeployPhase('planned');
		// Price the planned resources from the same saved files (list prices, cached for a day).
		void deployCosts?.ensure();
		return { reviewed: deployReviewed, cloudProviders };
	}

	/** Step 2: Electron main shows the native confirmation naming the account; then apply and follow it. */
	async function applyReviewedPlan(graph: ArchitectureGraph, reviewed: ReviewedPlan, cloudProviders: readonly CloudProvider[]): Promise<void> {
		const plan = reviewed.plan;
		if (graph.architectureId !== reviewed.architectureId) {
			setDeployPhase('idle', { tone: 'warn', text: l10n.t('A different architecture is open now. Plan again.') });
			deployReviewed = undefined;
			return;
		}
		deployRunPlan = reviewed;
		setDeployPhase('confirming');
		const started = await callService<unknown>('startDeployment', {
			workspaceId: graph.workspaceId,
			architectureId: graph.architectureId,
			expectedSourceRevision: graph.sourceRevision,
			deploymentId: plan.deploymentId,
			...(cloudProviders.length ? { cloudProviders } : {}),
		});
		if (!started.ok) {
			const code = started.error.code;
			const view = reviewedView(reviewed);
			canvas.postDeployment({ ...view, stage: code === 'CANCELLED' ? 'cancelled' : 'planExpired', times: { ...view.times, finished: Date.now() } });
			if (code === 'CANCELLED') {
				deployOutput.appendLine(l10n.t('Cancelled. Nothing was changed.'));
				setDeployPhase('planned', { tone: 'info', text: l10n.t('Cancelled. Nothing was changed.') });
				return;
			}
			deployReviewed = undefined;
			if (code === 'STALE_SOURCE') {
				setDeployPhase('idle', { tone: 'warn', text: l10n.t('The Terraform files changed after the plan was reviewed. Plan again.') });
				await warnAfterStaleReload(graph);
				return;
			}
			if (code === 'DEPLOYMENT_UNSAFE') {
				const text = l10n.t('CloudForge blocked this deployment because its targets or state could not be verified safely.');
				setDeployPhase('idle', { tone: 'error', text });
				void window.showErrorMessage(text);
				return;
			}
			const text = l10n.t('The reviewed plan is no longer valid (expired, replaced, or the signed-in account changed). Review the plan again.');
			setDeployPhase('idle', { tone: 'error', text });
			void window.showErrorMessage(text);
			return;
		}
		const startedAt = Date.now();
		deployStartedAt = startedAt;
		deployOutput.show(true);
		deployProgress = parseDeploymentProgress(started.value);
		deployEvents = [];
		deployCursorGap = false;
		deployViewingHistory = undefined;
		const safePlan = { ...plan, targets: plan.targets.map(({ signedInAs: _omit, ...target }) => target) };
		void context.workspaceState.update(DEPLOY_ACTIVE_KEY, { workspaceId: graph.workspaceId, startedAt, reviewed: { ...reviewed, plan: safePlan } });
		setDeployPhase('running');
		await followDeployment(graph.workspaceId, reviewed, startedAt);
	}

	function reviewedView(reviewed: ReviewedPlan): DeploymentView {
		const { architectureId, architectureName, plan, preparedAt } = reviewed;
		return viewForPlan({ architectureId, architectureName, destroy: plan.destroy, stage: 'planning', targets: [], changes: [], planDiagnostics: [], times: { planStarted: deployPlanStartedAt ?? preparedAt } }, plan, preparedAt);
	}

	/**
	 * Follows a started run until it finishes: polls every 2 s with the event cursor, so the Studio
	 * shows each resource as the engine reports it. Used right after apply starts and again after a
	 * window reload. An older service without the cursor still works (summary only).
	 */
	async function followDeployment(workspaceId: string, reviewed: ReviewedPlan, startedAt: number): Promise<void> {
		const plan = reviewed.plan;
		const destroy = plan.destroy;
		const deploymentId = plan.deploymentId!;
		const planned = reviewedView(reviewed);
		const view: DeploymentView = { ...planned, stage: 'applying', times: { ...planned.times, applyStarted: startedAt } };
		canvas.postDeployment(view);
		let cursor: number | undefined = 0;
		const final = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: destroy ? l10n.t('CloudForge: Destroying {0}', reviewed.architectureName) : l10n.t('CloudForge: Deploying {0}', reviewed.architectureName),
				cancellable: false,
			},
			async progress => {
				for (; ;) {
					await new Promise(resolve => setTimeout(resolve, 2000));
					let polled = await callService<unknown>('pollDeployment', { workspaceId, deploymentId, ...(cursor !== undefined ? { afterSeq: cursor } : {}) });
					if (!polled.ok && cursor !== undefined && polled.error.code === 'INVALID_PARAMS') {
						cursor = undefined; // Older service or desktop: no live events.
						polled = await callService<unknown>('pollDeployment', { workspaceId, deploymentId });
					}
					const current = polled.ok ? parseDeploymentProgress(polled.value) : undefined;
					if (!current) {
						canvas.postDeployment(viewForProgress(view, undefined, Date.now()));
						return undefined;
					}
					if (cursor !== undefined && current.events) {
						if (current.cursorGap) { deployCursorGap = true; }
						deployEvents = mergeEvents(deployEvents, current.events);
						cursor = current.nextSeq ?? cursor;
					}
					canvas.postDeployment(viewForProgress(view, { ...current, events: deployEvents, cursorGap: deployCursorGap }, Date.now()));
					deployProgress = current;
					refreshDeployCenter();
					if (current.state !== 'running') {
						// Drain any events still after the cursor.
						if (cursor !== undefined && current.events && current.events.length >= 256) { continue; }
						return current;
					}
					const done = current.resources.filter(r => r.status === 'complete').length;
					progress.report({ message: l10n.t('{0} of {1} done. Keep this window open.', done, plan.changes.filter(c => c.actionKind !== 'noOp' && c.actionKind !== 'read').length) });
				}
			}
		);
		void context.workspaceState.update(DEPLOY_ACTIVE_KEY, undefined);
		deployEndedAt = Date.now();
		const record = runFromProgress(reviewed, startedAt, describeTargets(plan.targets.map(({ signedInAs: _omit, ...target }) => target), stripSignedInFromVerification(reviewed.targetVerification ?? plan.targetVerification)), final, Date.now(), deployEvents);
		deployRuns = recordRun(deployRuns, record);
		void context.workspaceState.update(DEPLOY_RUNS_KEY, deployRuns);
		deployFinished = record;
		deployReviewed = undefined;
		void recordDeployedBaseline(reviewed, final?.state);
		if (final) { deployProgress = final; }
		setDeployPhase('finished');
		void loadDeployAccounts();
		await presentDeploymentResult(final, destroy, reviewed.architectureName);
	}

	/**
	 * Keeps the list-price estimate of what was just applied, so the next plan shows its cost change.
	 * A destroy leaves nothing deployed; a failed or interrupted run leaves it unknown, so it is forgotten.
	 */
	async function recordDeployedBaseline(reviewed: ReviewedPlan, state: string | undefined): Promise<void> {
		const key = baselineKey(reviewed.architectureName);
		if (state !== 'succeeded') { await context.workspaceState.update(key, undefined); return; }
		const latest = deployCosts?.latest();
		if (reviewed.plan.destroy) {
			await context.workspaceState.update(key, makeBaseline(reviewed.sourceRevision ?? '', latest?.currency ?? workspace.getConfiguration('cloudforge').get<string>('pricing.currency', 'USD'), undefined, Date.now()));
			return;
		}
		if (!latest || !reviewed.sourceRevision || latest.estimate.sourceRevision !== reviewed.sourceRevision) {
			// No estimate of the applied files: an old baseline would describe other files.
			await context.workspaceState.update(key, undefined);
			return;
		}
		await context.workspaceState.update(key, makeBaseline(reviewed.sourceRevision, latest.currency, costByAddress(latest.estimate, latest.currency), Date.now()));
	}

	/** After a window reload: pick up a run the service may still be applying. */
	function resumeDeployment(): void {
		const saved = context.workspaceState.get<{ workspaceId?: unknown; startedAt?: unknown; reviewed?: unknown }>(DEPLOY_ACTIVE_KEY);
		const reviewedRaw = saved?.reviewed as { plan?: unknown; architectureId?: unknown; architectureName?: unknown; preparedAt?: unknown } | undefined;
		const plan = reviewedRaw ? parsePreparedDeployment({ ...(reviewedRaw.plan as object), resourceChanges: (reviewedRaw.plan as { changes?: unknown })?.changes, cloudTargets: (reviewedRaw.plan as { targets?: unknown })?.targets, engine: (reviewedRaw.plan as { engine?: unknown })?.engine === 'OpenTofu' ? 'openTofu' : 'terraform' }) : undefined;
		if (!saved || typeof saved.workspaceId !== 'string' || typeof saved.startedAt !== 'number' || !plan?.deploymentId || typeof reviewedRaw?.architectureId !== 'string') {
			if (saved) { void context.workspaceState.update(DEPLOY_ACTIVE_KEY, undefined); }
			return;
		}
		const reviewed: ReviewedPlan = {
			plan,
			architectureId: reviewedRaw.architectureId,
			architectureName: typeof reviewedRaw.architectureName === 'string' ? reviewedRaw.architectureName : reviewedRaw.architectureId,
			preparedAt: typeof reviewedRaw.preparedAt === 'number' ? reviewedRaw.preparedAt : saved.startedAt,
			...(plan.stateSummary ? { stateSummary: plan.stateSummary } : {}),
		};
		deployRunPlan = reviewed;
		deployStartedAt = saved.startedAt;
		deployPhase = 'running';
		deployNotice = { tone: 'info', text: l10n.t('Reconnected to the deployment that was running before the window reloaded.') };
		void followDeployment(saved.workspaceId, reviewed, saved.startedAt);
	}

	async function deployArchitecture(
		graph: ArchitectureGraph,
		destroy: boolean,
		options: { readonly varFile?: string; readonly varFileExplicit?: boolean; readonly standaloneCommand?: boolean } = {},
	): Promise<void> {
		void commands.executeCommand('cloudforge.deploy.focus');
		const planned = await planDeployment(graph, destroy, options);
		if (planned) {
			deployOutput.show(true);
			await applyReviewedPlan(graph, planned.reviewed, planned.cloudProviders);
		}
	}

	async function presentDeploymentResult(result: DeploymentProgress | undefined, destroy: boolean, architectureName: string): Promise<void> {
		const openLog = l10n.t('Open Deploy Log');
		if (!result) {
			deployOutput.appendLine(l10n.t('Lost track of the deployment. It may still be running or may have changed resources; check the cloud and plan again before retrying.'));
			const picked = await window.showWarningMessage(l10n.t('CloudForge lost track of the deployment. Check the cloud before retrying.'), openLog);
			if (picked === openLog) { deployOutput.show(true); }
			return;
		}
		deployOutput.appendLine('');
		deployOutput.append(formatDeploymentResult(result));
		const message = result.state === 'succeeded'
			? (destroy ? l10n.t('Destroyed {0}.', architectureName) : l10n.t('Deployed {0}.', architectureName))
			: result.state === 'interrupted'
				? l10n.t('The deployment was interrupted and its outcome is unknown. Review the state and plan again before retrying.')
				: l10n.t('The deployment failed and some resources may have changed. Plan again before retrying.');
		const show = result.state === 'succeeded' ? window.showInformationMessage : window.showErrorMessage;
		const picked = await show(message, openLog);
		if (picked === openLog) { deployOutput.show(true); }
	}

	// FinOps center (cost estimate): reads saved resource values and looks up list prices; never writes.
	const finopsProjectChanged = new EventEmitter<void>();
	context.subscriptions.push(finopsProjectChanged);
	const finops = activateFinOps(context, {
		current() {
			const graph = provider.getGraph();
			return graph ? { workspaceId: graph.workspaceId, architectureId: graph.architectureId, sourceRevision: graph.sourceRevision, name: currentArchitectureName } : undefined;
		},
		async readResourceValues(workspaceId, architectureId, sourceRevision) {
			const { result } = await callWritable({ workspaceId, architectureId }, target => callService<unknown>('readResourceValues', { ...target, expectedSourceRevision: sourceRevision }));
			return result.ok ? result.value : undefined;
		},
		async awsProfile(workspaceId) {
			const listed = await callService<unknown>('listCloudConnections', { workspaceId });
			const connections = listed.ok ? parseCloudConnections(listed.value) : undefined;
			return connections?.find(connection => connection.provider === 'aws' && connection.linked)?.binding?.profile;
		},
		async azureSubscription(workspaceId) {
			const listed = await callService<unknown>('listCloudConnections', { workspaceId });
			const azure = (listed.ok ? parseCloudConnections(listed.value) : undefined)?.find(connection => connection.provider === 'azure' && connection.linked);
			if (!azure?.binding) { return { ok: false, reason: l10n.t('Link an Azure subscription to this project in Cloud Accounts to compare with billed cost.') }; }
			// The link shows a masked id; the full id comes from the Azure CLI account list it was made from.
			const accounts = await callService<unknown>('listCloudAccounts', { workspaceId, provider: 'azure' });
			const list = accounts.ok ? parseCloudAccountList(accounts.value, 'azure') : undefined;
			const matches = (list?.accounts ?? []).filter(account => accountMatchesBinding(account, azure.binding));
			const account = matches.length === 1 && matches[0].provider === 'azure' ? matches[0] : undefined;
			if (!account) { return { ok: false, reason: l10n.t('The linked Azure subscription is not in your Azure CLI sign-in. Run az login with an account that can see it.') }; }
			if (account.cloud !== 'AzureCloud') { return { ok: false, reason: l10n.t('Billed cost is only read for the Azure public cloud.') }; }
			return { ok: true, subscriptionId: account.subscriptionId, name: account.name };
		},
		onDidChangeArchitecture: listener => provider.onDidChangeGraph(listener),
		onCostBadges: badges => canvas.showCostBadges(badges),
		onDidChangeProject: finopsProjectChanged.event,
		architectures() {
			const project = projectControllerRef.current?.current;
			return project ? project.architectures.map(item => ({ workspaceId: project.workspaceId, architectureId: item.architectureId, name: item.displayName })) : [];
		},
		async revisionOf(workspaceId, architectureId) {
			// Quiet read: an architecture that cannot be read shows as "could not estimate" in the switcher, not as a pop-up.
			const result = await callService<unknown>('readArchitecture', { workspaceId, architectureId });
			return result.ok ? parseGraph(result.value, workspaceId, architectureId)?.sourceRevision : undefined;
		},
		async revealAddress(address, architectureId) {
			let graph = provider.getGraph();
			if (architectureId && graph?.architectureId !== architectureId && projectControllerRef.current) {
				// The dashboard shows another architecture: open it first, then select the resource.
				await projectControllerRef.current.openArchitectureCanvas(architectureId);
				graph = provider.getGraph();
				if (graph?.architectureId !== architectureId) { return; }
			}
			const key = resourceKey(address);
			const node = key ? graph?.nodes.find(n => n.resourceType && `${n.resourceType}.${n.name}` === key) : undefined;
			if (node) { void commands.executeCommand('cloudforge.revealNodeInCanvas', node.id); }
			else { void window.showInformationMessage(l10n.t('{0} is not drawn on the canvas (module or generated resource).', address)); }
		},
	});
	deployCosts = finops;
	context.subscriptions.push(finops, finops.onDidChange(() => refreshDeployCenter()));

	/**
	 * FinOps badges on the design canvas: the list-price estimate of the open architecture's saved
	 * files, per resource. Only an estimate made for the same source revision is shown, so a badge
	 * never describes other files. Off with `cloudforge.finops.canvasCostBadges`.
	 */
	let lastBadgeKey: string | undefined;
	canvasReadyForBadges.current = () => { lastBadgeKey = undefined; pushCanvasCostBadges(true); };
	function pushCanvasCostBadges(build: boolean): void {
		const graph = provider.getGraph();
		if (!graph) { return; }
		const scope = { workspaceId: graph.workspaceId, architectureId: graph.architectureId };
		if (!workspace.getConfiguration('cloudforge').get<boolean>('finops.canvasCostBadges', true)) {
			lastBadgeKey = undefined;
			canvas.setCostBadges(scope, null);
			return;
		}
		const latest = finops.latest();
		if (!latest || latest.estimate.sourceRevision !== graph.sourceRevision) {
			// No estimate for these files yet: build one (catalogue price lookups only, cached 24 h).
			if (build) { void finops.ensure(); }
			return;
		}
		const key = JSON.stringify([scope.workspaceId, scope.architectureId, graph.sourceRevision, latest.currency, latest.estimate.createdAt]);
		if (key === lastBadgeKey) { return; }
		lastBadgeKey = key;
		const items = Object.fromEntries([...costByAddress(latest.estimate, latest.currency)].map(([address, cost]) => [address, {
			...(cost.monthly !== undefined ? { monthly: cost.monthly } : {}), partial: cost.partial, free: cost.free,
		}]));
		canvas.setCostBadges(scope, { sourceRevision: graph.sourceRevision, currency: latest.currency, items });
	}
	context.subscriptions.push(
		finops.onDidChange(() => pushCanvasCostBadges(false)),
		provider.onDidChangeGraph(() => { lastBadgeKey = undefined; pushCanvasCostBadges(true); }),
		{ dispose: () => { canvasReadyForBadges.current = undefined; } },
		workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('cloudforge.finops.canvasCostBadges') || event.affectsConfiguration('cloudforge.pricing')) { lastBadgeKey = undefined; pushCanvasCostBadges(true); }
		}),
	);

	let reviewedProviders: readonly CloudProvider[] = [];

	/**
	 * Asks which environment (an extra variables file with its own state) the plan is for when the architecture folder has any
	 * besides the auto-loaded ones (terraform.tfvars, *.auto.tfvars). The last choice is remembered
	 * per architecture name. Resolves `false` when the picker is dismissed.
	 */
	async function chooseDeployVarFile(graph: ArchitectureGraph, destroy: boolean): Promise<string | undefined | false> {
		const key = 'cloudforge.deploy.varFile.' + currentArchitectureName;
		const [{ varFiles }, inventory] = await Promise.all([loadArchitectureDeployContext(graph.workspaceId, graph.architectureId), readDeployInventory(graph, undefined)]);
		const states: EnvironmentStates | null | undefined = inventory?.environments;
		const choices = varFileChoices(varFiles, context.workspaceState.get<string>(key));
		if (!choices.length) {
			return undefined;
		}
		const none = l10n.t('No environment');
		const items = choices.map(choice => ({
			label: environmentOfVarFile(choice.file) ?? choice.file ?? none,
			description: deployedText(states, choice.file) ?? (choice.file ? undefined : l10n.t('terraform.tfvars and *.auto.tfvars still load')),
			detail: choice.file,
			file: choice.file,
			picked: choice.picked,
		}));
		const quickPick = window.createQuickPick<typeof items[number]>();
		quickPick.title = destroy ? l10n.t('Which environment should be destroyed?') : l10n.t('Which environment should be deployed?');
		quickPick.placeholder = l10n.t('Choose an environment of {0}. Each one has its own state.', currentArchitectureName);
		quickPick.items = items;
		quickPick.activeItems = items.filter(item => item.picked);
		const picked = await new Promise<typeof items[number] | undefined>(resolve => {
			quickPick.onDidAccept(() => { resolve(quickPick.selectedItems[0] ?? quickPick.activeItems[0]); quickPick.hide(); });
			quickPick.onDidHide(() => resolve(undefined));
			quickPick.show();
		});
		quickPick.dispose();
		if (!picked) {
			return false;
		}
		await context.workspaceState.update(key, picked.file);
		return picked.file;
	}

	let choosingVarFile = false;
	async function planFromDeploymentCenter(graph: ArchitectureGraph, destroy: boolean, standaloneCommand = false): Promise<void> {
		if (selectedVarFileByArch.has(graph.architectureId)) {
			const planned = await planDeployment(graph, destroy, { standaloneCommand: false });
			reviewedProviders = planned?.cloudProviders ?? [];
			return;
		}
		if (choosingVarFile) {
			return;
		}
		choosingVarFile = true;
		const varFile = await chooseDeployVarFile(graph, destroy).finally(() => { choosingVarFile = false; });
		if (varFile === false) {
			return;
		}
		const planned = await planDeployment(graph, destroy, { varFile, varFileExplicit: true, standaloneCommand });
		reviewedProviders = planned?.cloudProviders ?? [];
	}

	function onDeployAction(action: DeploymentCenterAction): void {
		const graph = provider.getGraph();
		if (typeof action !== 'string') {
			if (action.type === 'openCloudAccounts') {
				deployFocusRowId = action.rowId;
				void commands.executeCommand('cloudforge.openCloudAccounts', action.provider);
				return;
			}
			if (action.type === 'selectSharedRun') {
				void selectCoordinatorRun(action.runId);
				return;
			}
			if (action.type === 'loadMoreSharedOps') {
				void loadMoreCoordinatorOperations(action.runId, action.cursor);
				return;
			}
			if (action.type === 'approveSharedRun') {
				void approveSharedDeploymentRun(action.runId, action.planDigest);
				return;
			}
			if (action.type === 'cancelSharedRun') {
				void cancelSharedDeploymentRun(action.runId);
				return;
			}
			if (action.type === 'selectSharedBatch') {
				void selectCoordinatorBatch(action.batchId);
				return;
			}
			if (action.type === 'cancelSharedBatch') {
				void cancelSharedDeploymentBatch(action.batchId);
				return;
			}
			if (action.type === 'startSharedBatch') {
				void startSharedDeploymentBatch(action.children);
				return;
			}
			if (!graph) { setDeployPhase('idle', { tone: 'warn', text: l10n.t('Open an architecture first.') }); return; }
			if (action.type === 'selectVarFile') {
				if (deployPhase === 'planning' || deployPhase === 'confirming' || deployPhase === 'running') { return; }
				setSelectedVarFileForArchitecture(graph.architectureId, action.varFile);
				return;
			}
			if (action.type === 'openFile') {
				deployFocusRowId = action.rowId;
				void openSourceLocation(graph.workspaceId, graph.architectureId, graph.sourceRevision, action.file, action.line);
				return;
			}
			return;
		}
		if (action === 'refreshSharedRuns') { void refreshCoordinatorRuns(); return; }
		if (action === 'chooseEngine') { void commands.executeCommand('cloudforge.deploy.chooseEngine'); return; }
		if (action === 'graph') { void deployPlanPanel.show(); return; }
		if (action === 'log') { deployOutput.show(true); return; }
		if (action === 'export') { void exportRun(); return; }
		if (action === 'discard') {
			if (deployReviewed && deployPhase === 'planned') {
				const record = cancelledRun(deployReviewed, describeTargets(deployReviewed.plan.targets.map(({ signedInAs: _omit, ...target }) => target), stripSignedInFromVerification(deployReviewed.targetVerification ?? deployReviewed.plan.targetVerification)), Date.now());
				deployRuns = recordRun(deployRuns, record);
				void context.workspaceState.update(DEPLOY_RUNS_KEY, deployRuns);
				deployRunPlan = deployReviewed;
				deployCancelled = true;
				deployEndedAt = Date.now();
			}
			deployReviewed = undefined;
			setDeployPhase('idle', { tone: 'info', text: l10n.t('Plan discarded. Nothing was changed.') });
			return;
		}
		if (!graph) { setDeployPhase('idle', { tone: 'warn', text: l10n.t('Open an architecture first.') }); return; }
		if (action === 'startSharedRun') {
			void startSharedDeploymentRun(graph);
			return;
		}
		if (deployPhase === 'planning' || deployPhase === 'confirming' || deployPhase === 'running') { return; }
		if (action === 'plan' || action === 'planDestroy') {
			void planFromDeploymentCenter(graph, action === 'planDestroy');
		} else if (action === 'confirm' && deployReviewed) {
			const gate = reviewGate(deployReviewed.plan, acknowledged());
			if (gate.pending.length) {
				deployNotice = { tone: 'warn', text: l10n.t('Mark each replaced or destroyed resource as reviewed first ({0} of {1} done).', gate.reviewed, gate.total) };
				refreshDeployCenter();
				return;
			}
			void applyReviewedPlan(graph, deployReviewed, reviewedProviders);
		}
	}
	const deploymentCenter = createDeploymentCenterView(deployCenterState, onDeployAction, () => { void loadDeployAccounts(); void refreshCoordinatorRuns(); }, onDeployAck);
	const deployPlanPanel = createDeployPlanPanel(context, planGraphPage, {
		onAction: action => onDeployAction(action),
		onContext: value => { deployShowConnected = value; void context.workspaceState.update('cloudforge.deploy.showConnected', value); refreshDeployCenter(); },
		onHistory: id => { deployViewingHistory = id; refreshDeployCenter(); },
		onLayout: (groupBy, collapsed) => { deployGroupBy = groupBy; deployCollapsed = new Set(collapsed); refreshDeployCenter(); },
		// Same command as Reveal Resource in Canvas: selects the resource on the design canvas.
		onReveal: nodeId => void commands.executeCommand('cloudforge.revealNodeInCanvas', nodeId),
		onAck: onDeployAck,
	});
	resumeDeployment();
	context.subscriptions.push(
		deploymentCenter,
		deployPlanPanel,
		{ dispose: () => { stopCoordinatorPolling(); if (coordinatorViewRefresh) { clearTimeout(coordinatorViewRefresh); coordinatorViewRefresh = undefined; } } },
		commands.registerCommand('cloudforge.deploy.openPlanGraph', () => deployPlanPanel.show()),
		provider.onDidChangeGraph(() => {
			// A plan belongs to the architecture and source revision it was made for.
			const graph = provider.getGraph();
			const switched = !graph || (deployReviewed && graph.architectureId !== deployReviewed.architectureId);
			invalidateDeployReview(!!switched);
			void loadDeployAccounts();
		}),
		workspace.onDidChangeTextDocument(event => { if (/\.(tf|tofu|tfvars)(\.json)?$/i.test(event.document.fileName)) { refreshDeployCenter(); } }),
		workspace.onDidSaveTextDocument(doc => {
			if (/\.(tf|tofu|tfvars)(\.json)?$/i.test(doc.fileName)) {
				invalidateDeployReview(false);
				void loadDeployAccounts();
			} else {
				refreshDeployCenter();
			}
		}),
		workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('cloudforge.plan.useLinkedCloudAccounts')) {
				invalidateDeployReview(false);
				refreshDeployCenter();
			}
		}),
		commands.registerCommand('cloudforge.openDeploymentCenter', () => commands.executeCommand('cloudforge.deploy.focus')),
		commands.registerCommand('cloudforge.deploy.chooseEngine', async () => {
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture in CloudForge Project to choose its engine.'));
				return;
			}
			await pickEngineChoice(graph.architectureId, currentArchitectureName);
		}),
		commands.registerCommand('cloudforge.deploy.plan', () => {
			const graph = provider.getGraph();
			if (graph) {
				const standaloneCommand = !selectedVarFileByArch.has(graph.architectureId);
				void planFromDeploymentCenter(graph, false, standaloneCommand);
			}
		}),
	);

	context.subscriptions.push(commands.registerCommand('cloudforge.deployArchitecture', async (varFileArg?: unknown) => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before deploying.'));
			return;
		}
		const varFileExplicit = varFileArg !== undefined;
		const varFile = normalizeVarFileName(varFileArg);
		const standaloneCommand = !varFileExplicit && !selectedVarFileByArch.has(graph.architectureId);
		await deployArchitecture(graph, false, { varFile, varFileExplicit, standaloneCommand });
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.destroyDeployment', async (varFileArg?: unknown) => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before destroying its deployment.'));
			return;
		}
		const varFileExplicit = varFileArg !== undefined;
		const varFile = normalizeVarFileName(varFileArg);
		const standaloneCommand = !varFileExplicit && !selectedVarFileByArch.has(graph.architectureId);
		await deployArchitecture(graph, true, { varFile, varFileExplicit, standaloneCommand });
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.checkCloudDrift', async (varFileArg?: unknown) => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before checking the cloud.'));
			return;
		}
		await checkCloudDrift(graph, { varFile: normalizeVarFileName(varFileArg), varFileExplicit: varFileArg !== undefined });
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.runEnginePlan', async () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before previewing a local plan.'));
			return;
		}
		await runAndPresentLocalPlan(graph);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.exportMultiTarget', async () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before exporting IaC or reports.'));
			return;
		}
		const snapshot = toCanvasSnapshot(graph, currentArchitectureName);
		type TargetPick = {
			readonly label: string;
			readonly description: string;
			readonly target: GeneratorTarget | 'markdown';
			readonly language: string;
			readonly ext: string;
			readonly filterName: string;
		};
		const picked = await window.showQuickPick<TargetPick>(
			[
				{ label: `$(markdown) ${l10n.t('Architecture Markdown Report')}`, description: '.md · Inventory, dependencies & provider lock summary', target: 'markdown', language: 'markdown', ext: '.md', filterName: 'Markdown Report' },
				{ label: `$(file-code) ${l10n.t('Azure Bicep Preview')}`, description: '.bicep · Offline static mapper with coverage report', target: 'bicep', language: 'bicep', ext: '.bicep', filterName: 'Azure Bicep' },
				{ label: `$(json) ${l10n.t('Azure ARM Template Preview')}`, description: '.json · ARM 2019-04-01 template schema', target: 'arm', language: 'json', ext: '.json', filterName: 'Azure ARM JSON' },
				{ label: `$(file-code) ${l10n.t('AWS CloudFormation YAML Preview')}`, description: '.yaml · AWS CloudFormation resource mapping', target: 'cloudformation', language: 'yaml', ext: '.yaml', filterName: 'CloudFormation YAML' },
				{ label: `$(file-code) ${l10n.t('Kubernetes Manifests YAML Preview')}`, description: '.yaml · Namespaces, deployments, services & policies', target: 'k8s', language: 'yaml', ext: '.yaml', filterName: 'Kubernetes YAML' },
			],
			{
				title: l10n.t('Export CloudForge Architecture ({0})', currentArchitectureName),
				placeHolder: l10n.t('Choose an export format to preview or save'),
			}
		);
		if (!picked) {
			return;
		}

		let content: string;
		let summaryNote: string;
		if (picked.target === 'markdown') {
			const dependencyReport = await inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision);
			const projection = buildCanvasProjection(snapshot, 'visual', '', new Set());
			content = renderArchitectureMarkdownReport(snapshot, projection, {
				scope: 'architecture',
				theme: 'dark',
				mode: 'visual',
				includeValidation: false,
				includeAnnotations: false,
				includeProvenance: true,
				frames: [],
				annotations: [],
				hiddenLayers: [],
				dependencyReport: dependencyReport ?? null,
			});
			summaryNote = l10n.t('Generated Markdown report for {0} ({1} resources).', currentArchitectureName, snapshot.nodes.length);
		} else {
			const artifact = generateTargetIac(snapshot, {}, picked.target);
			content = artifact.code;
			summaryNote = l10n.t(
				'Generated {0}: {1} mapped, {2} unmapped.',
				artifact.label,
				artifact.mappedCount,
				artifact.unmappedCount
			);
		}

		const doc = await workspace.openTextDocument({ content, language: picked.language });
		await window.showTextDocument(doc, { preview: true });
		const saveChoice = l10n.t('Save to File…');
		const choice = await window.showInformationMessage(summaryNote, saveChoice);
		if (choice === saveChoice) {
			const folder = workspace.workspaceFolders?.[0]?.uri;
			const fileName = `${sanitizeExportStem(currentArchitectureName)}${picked.ext}`;
			const defaultUri = folder ? Uri.joinPath(folder, fileName) : Uri.file(fileName);
			const targetUri = await window.showSaveDialog({
				defaultUri,
				filters: { [picked.filterName]: [picked.ext.slice(1)] },
				saveLabel: l10n.t('Save Export'),
				title: l10n.t('Save {0}', picked.filterName),
			});
			if (targetUri) {
				await workspace.fs.writeFile(targetUri, Buffer.from(content, 'utf8'));
				void window.showInformationMessage(l10n.t('Saved {0}.', targetUri.path.split('/').pop() ?? fileName));
			}
		}
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.inspectArchitectureReadiness', async () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before inspecting readiness, policy, and cost.'));
			return;
		}
		const snapshot = toCanvasSnapshot(graph, currentArchitectureName);
		const [dependencyReport, exportAudit] = await Promise.all([
			inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision),
			auditArchitectureExportReadiness(graph.workspaceId, graph.architectureId, graph.sourceRevision),
		]);
		const policyFindings = evaluateArchitecturePolicies(snapshot, {}, dependencyReport ?? null);
		const costEstimate = estimateArchitectureCost(createDraftDocument(snapshot));

		readinessOutput.clear();
		readinessOutput.append(formatReadinessReportText({
			architectureName: currentArchitectureName,
			sourceRevision: graph.sourceRevision,
			dependencyReport,
			exportAudit,
			policyFindings,
			costEstimate,
		}));

		type ReadinessPick =
			| { readonly label: string; readonly description?: string; readonly detail?: string; readonly pickKind: 'finding'; readonly nodeId: string | null }
			| { readonly label: string; readonly description?: string; readonly detail?: string; readonly pickKind: 'openOutput' };
		const picks: ReadinessPick[] = [];
		if (exportAudit) {
			picks.push({
				label: `${exportAudit.reproducible ? '$(shield)' : '$(warning)'} ${l10n.t('Export Readiness: {0}', exportAudit.reproducible ? l10n.t('Reproducible') : l10n.t('Action Required'))}`,
				description: l10n.t('lock: {0} ({1} entries) · {2} modules', exportAudit.lockState, exportAudit.lockEntryCount, exportAudit.moduleCount),
				detail: exportAudit.unresolvedReasonKinds.length > 0 ? l10n.t('Unresolved: {0}', exportAudit.unresolvedReasonKinds.join(', ')) : undefined,
				pickKind: 'openOutput',
			});
		}
		picks.push({
			label: `$(credit-card) ${costEstimate.knownCount ? l10n.t('Offline cost subtotal: ${0}/mo USD', costEstimate.baselineTotalUsd.toFixed(2)) : l10n.t('Offline cost unavailable')}`,
			description: l10n.t('{0} catalogued · {1} unknown', costEstimate.knownCount, costEstimate.unknownCount),
			detail: costEstimate.pricingCatalog,
			pickKind: 'openOutput',
		});
		for (const finding of policyFindings) {
			const icon = finding.severity === 'error' ? '$(error)' : finding.severity === 'warning' ? '$(warning)' : '$(info)';
			picks.push({
				label: `${icon} ${finding.ruleId}: ${finding.title}`,
				description: finding.resourceLabel,
				detail: finding.remediation,
				pickKind: 'finding',
				nodeId: finding.nodeId,
			});
		}
		picks.push({
			label: `$(output) ${l10n.t('Open Full Readiness & Cost Report')}`,
			description: l10n.t('CloudForge Readiness output channel'),
			pickKind: 'openOutput',
		});

		const picked = await window.showQuickPick(picks, {
			title: l10n.t('CloudForge Readiness, Policy & Cost ({0})', currentArchitectureName),
			placeHolder: l10n.t('Select a finding to locate its resource or open the full report'),
			matchOnDescription: true,
			matchOnDetail: true,
		});
		if (!picked) {
			return;
		}
		if (picked.pickKind === 'finding' && picked.nodeId) {
			canvas.selectNode(picked.nodeId);
			await openNodeSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, picked.nodeId);
			return;
		}
		readinessOutput.show(true);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.diffProviderSchema', async () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before running a provider schema upgrade diff.'));
			return;
		}
		const snapshots = await loadCatalogueSnapshots();
		const groups = groupUpgradeableSnapshots(snapshots);
		if (groups.length === 0) {
			const importAction = l10n.t('Import Provider Schema…');
			const choice = await window.showInformationMessage(
				l10n.t('Import at least two versions of the same provider schema to diff upgrade impact.'),
				importAction
			);
			if (choice === importAction) {
				await commands.executeCommand('cloudforge.importProviderSchema');
			}
			return;
		}
		let group = groups[0];
		if (groups.length > 1) {
			const pickedGroup = await window.showQuickPick(
				groups.map(item => ({
					label: item.address,
					description: l10n.t('{0} snapshots ({1})', item.snapshots.length, item.snapshots.map(s => s.version).join(', ')),
					group: item,
				})),
				{ title: l10n.t('Choose Provider to Diff') }
			);
			if (!pickedGroup) {
				return;
			}
			group = pickedGroup.group;
		}
		const fromPick = await window.showQuickPick(
			group.snapshots.map(snap => ({
				label: snap.version,
				description: `format ${snap.formatVersion} · ${snap.sha256.slice(0, 8)}`,
				detail: l10n.t('{0} resources · {1} data sources', snap.resourceCount, snap.dataSourceCount),
				snap,
			})),
			{ title: l10n.t('Baseline (From) Version for {0}', group.address) }
		);
		if (!fromPick) {
			return;
		}
		const toCandidates = group.snapshots.filter(s => s.sha256 !== fromPick.snap.sha256 || s.version !== fromPick.snap.version);
		const toPick = await window.showQuickPick(
			toCandidates.map(snap => ({
				label: snap.version,
				description: `format ${snap.formatVersion} · ${snap.sha256.slice(0, 8)}`,
				detail: l10n.t('{0} resources · {1} data sources', snap.resourceCount, snap.dataSourceCount),
				snap,
			})),
			{ title: l10n.t('Target (To) Version for {0}', group.address) }
		);
		if (!toPick) {
			return;
		}
		const outcome = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: l10n.t('Diffing {0} {1} -> {2}…', group.address, fromPick.snap.version, toPick.snap.version),
			},
			() => diffArchitectureCatalogueSnapshots(
				{ address: fromPick.snap.address, version: fromPick.snap.version, formatVersion: fromPick.snap.formatVersion, sha256: fromPick.snap.sha256 },
				{ address: toPick.snap.address, version: toPick.snap.version, formatVersion: toPick.snap.formatVersion, sha256: toPick.snap.sha256 },
				graph.workspaceId,
				graph.architectureId,
				graph.sourceRevision
			)
		);
		if (!outcome.ok) {
			void window.showErrorMessage(outcome.message);
			return;
		}
		const report = outcome.report;
		schemaDiffOutput.clear();
		schemaDiffOutput.append(formatSchemaDiffReportText(report, currentArchitectureName));

		type DiffPick =
			| { readonly label: string; readonly description?: string; readonly detail?: string; readonly pickKind: 'impact'; readonly address: string; readonly typeName: string }
			| { readonly label: string; readonly description?: string; readonly pickKind: 'openOutput' };
		const picks: DiffPick[] = report.impactedArchitectureItems.map(item => ({
			label: `${item.breaking ? '$(error)' : '$(info)'} ${item.resourceAddress}`,
			description: `${item.typeName}.${item.path}${item.breaking ? ' · BREAKING' : ''}`,
			detail: item.summary,
			pickKind: 'impact',
			address: item.resourceAddress,
			typeName: item.typeName,
		}));
		picks.push({
			label: `$(output) ${l10n.t('Open Full Schema Diff Output')}`,
			description: l10n.t('+{0} / -{1} types · {2} path changes{3}', report.addedTypeCount, report.removedTypeCount, report.pathChangeCount, report.hasBreakingChanges ? ' · BREAKING' : ''),
			pickKind: 'openOutput',
		});

		const selected = await window.showQuickPick(picks, {
			title: l10n.t('Schema Upgrade Impact: {0} ({1} -> {2})', report.provider, report.fromVersion, report.toVersion),
			placeHolder: report.impactedArchitectureItems.length > 0
				? l10n.t('Select an impacted resource to inspect it in Canvas & source')
				: l10n.t('No resources in {0} are impacted by this upgrade', currentArchitectureName),
			matchOnDescription: true,
			matchOnDetail: true,
		});
		if (!selected) {
			return;
		}
		if (selected.pickKind === 'impact') {
			const targetNode = graph.nodes.find(node =>
				node.name === selected.address ||
				(node.resourceType === selected.typeName && selected.address.endsWith(`.${node.label}`))
			);
			if (targetNode) {
				canvas.selectNode(targetNode.id);
				if (targetNode.hasSource) {
					await openNodeSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, targetNode.id);
				}
				return;
			}
		}
		schemaDiffOutput.show(true);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.explainResource', async (arg?: unknown) => {
		const graph = provider.getGraph();
		if (!graph || graph.nodes.length === 0) {
			void window.showInformationMessage(l10n.t('Open an architecture before explaining a resource.'));
			return;
		}
		let nodeId: string | undefined;
		if (arg instanceof ResourceTreeItem) {
			nodeId = arg.node.id;
		} else if (typeof arg === 'string') {
			nodeId = arg;
		} else {
			nodeId = resolveNodeIdFromActiveEditor(graph);
		}
		if (!nodeId) {
			const picked = await window.showQuickPick(
				graph.nodes.map(node => ({
					label: node.label,
					description: `${node.resourceType ?? node.kind}${node.sourceFile ? ` · ${node.sourceFile}${node.sourceLine ? `:${node.sourceLine}` : ''}` : ''}`,
					nodeId: node.id,
				})),
				{
					title: l10n.t('Explain CloudForge Resource ({0})', currentArchitectureName),
					placeHolder: l10n.t('Choose a resource to inspect topology, cost, policy, and advisor guidance'),
					matchOnDescription: true,
				}
			);
			if (!picked) {
				return;
			}
			nodeId = picked.nodeId;
		}
		const snapshot = toCanvasSnapshot(graph, currentArchitectureName);
		const node = snapshot.nodes.find(item => item.id === nodeId);
		if (!node) {
			return;
		}
		let schema: FormSchema | undefined;
		if (node.resourceType) {
			const kind = node.kind === 'data' ? 'dataSource' : 'resource';
			schema = (await loadResourceSchema(kind, node.resourceType))
				?? lookupBundledSchema({ kind: node.kind, resourceType: node.resourceType });
		}
		const policyFindings = evaluateArchitecturePolicies(snapshot, {});
		const costEstimate = estimateArchitectureCost(createDraftDocument(snapshot));
		const explanation = explainResource(snapshot, node.id, {
			schema,
			policyFindings,
			costEstimate,
		});
		if (!explanation) {
			return;
		}
		const markdown = formatResourceExplanationMarkdown(explanation, currentArchitectureName);
		const doc = await workspace.openTextDocument({ content: markdown, language: 'markdown' });
		await window.showTextDocument(doc, { preview: true });
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.cancelValidation', () => {
		canvas.cancelValidation();
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.exportCanvas', () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before exporting a diagram or report.'));
			return;
		}
		canvas.openExport(toCanvasSnapshot(graph, currentArchitectureName));
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.importProviderSchema', async () => {
		const inspected = await callService<unknown>('inspectCatalogueSchemaFile', {});
		if (!inspected.ok) {
			if (inspected.error.code !== 'CANCELLED') {
				showServiceError(inspected.error);
			}
			return;
		}
		if (!isRecord(inspected.value) || typeof inspected.value.previewId !== 'string' || !Array.isArray(inspected.value.providers) || inspected.value.providers.length === 0) {
			void window.showErrorMessage(l10n.t('The selected schema file did not contain any supported providers.'));
			return;
		}
		const previewId = inspected.value.previewId;
		const providers: { address: string; resources: number; dataSources: number; lockVersion?: string }[] = [];
		for (const item of inspected.value.providers) {
			if (isRecord(item) && typeof item.address === 'string' && typeof item.resources === 'number' && typeof item.dataSources === 'number') {
				providers.push({
					address: item.address,
					resources: item.resources,
					dataSources: item.dataSources,
					lockVersion: typeof item.lockVersion === 'string' ? item.lockVersion : undefined,
				});
			}
		}
		if (providers.length === 0) {
			void window.showErrorMessage(l10n.t('The selected schema file did not contain any supported providers.'));
			return;
		}
		let chosen = providers[0];
		if (providers.length > 1) {
			const picked = await window.showQuickPick(
				providers.map(entry => ({
					label: entry.address,
					description: entry.lockVersion ? l10n.t('lock {0}', entry.lockVersion) : undefined,
					detail: l10n.t('{0} resources · {1} data sources', entry.resources, entry.dataSources),
					entry,
				})),
				{ title: l10n.t('Choose Provider to Import into CloudForge Catalogue') }
			);
			if (!picked) {
				return;
			}
			chosen = picked.entry;
		}
		const version = await window.showInputBox({
			title: l10n.t('Provider Release Version for {0}', chosen.address),
			value: chosen.lockVersion ?? '',
			placeHolder: '5.14.0',
			validateInput: text => /^[A-Za-z0-9._+-]+$/.test(text.trim()) ? undefined : l10n.t('Enter a provider release version such as 5.14.0.'),
		});
		if (!version) {
			return;
		}
		const enginePick = await window.showQuickPick(
			[
				{ label: 'OpenTofu', engineName: 'openTofu' as const, defaultVersion: '1.11.0' },
				{ label: 'Terraform', engineName: 'terraform' as const, defaultVersion: '1.15.8' },
			],
			{ title: l10n.t('Engine That Generated This Schema File') }
		);
		if (!enginePick) {
			return;
		}
		const engineVersion = await window.showInputBox({
			title: l10n.t('{0} Version', enginePick.label),
			value: enginePick.defaultVersion,
			validateInput: text => /^[A-Za-z0-9._+-]+$/.test(text.trim()) ? undefined : l10n.t('Enter an engine version such as {0}.', enginePick.defaultVersion),
		});
		if (!engineVersion) {
			return;
		}
		const imported = await callService<unknown>('importCatalogueSnapshot', {
			previewId,
			address: chosen.address,
			version: version.trim(),
			engineName: enginePick.engineName,
			engineVersion: engineVersion.trim(),
		});
		if (!imported.ok) {
			showServiceError(imported.error);
			return;
		}
		invalidateCatalogue();
		cachedLiveSchemas.clear();
		canvas.refreshCatalogueTypes();
		const graph = provider.getGraph();
		if (graph) {
			canvas.updateIfOpen(toCanvasSnapshot(graph, currentArchitectureName));
		}
		void window.showInformationMessage(
			l10n.t('Imported {0} {1} ({2} resources) into the CloudForge provider catalogue.', chosen.address, version.trim(), chosen.resources)
		);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.initArchitectureOffline', async () => {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture before running offline mirror initialization.'));
			return;
		}
		const outcome = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: l10n.t('CloudForge: Initializing {0} offline from local provider mirror…', currentArchitectureName),
				cancellable: false,
			},
			() => runArchitectureEngineInitOffline(graph.workspaceId, graph.architectureId, graph.sourceRevision)
		);
		if (!outcome.ok) {
			if (outcome.code === 'STALE_SOURCE') {
				await warnAfterStaleReload(graph);
				return;
			}
			void window.showWarningMessage(outcome.message);
			return;
		}
		const engineLabel = outcome.report.engine === 'openTofu' ? 'OpenTofu' : 'Terraform';
		if (outcome.report.status === 'initialized') {
			void window.showInformationMessage(
				l10n.t('{0} {1} offline init succeeded in {2} ms. {3}', engineLabel, outcome.report.engineVersion, outcome.report.durationMs, outcome.report.summary)
			);
		} else {
			void window.showWarningMessage(
				l10n.t('{0} {1} offline init failed (exit {2}): {3}', engineLabel, outcome.report.engineVersion, outcome.report.exitCode, outcome.report.summary)
			);
		}
	}));
	/** Downloads each provider version through the Rust service, then extracts its schema for this PC. */
	/** Version quick pick from the registry (cached); falls back to typing a version when offline. */
	async function pickProviderVersion(address: string): Promise<string | undefined> {
		const loaded = await window.withProgress({ location: ProgressLocation.Window, title: l10n.t('Loading {0} versions…', shortProviderName(address)) }, () => providersView.versionsFor(address));
		const model = providersView.current;
		const installed = new Set(model?.installed.find(row => row.address === address)?.versions.map(row => row.version) ?? []);
		const used = model?.project.find(row => row.address === address)?.version;
		const typeIt = l10n.t('Type a version…');
		if (loaded?.versions.length) {
			const picked = await window.showQuickPick([
				...loaded.versions.map((version, index) => ({
					label: version,
					description: [index === 0 ? l10n.t('latest') : '', version === used ? l10n.t('used by this project') : '', installed.has(version) ? l10n.t('downloaded') : ''].filter(Boolean).join(' · '),
				})),
				{ label: typeIt, description: '' },
			], {
				title: l10n.t('{0}: choose a version', shortProviderName(address)),
				placeHolder: loaded.stale ? l10n.t('Offline: showing the last list fetched from the registry') : l10n.t('Older projects can keep older versions side by side'),
				matchOnDescription: true,
			});
			if (!picked || picked.label !== typeIt) {
				return picked?.label;
			}
		}
		return (await window.showInputBox({
			title: l10n.t('{0}: version', shortProviderName(address)),
			prompt: loaded ? undefined : l10n.t('The registry could not be reached. Type an exact version, such as 3.116.0.'),
			value: used ?? '',
			validateInput: text => /^\d+\.\d+\.\d+([-+][A-Za-z0-9.-]+)?$/.test(text.trim()) ? undefined : l10n.t('Enter an exact version such as 3.116.0.'),
		}))?.trim();
	}

	const providerErrorMessage = (code: string) => code === 'WORKSPACE_UNAVAILABLE'
		? l10n.t('No usable OpenTofu or Terraform CLI was found on this PC.')
		: code === 'INVALID_STATE' ? l10n.t('That provider package is in use; try again shortly.') : errorMessage(code);
	async function downloadProviderVersions(items: readonly { readonly address: string; readonly version: string }[], platforms: readonly string[], options: { readonly quiet?: boolean } = {}): Promise<readonly string[]> {
		const failed: string[] = [];
		await window.withProgress({ location: ProgressLocation.Notification, title: l10n.t('Downloading providers'), cancellable: false }, async progress => {
			for (const [index, item] of items.entries()) {
				const label = `${shortProviderName(item.address)} ${item.version}`;
				progress.report({ message: l10n.t('{0} ({1} of {2})', label, index + 1, items.length), increment: index ? 100 / items.length : 0 });
				const downloadEngine = effectiveEngine(engineChoiceFor(provider.getGraph()?.architectureId));
				const downloaded = await callService<unknown>('downloadProviderPackage', { address: item.address, version: item.version, platforms: [...platforms], ...(downloadEngine ? { engine: downloadEngine } : {}) });
				if (!downloaded.ok && downloaded.error.code !== 'ALREADY_EXISTS') {
					failed.push(label + ': ' + providerErrorMessage(downloaded.error.code));
					continue;
				}
				if (platforms.includes(LOCAL_PLATFORM)) {
					progress.report({ message: l10n.t('Extracting the {0} schema…', label) });
					const extracted = await callService<unknown>('extractProviderSchemaFromMirror', { address: item.address, version: item.version });
					if (!extracted.ok) {
						failed.push(l10n.t('{0}: downloaded, but the schema could not be extracted ({1})', label, providerErrorMessage(extracted.error.code)));
					}
				}
			}
		});
		invalidateCatalogue();
		cachedLiveSchemas.clear();
		canvas.refreshCatalogueTypes();
		const graph = provider.getGraph();
		if (graph) {
			canvas.updateIfOpen(toCanvasSnapshot(graph, currentArchitectureName));
		}
		await providersView.refresh();
		if (options.quiet) {
			return failed;
		}
		if (failed.length) {
			void window.showWarningMessage(l10n.t('Some providers could not be prepared: {0}', failed.join('; ')));
		} else {
			void window.showInformationMessage(items.length === 1
				? l10n.t('{0} {1} is downloaded and its schema is ready.', shortProviderName(items[0].address), items[0].version)
				: l10n.t('{0} providers are downloaded and their schemas are ready.', items.length));
		}
		return failed;
	}

	/**
	 * Get Ready: one step from "Terraform on disk" to "schemas in Studio, init and plan done".
	 * Downloads locked-but-missing versions, picks the newest version that fits the constraint for
	 * providers with no lock entry (older projects), extracts schemas, runs offline init (creating
	 * the lock file only when there is none), then a credential-free plan. Every download and write
	 * goes through the Rust service; this function only orchestrates.
	 */
	async function getArchitectureReady(): Promise<void> {
		const graph = provider.getGraph();
		if (!graph) {
			void window.showInformationMessage(l10n.t('Open an architecture first, then run Get Ready.'));
			return;
		}
		await window.withProgress({ location: ProgressLocation.Window, title: l10n.t('Checking providers…') }, () => providersView.refresh());
		const model = providersView.current;
		if (!model?.hasArchitecture) {
			void window.showWarningMessage(l10n.t('The provider report for this architecture could not be read.'));
			return;
		}
		const showProviders = l10n.t('Show Providers');
		const reveal = (choice: string | undefined) => { if (choice === showProviders) { void commands.executeCommand('cloudforge.providers.focus'); } };
		const conflicts = model.project.filter(row => row.status === 'conflict');
		if (conflicts.length) {
			void window.showWarningMessage(
				l10n.t('Fix the version conflict for {0} first: the lock file and required_providers disagree.', conflicts.map(row => row.display).join(', ')),
				showProviders
			).then(reveal);
			return;
		}
		const installedFor = (address: string) => (model.installed.find(row => row.address === address)?.versions ?? []).filter(row => row.platforms.includes(LOCAL_PLATFORM));
		const downloads: { address: string; version: string }[] = [];
		const extracts: { address: string; version: string }[] = [];
		const steps: string[] = [];
		const problems: string[] = [];
		for (const row of model.project) {
			if (!row.address) {
				problems.push(l10n.t('{0} has no registry address', row.display));
				continue;
			}
			if (row.status === 'notDownloaded' && row.version) {
				downloads.push({ address: row.address, version: row.version });
				steps.push(l10n.t('Download {0} {1}', row.display, row.version));
			} else if (row.status === 'schemaNotExtracted' && row.version) {
				extracts.push({ address: row.address, version: row.version });
				steps.push(l10n.t('Extract the {0} {1} schema', row.display, row.version));
			} else if (row.status === 'unlocked') {
				const listed = await providersView.versionsFor(row.address);
				const local = installedFor(row.address).map(entry => entry.version);
				const picked = newestMatchingVersion(listed?.versions ?? [], row.constraint) ?? newestMatchingVersion(local, row.constraint);
				if (!picked) {
					problems.push(listed ? l10n.t('no {0} release fits {1}', row.display, row.constraint ?? '') : l10n.t('{0} versions could not be loaded (offline?)', row.display));
					continue;
				}
				const have = installedFor(row.address).find(entry => entry.version === picked);
				if (!have) {
					downloads.push({ address: row.address, version: picked });
					steps.push(row.constraint ? l10n.t('Download {0} {1}, the newest that fits {2}', row.display, picked, row.constraint) : l10n.t('Download {0} {1}, the latest', row.display, picked));
				} else if (!have.hasSchema) {
					extracts.push({ address: row.address, version: picked });
					steps.push(l10n.t('Extract the {0} {1} schema', row.display, picked));
				}
			}
		}
		if (problems.length) {
			void window.showWarningMessage(l10n.t('Get Ready stopped: {0}.', problems.join('; ')), showProviders).then(reveal);
			return;
		}
		const creatingLock = model.lockState === 'absent' && model.project.length > 0;
		steps.push(creatingLock ? l10n.t('Initialize offline and create .terraform.lock.hcl') : l10n.t('Initialize offline from the local provider mirror'));
		steps.push(l10n.t('Run a credential-free plan'));
		const go = l10n.t('Get Ready');
		const noPlan = l10n.t('Without Plan');
		const choice = await window.showInformationMessage(
			l10n.t('Get {0} ready?', currentArchitectureName),
			{ modal: true, detail: steps.map((step, index) => `${index + 1}. ${step}`).join('\n') },
			go, noPlan
		);
		if (choice !== go && choice !== noPlan) {
			return;
		}
		if (downloads.length) {
			const failed = await downloadProviderVersions(downloads, [LOCAL_PLATFORM], { quiet: true });
			if (failed.length) {
				void window.showWarningMessage(l10n.t('Get Ready stopped: {0}', failed.join('; ')), showProviders).then(reveal);
				return;
			}
		}
		for (const item of extracts) {
			const extracted = await window.withProgress(
				{ location: ProgressLocation.Notification, title: l10n.t('Extracting the {0} {1} schema…', shortProviderName(item.address), item.version) },
				() => callService<unknown>('extractProviderSchemaFromMirror', { address: item.address, version: item.version })
			);
			if (!extracted.ok) {
				void window.showWarningMessage(l10n.t('Get Ready stopped: the {0} schema could not be extracted ({1}).', shortProviderName(item.address), providerErrorMessage(extracted.error.code)), showProviders).then(reveal);
				return;
			}
		}
		if (extracts.length) {
			invalidateCatalogue();
			cachedLiveSchemas.clear();
			canvas.refreshCatalogueTypes();
		}
		const current = provider.getGraph();
		if (!current || current.architectureId !== graph.architectureId) {
			return;
		}
		const init = await window.withProgress(
			{ location: ProgressLocation.Notification, title: l10n.t('CloudForge: Initializing {0} offline…', currentArchitectureName) },
			() => runArchitectureEngineInitOffline(current.workspaceId, current.architectureId, current.sourceRevision, undefined, creatingLock)
		);
		if (!init.ok) {
			if (init.code === 'STALE_SOURCE') {
				await warnAfterStaleReload(current);
				return;
			}
			void window.showWarningMessage(init.message, showProviders).then(reveal);
			return;
		}
		if (init.report.status !== 'initialized') {
			const engineLabel = init.report.engine === 'openTofu' ? 'OpenTofu' : 'Terraform';
			void window.showWarningMessage(l10n.t('{0} offline init failed (exit {1}): {2}', engineLabel, init.report.exitCode, init.report.summary), showProviders).then(reveal);
			return;
		}
		// A new lock file changes the source revision, so reload before planning.
		const refreshed = await showGraph(provider, treeView, current.workspaceId, current.architectureId) ?? current;
		updateStatusBar(refreshed);
		syncProblems(refreshed);
		canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
		void providersView.refresh();
		if (choice === noPlan) {
			void window.showInformationMessage(init.report.lockFileCreated
				? l10n.t('{0} is ready: schemas are in Studio, the lock file was created and offline init succeeded.', currentArchitectureName)
				: l10n.t('{0} is ready: schemas are in Studio and offline init succeeded.', currentArchitectureName));
			return;
		}
		await runAndPresentLocalPlan(refreshed);
	}

	const providerPromptsShown = new Set<string>();
	/** Auto-detect: once per architecture revision, offer to fetch locked providers that are missing. */
	function offerMissingProviders(model: ProvidersModel | undefined): void {
		const graph = provider.getGraph();
		const missing = model?.project.filter(row => row.address && (row.status === 'notDownloaded' && row.version || row.status === 'unlocked')) ?? [];
		if (!graph || !missing.length) {
			return;
		}
		const promptKey = graph.architectureId + ':' + missing.map(row => row.address + '@' + row.version).join(',');
		if (providerPromptsShown.has(promptKey)) {
			return;
		}
		providerPromptsShown.add(promptKey);
		const names = missing.slice(0, 3).map(row => row.version ? `${row.display} ${row.version}` : row.constraint ? `${row.display} ${row.constraint}` : row.display).join(', ') + (missing.length > 3 ? l10n.t(' and {0} more', missing.length - 3) : '');
		const ready = l10n.t('Get Ready');
		const show = l10n.t('Show Providers');
		void window.showInformationMessage(
			missing.some(row => row.status === 'unlocked')
				? l10n.t('This architecture uses {0} and has no lock file yet. Get Ready downloads matching versions, creates the lock file offline and runs a plan.', names)
				: l10n.t('This architecture uses {0}. Get Ready downloads them so Studio shows the matching fields, then runs init and plan offline.', names),
			ready, show, l10n.t('Not Now')
		).then(choice => {
			if (choice === ready) {
				void getArchitectureReady();
			} else if (choice === show) {
				void commands.executeCommand('cloudforge.providers.focus');
			}
		});
	}

	const providersView = new ProvidersViewProvider(async () => {
		const listed = await callService<unknown>('listMirrorPackages', {});
		if (!listed.ok) {
			return undefined;
		}
		const inventory = parseMirrorInventory(listed.value);
		invalidateCatalogue();
		const snapshots = await loadCatalogueSnapshots();
		const graph = provider.getGraph();
		const report = graph ? await inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision) : undefined;
		return buildProvidersModel({ report, packages: inventory.ok ? inventory.value.packages : [], snapshots });
	}, async (address, refresh) => {
		const result = await callService<unknown>('listProviderVersions', { address, ...(refresh ? { refresh: true } : {}) });
		return result.ok ? parseProviderVersions(result.value) : undefined;
	}, context);
	const checkedUpgradeRecovery = new Set<string>();
	const checkInterruptedUpgradeJournal = (graph: ArchitectureGraph | undefined): void => {
		if (!graph) {
			return;
		}
		const key = `${graph.workspaceId}:${graph.architectureId}`;
		if (checkedUpgradeRecovery.has(key)) {
			return;
		}
		checkedUpgradeRecovery.add(key);
		void (async () => {
			const result = await callService<unknown>('recoverUpgradeJournal', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
			});
			if (!result.ok) {
				return;
			}
			const recovery = parseUpgradeJournalRecovery(result.value);
			if (!recovery?.recovered) {
				return;
			}
			const current = provider.getGraph();
			if (current?.workspaceId === graph.workspaceId && current.architectureId === graph.architectureId) {
				const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
				if (refreshed) {
					updateStatusBar(refreshed);
					syncProblems(refreshed);
					canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
				}
			}
			void providersView.refresh();
			void window.showInformationMessage(
				l10n.t('Recovered an interrupted provider upgrade for {0} and restored {1} file(s): {2}.', currentArchitectureName, recovery.restoredFiles.length, recovery.restoredFiles.join(', '))
			);
		})();
	};
	const providersTree = window.createTreeView('cloudforge.providers', { treeDataProvider: providersView.sectionProvider('project') });
	const providersInstalledTree = window.createTreeView('cloudforge.providers.installed', { treeDataProvider: providersView.sectionProvider('installed'), showCollapseAll: true });
	const providersTerraformTree = window.createTreeView('cloudforge.providers.terraformRegistry', { treeDataProvider: providersView.sectionProvider('terraformRegistry'), showCollapseAll: true });
	const providersOpenTofuTree = window.createTreeView('cloudforge.providers.opentofuRegistry', { treeDataProvider: providersView.sectionProvider('opentofuRegistry'), showCollapseAll: true });
	const providerLibrary = new ProviderLibraryPanel(context, providersView);
	context.subscriptions.push(
		providersTree,
		providersInstalledTree,
		providersTerraformTree,
		providersOpenTofuTree,
		providerLibrary,
		commands.registerCommand('cloudforge.openProviderLibrary', () => providerLibrary.show()),
		providersView.onDidChangeModel(model => {
			offerMissingProviders(model);
			providersTree.badge = model?.attentionCount
				? { value: model.attentionCount, tooltip: l10n.t('{0} providers need attention in this architecture', model.attentionCount) }
				: undefined;
		}),
		provider.onDidChangeTreeData(() => {
			void providersView.refresh();
			checkInterruptedUpgradeJournal(provider.getGraph());
		}),
		commands.registerCommand('cloudforge.providers.refresh', () => { providersView.refreshVersions(); return providersView.refresh(); }),
		commands.registerCommand('cloudforge.providers.extractSchema', async (node?: ProvidersNode) => {
			const target = node?.type === 'project' || node?.type === 'version' ? node.row : undefined;
			await commands.executeCommand('cloudforge.extractMirrorSchema', target?.address && target.version ? { address: target.address, version: target.version, platform: LOCAL_PLATFORM } : undefined);
		}),
		commands.registerCommand('cloudforge.providers.download', async (node?: ProvidersNode) => {
			// Where the click came from decides what is already known: address, and maybe an exact version.
			const known: { address?: string; version?: string } =
				node?.type === 'browseVersion' ? { address: node.address, version: node.version }
					: node?.type === 'project' && node.row.status === 'notDownloaded' ? { address: node.row.address, version: node.row.version }
						: node?.type === 'project' || node?.type === 'version' ? { address: node.row.address }
							: node?.type === 'provider' ? { address: node.row.address }
								: node?.type === 'browseProvider' ? { address: node.provider.address }
									: {};
			const address = known.address ?? (await window.showInputBox({
				title: l10n.t('Download Provider: Address'),
				prompt: l10n.t('Full registry address, such as registry.terraform.io/hashicorp/azurerm'),
				value: 'registry.terraform.io/hashicorp/',
				validateInput: text => isProviderAddress(text.trim()) ? undefined : l10n.t('Enter hostname/namespace/type, such as registry.terraform.io/hashicorp/azurerm.'),
			}))?.trim().toLowerCase();
			if (!address) {
				return;
			}
			const version = known.version ?? await pickProviderVersion(address);
			if (!version) {
				return;
			}
			const platforms = await window.showQuickPick([
				{ label: 'windows_amd64', description: l10n.t('This PC: schema, init and plan'), picked: true },
				{ label: 'linux_amd64', description: l10n.t('CI and portable exports') },
			], { title: l10n.t('Download {0} {1} for', shortProviderName(address), version), canPickMany: true });
			if (!platforms?.length) {
				return;
			}
			providersView.addBrowseProvider(address);
			await downloadProviderVersions([{ address, version }], platforms.map(item => item.label));
		}),
		commands.registerCommand('cloudforge.providers.changeVersion', (node?: ProvidersNode) => commands.executeCommand('cloudforge.providers.download', node?.type === 'project' && node.row.address ? { type: 'browseProvider', provider: { address: node.row.address, label: node.row.display, description: node.row.display } } : node)),
		commands.registerCommand('cloudforge.providers.browseOther', async (defaultHost?: KnownRegistryHost) => {
			const host: KnownRegistryHost = typeof defaultHost === 'string' && isKnownRegistryHost(defaultHost) ? defaultHost : TERRAFORM_REGISTRY_HOST;
			const address = (await window.showInputBox({
				title: l10n.t('Browse Another Provider ({0})', registryDisplayName(host)),
				prompt: l10n.t('Full registry address, such as {0}/mongodb/mongodbatlas', host),
				value: `${host}/`,
				validateInput: text => isProviderAddress(text.trim()) ? undefined : l10n.t('Enter hostname/namespace/type.'),
			}))?.trim().toLowerCase();
			if (address) {
				providersView.addBrowseProvider(address);
			}
			return address;
		}),
		commands.registerCommand('cloudforge.providers.browseOtherOpenTofu', () => commands.executeCommand('cloudforge.providers.browseOther', OPENTOFU_REGISTRY_HOST)),
		commands.registerCommand('cloudforge.providers.refreshVersions', (node?: ProvidersNode) => {
			providersView.refreshVersions(node?.type === 'browseProvider' ? node.provider.address : undefined);
		}),
		commands.registerCommand('cloudforge.providers.importArchive', (node?: ProvidersNode) => {
			const target = node?.type === 'project' || node?.type === 'version' ? node.row : undefined;
			return commands.executeCommand('cloudforge.importMirrorPackage', target?.address ? { address: target.address, version: target.version, platform: LOCAL_PLATFORM } : undefined);
		}),
		commands.registerCommand('cloudforge.providers.downloadMissing', async () => {
			const missing = providersView.current?.project.filter(row => row.status === 'notDownloaded' && row.address && row.version) ?? [];
			if (!missing.length) {
				void window.showInformationMessage(l10n.t('Every locked provider in this architecture is already downloaded.'));
				return;
			}
			await downloadProviderVersions(missing.map(row => ({ address: row.address!, version: row.version! })), [LOCAL_PLATFORM]);
		}),
		commands.registerCommand('cloudforge.providers.remove', async (node?: ProvidersNode) => {
			if (node?.type !== 'version' || node.row.schemaOnly) {
				return;
			}
			const row = node.row;
			const platforms = row.platforms.length > 1
				? (await window.showQuickPick(row.platforms, { title: l10n.t('Remove {0} {1}', shortProviderName(row.address), row.version), placeHolder: l10n.t('Choose the platform package to remove') }))
				: row.platforms[0];
			if (platforms) {
				await confirmAndEvictMirrorPackage(offlineMirrorHost, { address: row.address, version: row.version, platform: platforms });
			}
		}),
		commands.registerCommand('cloudforge.providers.openRegistry', async (node?: ProvidersNode) => {
			const address = node?.type === 'project' || node?.type === 'version' || node?.type === 'provider'
				? node.row.address
				: node?.type === 'browseProvider'
					? node.provider.address
					: node?.type === 'browseVersion'
						? node.address
						: undefined;
			const version = node?.type === 'project' || node?.type === 'version'
				? node.row.version
				: node?.type === 'browseVersion'
					? node.version
					: undefined;
			const url = address ? registryPageUrl(address, version) : undefined;
			if (url) {
				await env.openExternal(Uri.parse(url));
			}
		}),
		commands.registerCommand('cloudforge.providers.verify', () => commands.executeCommand('cloudforge.verifyMirrorIntegrity')),
		commands.registerCommand('cloudforge.providers.initOffline', () => commands.executeCommand('cloudforge.initArchitectureOffline')),
		commands.registerCommand('cloudforge.getReady', () => getArchitectureReady()),
		commands.registerCommand('cloudforge.providers.importSchemaFile', async () => {
			await commands.executeCommand('cloudforge.importProviderSchema');
			void providersView.refresh();
		}),
		commands.registerCommand('cloudforge.formatArchitecture', async () => {
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture before formatting Terraform files.'));
				return;
			}
			const checkResult = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Checking Terraform formatting for {0}…', currentArchitectureName),
					cancellable: false,
				},
				() => callService<unknown>('runEngineFmt', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
					mode: 'check',
				})
			);
			if (!checkResult.ok) {
				showServiceError(checkResult.error);
				return;
			}
			const checked = parseEngineFmtResult(checkResult.value);
			if (!checked) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected engine formatting response.'));
				return;
			}
			if (checked.formatted || checked.changedFiles.length === 0) {
				void window.showInformationMessage(formatEngineFmtSummary(checked));
				return;
			}
			const applyLabel = l10n.t('Format {0} File(s)', checked.changedFiles.length);
			const choice = await window.showInformationMessage(formatEngineFmtSummary(checked), { modal: true }, applyLabel);
			if (choice !== applyLabel) {
				return;
			}
			const applyResult = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Formatting {0} Terraform file(s)…', checked.changedFiles.length),
					cancellable: false,
				},
				() => callService<unknown>('runEngineFmt', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
					engine: checked.engine,
					mode: 'apply',
				})
			);
			if (!applyResult.ok) {
				showServiceError(applyResult.error);
				return;
			}
			const applied = parseEngineFmtResult(applyResult.value);
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
			}
			void window.showInformationMessage(applied ? formatEngineFmtSummary(applied) : l10n.t('Formatted Terraform files for {0}.', currentArchitectureName));
		}),
		commands.registerCommand('cloudforge.exportPortableBundle', async () => {
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture before exporting a portable Terraform bundle.'));
				return;
			}
			const exportKind = await window.showQuickPick(
				[
					{
						label: `$(file-zip) ${l10n.t('Portable Terraform ZIP (.zip)')}`,
						description: l10n.t('Recommended'),
						detail: l10n.t('Clean, secret-free Terraform/OpenTofu archive ready to share or run in CI.'),
						format: 'zip' as const,
						includeCloudForgeProject: false,
					},
					{
						label: `$(package) ${l10n.t('CloudForge Project ZIP (.zip)')}`,
						detail: l10n.t('Verbatim Terraform, local modules, and CloudForge project & canvas layout, secret-free.'),
						format: 'zip' as const,
						includeCloudForgeProject: true,
					},
					{
						label: `$(folder) ${l10n.t('Portable Terraform Folder')}`,
						detail: l10n.t('Secret-free Terraform/OpenTofu directory export.'),
						format: 'directory' as const,
						includeCloudForgeProject: false,
					},
				],
				{
					title: l10n.t('Export Portable Terraform ({0})', currentArchitectureName),
					placeHolder: l10n.t('Choose an export format'),
				}
			);
			if (!exportKind) {
				return;
			}
			const defaultName = `${sanitizeExportStem(currentArchitectureName)}-bundle`;
			const bundleName = await window.showInputBox({
				title: l10n.t('Export Portable Terraform ({0})', currentArchitectureName),
				prompt: exportKind.format === 'zip'
					? l10n.t('Enter a name for the exported secret-free .zip archive (without .zip). Next, choose the destination folder.')
					: l10n.t('Enter a folder name for the exported secret-free Terraform bundle. Next, choose the destination folder.'),
				value: defaultName,
				validateInput: value => isValidBundleName(value)
					? undefined
					: l10n.t('Use a single folder name without slashes, leading dots, or reserved Windows names.'),
			});
			if (!bundleName) {
				return;
			}
			const exported = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Exporting portable bundle "{0}"…', bundleName.trim()),
					cancellable: false,
				},
				() => callService<unknown>('exportPortableBundle', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
					bundleName: bundleName.trim(),
					format: exportKind.format,
					includeCloudForgeProject: exportKind.includeCloudForgeProject,
				})
			);
			if (!exported.ok) {
				if (exported.error.code === 'CANCELLED') {
					return;
				}
				showServiceError(exported.error);
				return;
			}
			const parsed = parsePortableBundleExport(exported.value);
			if (!parsed) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected portable bundle export result.'));
				return;
			}
			const viewManifestLabel = l10n.t('View Export Summary');
			const choice = await window.showInformationMessage(
				l10n.t('Exported portable bundle "{0}" ({1} files, {2} excluded artifacts, sha256 {3}).', parsed.bundleName, parsed.fileCount, parsed.excludedCount, parsed.bundleSha256.slice(0, 12)),
				viewManifestLabel
			);
			if (choice === viewManifestLabel) {
				const doc = await workspace.openTextDocument({
					content: formatPortableBundleSummaryMarkdown(parsed, currentArchitectureName),
					language: 'markdown',
				});
				await window.showTextDocument(doc, { preview: true });
			}
		}),
		commands.registerCommand('cloudforge.upgradeProvider', async (node?: ProvidersNode) => {
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture before upgrading a provider version.'));
				return;
			}
			let providerAddress = node?.type === 'project' ? node.row.address : undefined;
			let currentVersion = node?.type === 'project' ? node.row.version : undefined;
			if (!providerAddress) {
				const depReport = await inspectArchitectureDependencies(graph.workspaceId, graph.architectureId, graph.sourceRevision);
				const candidates = (depReport?.providers ?? []).filter(item => !!item.address);
				if (candidates.length === 0) {
					void window.showInformationMessage(l10n.t('No declared Terraform providers were found in {0}.', currentArchitectureName));
					return;
				}
				const pickedProvider = await window.showQuickPick(
					candidates.map(item => ({
						label: item.display,
						description: item.lockedVersion ? l10n.t('locked {0}', item.lockedVersion) : l10n.t('unlocked'),
						detail: item.address,
						item,
					})),
					{
						title: l10n.t('Upgrade Provider Version ({0})', currentArchitectureName),
						placeHolder: l10n.t('Select a provider declared in required_providers'),
					}
				);
				if (!pickedProvider?.item.address) {
					return;
				}
				providerAddress = pickedProvider.item.address;
				currentVersion = pickedProvider.item.lockedVersion ?? undefined;
			}

			const versionList = await providersView.versionsFor(providerAddress).catch(() => undefined);
			const customSentinel = '__custom__';
			let targetVersion: string | undefined;
			if (versionList && versionList.versions.length > 0) {
				const picks = [
					...versionList.versions.slice(0, 25).map((version, index) => ({
						label: version,
						description: [
							...(index === 0 ? [l10n.t('latest')] : []),
							...(version === currentVersion ? [l10n.t('current')] : []),
						].join(' · '),
						value: version,
					})),
					{ label: l10n.t('Enter another version…'), description: 'major.minor.patch', value: customSentinel },
				];
				const pickedVersion = await window.showQuickPick(picks, {
					title: l10n.t('Target Version for {0}', providerAddress),
					placeHolder: currentVersion
						? l10n.t('Current version: {0}. Choose the target provider release.', currentVersion)
						: l10n.t('Choose the target provider release.'),
				});
				if (!pickedVersion) {
					return;
				}
				targetVersion = pickedVersion.value === customSentinel ? undefined : pickedVersion.value;
			}
			if (!targetVersion) {
				targetVersion = await window.showInputBox({
					title: l10n.t('Target Version for {0}', providerAddress),
					prompt: l10n.t('Enter a stable provider release version (major.minor.patch).'),
					placeHolder: '5.14.0',
					validateInput: value => isValidSemverVersion(value)
						? undefined
						: l10n.t('Enter a stable semantic version such as 5.14.0.'),
				});
				if (!targetVersion) {
					return;
				}
			}

			const constraintInput = await window.showInputBox({
				title: l10n.t('Version Constraint for {0}', providerAddress),
				prompt: l10n.t('Confirm or edit the required_providers version constraint.'),
				value: defaultUpgradeConstraint(targetVersion),
				validateInput: value => value.trim().length > 0 && value.length <= 128 && !/["\\\u0000-\u001f\u007f]/.test(value)
					? undefined
					: l10n.t('Enter a valid Terraform version constraint (for example ~> 5.14).'),
			});
			if (!constraintInput) {
				return;
			}

			const previewResult = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Previewing upgrade of {0} to {1}…', providerAddress, targetVersion),
					cancellable: false,
				},
				() => callService<unknown>('previewProviderUpgrade', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: graph.sourceRevision,
					providerAddress,
					targetVersion: targetVersion.trim(),
					targetConstraint: constraintInput.trim(),
				})
			);
			if (!previewResult.ok) {
				showServiceError(previewResult.error);
				return;
			}
			const preview = parseProviderUpgradePreview(previewResult.value);
			if (!preview) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected provider upgrade preview.'));
				return;
			}

			const doc = await workspace.openTextDocument({
				content: formatProviderUpgradePreviewMarkdown(preview, currentArchitectureName),
				language: 'markdown',
			});
			await window.showTextDocument(doc, { preview: true });

			const applyLabel = preview.hasArchitectureBreakingChanges
				? l10n.t('Apply Upgrade (Breaking Changes Detected)')
				: l10n.t('Apply Provider Upgrade');
			const summary = preview.hasArchitectureBreakingChanges
				? l10n.t('Upgrade {0} to {1} ({2})? Breaking schema changes affect resources in {3}. Review the preview document first.', preview.providerAddress, preview.targetVersion, preview.targetConstraint, currentArchitectureName)
				: l10n.t('Apply upgrade of {0} to {1} ({2}) across {3} file(s)?', preview.providerAddress, preview.targetVersion, preview.targetConstraint, preview.fileChanges.length);
			const confirm = await window.showInformationMessage(summary, { modal: true }, applyLabel);
			if (confirm !== applyLabel) {
				return;
			}

			const applyResult = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Applying transactional provider upgrade…'),
					cancellable: false,
				},
				() => callService<unknown>('applyProviderUpgrade', {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					expectedSourceRevision: preview.sourceRevision,
					proposalId: preview.proposalId,
				})
			);
			if (!applyResult.ok) {
				showServiceError(applyResult.error);
				return;
			}
			const applied = parseProviderUpgradeApply(applyResult.value);
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
			}
			void providersView.refresh();

			const getReadyLabel = l10n.t('Run Get Ready');
			const doneChoice = await window.showInformationMessage(
				applied
					? l10n.t('Upgraded {0} ({1} updated · rev {2}). Run Get Ready to download the new provider and refresh .terraform.lock.hcl.', preview.providerAddress, applied.updatedFiles.join(', '), applied.newSourceRevision.slice(0, 8))
					: l10n.t('Applied provider upgrade for {0}.', preview.providerAddress),
				getReadyLabel
			);
			if (doneChoice === getReadyLabel) {
				await commands.executeCommand('cloudforge.getReady');
			}
		}),
		commands.registerCommand('cloudforge.recoverProviderUpgrade', async () => {
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture before checking for an interrupted provider upgrade.'));
				return;
			}
			const result = await callService<unknown>('recoverUpgradeJournal', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
			});
			if (!result.ok) {
				showServiceError(result.error);
				return;
			}
			const recovery = parseUpgradeJournalRecovery(result.value);
			if (!recovery) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected upgrade recovery response.'));
				return;
			}
			if (!recovery.recovered) {
				void window.showInformationMessage(l10n.t('No interrupted provider upgrade journal was found for {0}.', currentArchitectureName));
				return;
			}
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName));
			}
			void providersView.refresh();
			void window.showInformationMessage(
				l10n.t('Recovered interrupted provider upgrade and restored {0} file(s): {1}.', recovery.restoredFiles.length, recovery.restoredFiles.join(', '))
			);
		}),
		commands.registerCommand('cloudforge.restoreFromHistory', async (rawSnapshotId?: unknown) => {
			// The History tab passes the chosen copy's ID; the command palette opens a picker instead.
			const requestedId = isOpaqueRecoveryId(rawSnapshotId) ? rawSnapshotId : undefined;
			const graph = provider.getGraph();
			if (!graph) {
				void window.showInformationMessage(l10n.t('Open an architecture before restoring a file from history.'));
				return;
			}
			// A restore writes disk files, so unsaved Studio edits or open editor buffers must not be left behind.
			if (canvas.hasSaveInFlight(graph)) {
				void window.showWarningMessage(l10n.t('Wait for the save to finish before restoring a file from history.'));
				return;
			}
			if (canvas.hasUnsavedChangesFor(graph)) {
				void window.showWarningMessage(l10n.t('Save the Studio changes to Terraform or discard them before restoring a file from history.'));
				return;
			}
			if (dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl')) {
				void window.showWarningMessage(l10n.t('Save or discard unsaved Terraform editor changes before restoring a file from history.'));
				return;
			}
			const listResult = await callService<unknown>('listRecoverySnapshots', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
			});
			if (!listResult.ok) {
				showServiceError(listResult.error);
				return;
			}
			const snapshots = parseRecoverySnapshots(listResult.value);
			if (!snapshots) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected recovery history.'));
				return;
			}
			if (snapshots.length === 0) {
				void window.showInformationMessage(l10n.t('No saved history for {0} yet. CloudForge keeps a copy of a file each time the canvas saves over it.', currentArchitectureName));
				return;
			}
			const requested = requestedId === undefined ? undefined : snapshots.find(snapshot => snapshot.snapshotId === requestedId);
			if (requestedId !== undefined && !requested) {
				void window.showInformationMessage(l10n.t('That saved copy is no longer available. Refresh the History list and try again.'));
				return;
			}
			const picked = requested ? { description: new Date(requested.createdAt).toLocaleString(), snapshot: requested } : await window.showQuickPick(
				snapshots.map(snapshot => ({
					label: snapshot.fileName,
					description: new Date(snapshot.createdAt).toLocaleString(),
					detail: l10n.t('{0} bytes · {1}', snapshot.bytes, snapshot.sha256.slice(0, 8)),
					snapshot,
				})),
				{
					title: l10n.t('Restore from History ({0})', currentArchitectureName),
					placeHolder: l10n.t('Choose the saved copy to restore. The copy is from just before that save.'),
					matchOnDescription: true,
				}
			);
			if (!picked) {
				return;
			}
			const previewResult = await callService<unknown>('previewRestoreSnapshot', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: graph.sourceRevision,
				snapshotId: picked.snapshot.snapshotId,
			});
			if (!previewResult.ok) {
				showServiceError(previewResult.error);
				return;
			}
			const preview = parseRestoreSnapshotPreview(previewResult.value);
			if (!preview || preview.snapshotId !== picked.snapshot.snapshotId) {
				void window.showErrorMessage(l10n.t('CloudForge received an unexpected restore preview.'));
				return;
			}
			const restoreLabel = l10n.t('Restore');
			const confirm = await window.showWarningMessage(
				preview.created
					? l10n.t('Restore {0} from {1}? The file no longer exists and will be created ({2} lines).', preview.fileName, picked.description, preview.addedLines)
					: l10n.t('Restore {0} from {1}? {2} line(s) added, {3} removed. The current file is kept in history, so you can undo this with another restore.', preview.fileName, picked.description, preview.addedLines, preview.removedLines),
				{ modal: true },
				restoreLabel
			);
			if (confirm !== restoreLabel) {
				return;
			}
			const applyResult = await callService<unknown>('applyRestoreSnapshot', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: preview.sourceRevision,
				snapshotId: preview.snapshotId,
				previewToken: preview.previewToken,
			});
			if (!applyResult.ok) {
				showServiceError(applyResult.error);
				return;
			}
			const applied = parseRestoreSnapshotApply(applyResult.value);
			// The canvas re-reads the files. Undo starts from this restored graph so a later undo cannot put the old file back over it.
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName), { historyCheckpoint: true });
			}
			void window.showInformationMessage(l10n.t('Restored {0}.', applied?.fileName ?? preview.fileName));
		}),
	);
	forgeHistory = activateForgeHistory(context, {
		registerTimeline: false,
		getScope: () => {
			const graph = provider.getGraph();
			if (!graph) {
				return undefined;
			}
			return { workspaceId: graph.workspaceId, architectureId: graph.architectureId, architectureName: currentArchitectureName };
		},
		onDidChangeScope: listener => provider.onDidChangeGraph(listener),
		findArchitecture: filePath => {
			const folder = architectureFolderName(filePath);
			const project = projectControllerRef.current?.current;
			if (!folder || !project) {
				return undefined;
			}
			const match = project.architectures.find(item => item.displayName.toLowerCase() === folder.toLowerCase());
			if (!match) {
				return undefined;
			}
			return { workspaceId: project.workspaceId, architectureId: match.architectureId, architectureName: match.displayName };
		},
		listSnapshots: async (workspaceId, architectureId) => {
			const listed = await callService<unknown>('listRecoverySnapshots', { workspaceId, architectureId });
			return listed.ok ? parseRecoverySnapshots(listed.value) : undefined;
		},
		blockReason: () => {
			const graph = provider.getGraph();
			if (!graph) {
				return l10n.t('Open an architecture before reverting history.');
			}
			if (canvas.hasSaveInFlight(graph)) {
				return l10n.t('Wait for the save to finish before reverting history.');
			}
			if (canvas.hasUnsavedChangesFor(graph)) {
				return l10n.t('Save or discard Studio changes before reverting history.');
			}
			if (dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl')) {
				return l10n.t('Save or discard unsaved Terraform editor changes before reverting history.');
			}
			return undefined;
		},
		restoreSnapshot: async snapshotId => {
			const graph = provider.getGraph();
			if (!graph) {
				return { ok: false, message: l10n.t('Open an architecture before restoring history.') };
			}
			const previewResult = await callService<unknown>('previewRestoreSnapshot', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: graph.sourceRevision,
				snapshotId,
			});
			if (!previewResult.ok) {
				return { ok: false, message: errorMessage(previewResult.error.code) };
			}
			const preview = parseRestoreSnapshotPreview(previewResult.value);
			if (!preview || preview.snapshotId !== snapshotId) {
				return { ok: false, message: l10n.t('CloudForge received an unexpected restore preview.') };
			}
			const applyResult = await callService<unknown>('applyRestoreSnapshot', {
				workspaceId: graph.workspaceId,
				architectureId: graph.architectureId,
				expectedSourceRevision: preview.sourceRevision,
				snapshotId: preview.snapshotId,
				previewToken: preview.previewToken,
			});
			if (!applyResult.ok) {
				return { ok: false, message: errorMessage(applyResult.error.code) };
			}
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName), { historyCheckpoint: true });
			}
			return { ok: true };
		},
		deleteCreatedFile: async fileName => {
			const folder = projectControllerRef.current?.projectFolder();
			if (!folder || !isPathComponent(currentArchitectureName) || !isSafeHistoryFile(fileName)) {
				return { ok: false, message: l10n.t('CloudForge will not remove {0}.', fileName) };
			}
			const uri = Uri.joinPath(folder, 'architectures', currentArchitectureName, fileName);
			let bytes: Uint8Array;
			try {
				bytes = await workspace.fs.readFile(uri);
			} catch {
				return { ok: true, bytes: new Uint8Array() };
			}
			try {
				await workspace.fs.delete(uri);
			} catch {
				return { ok: false, message: l10n.t('CloudForge could not remove {0}.', fileName) };
			}
			return { ok: true, bytes };
		},
		writeFileBack: async (fileName, bytes) => {
			const folder = projectControllerRef.current?.projectFolder();
			if (!folder || !isPathComponent(currentArchitectureName) || !isSafeHistoryFile(fileName)) {
				return { ok: false, message: l10n.t('CloudForge will not write {0}.', fileName) };
			}
			try {
				await workspace.fs.writeFile(Uri.joinPath(folder, 'architectures', currentArchitectureName, fileName), bytes);
			} catch {
				return { ok: false, message: l10n.t('CloudForge could not write {0}.', fileName) };
			}
			return { ok: true };
		},
		onChanged: async () => {
			const graph = provider.getGraph();
			if (!graph) {
				return;
			}
			const refreshed = await showGraph(provider, treeView, graph.workspaceId, graph.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName), { historyCheckpoint: true });
			}
			restoreCenter?.refresh();
		},
	});
	const historyDiff = new HistoryDiffProvider();
	// Restore Center revision files open on demand in diff and changes editors (read-only).
	historyDiff.setRevisionReader(async file => {
		const result = await revisionService.readFile({ workspaceId: file.workspaceId, architectureId: file.architectureId }, file.revisionId, file.fileName);
		return result.ok ? result.value : undefined;
	});
	context.subscriptions.push(historyDiff);
	revealHistoryFile = async (architectureId, fileName, stepId) => {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const folder = controller?.projectFolder();
		const architecture = project?.architectures.find(item => item.architectureId === architectureId);
		if (!folder || !project || !architecture || architecture.source !== 'local' || !isPathComponent(architecture.displayName) || !isSafeHistoryFile(fileName)) {
			return;
		}
		const uri = Uri.joinPath(folder, 'architectures', architecture.displayName, fileName);
		const openCurrent = async () => {
			try {
				await workspace.fs.stat(uri);
			} catch {
				void window.showInformationMessage(l10n.t('{0} is not in {1} now.', fileName, architecture.displayName));
				return;
			}
			await window.showTextDocument(uri, { preview: true });
		};
		if (!stepId) {
			await openCurrent();
			return;
		}
		const listed = await callService<unknown>('listRecoverySnapshots', { workspaceId: project.workspaceId, architectureId });
		const snapshots = listed.ok ? parseRecoverySnapshots(listed.value) : undefined;
		if (!listed.ok || !snapshots) {
			void window.showInformationMessage(l10n.t('CloudForge could not read the saved copy of {0}. Opening the current file.', fileName));
			await openCurrent();
			return;
		}
		const target = forgeHistory?.compareTarget(architecture.displayName, snapshots, stepId, fileName);
		if (!target || target.kind === 'missing') {
			void window.showInformationMessage(l10n.t('That saved copy is no longer available.'));
			await openCurrent();
			return;
		}
		if (target.kind === 'added') {
			void window.showInformationMessage(l10n.t('{0} was added in this step, so there is no older copy.', fileName));
			await openCurrent();
			return;
		}
		if (target.kind !== 'saved') {
			await openCurrent();
			return;
		}
		const openGraph = provider.getGraph();
		const revision = (openGraph?.architectureId === architectureId ? openGraph.sourceRevision : undefined) ?? parseRecoverySourceRevision(listed.value);
		if (!revision) {
			void window.showInformationMessage(l10n.t('Open {0} to restore this step. This graph stays on that architecture.', architecture.displayName));
			return;
		}
		const previewResult = await callService<unknown>('previewRestoreSnapshot', {
			workspaceId: project.workspaceId,
			architectureId,
			expectedSourceRevision: revision,
			snapshotId: target.snapshotId,
		});
		const preview = previewResult.ok ? parseRestoreSnapshotPreview(previewResult.value) : undefined;
		if (!preview || preview.snapshotId !== target.snapshotId) {
			void window.showInformationMessage(l10n.t('CloudForge could not read the saved copy of {0}. Opening the current file.', fileName));
			await openCurrent();
			return;
		}
		if (preview.restoredContents === undefined) {
			void window.showInformationMessage(l10n.t('This CloudForge service does not include the saved text for {0}. Opening the current file.', fileName));
			await openCurrent();
			return;
		}
		let current: Uri | undefined;
		if (!preview.created) {
			try {
				await workspace.fs.stat(uri);
				current = uri;
			} catch {
				current = undefined;
			}
		}
		await historyDiff.openSavedCopy(fileName, preview.restoredContents, current);
	};
	// ----- Restore Center: activity-bar History Explorer + revision graph editor -----
	const architectureFolder = (architectureId: string): Uri | undefined => {
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const projectFolder = controller?.projectFolder();
		const architecture = project?.architectures.find(item => item.architectureId === architectureId);
		if (project && projectFolder && architecture) {
			return architecture.source === 'local' && isPathComponent(architecture.displayName)
				? Uri.joinPath(projectFolder, 'architectures', architecture.displayName)
				: undefined;
		}
		return provider.getGraph()?.architectureId === architectureId ? workspace.workspaceFolders?.[0]?.uri : undefined;
	};
	const isInFolder = (uri: Uri, folder: Uri): boolean => uri.scheme === folder.scheme
		&& uri.path.toLowerCase().startsWith(`${folder.path.toLowerCase()}/`);
	const historyProject = () => {
		const project = projectControllerRef.current?.current;
		return project ? { workspaceId: project.workspaceId, displayName: project.displayName, architectures: project.architectures } : undefined;
	};
	const architectureName = (architectureId: string): string => historyProject()?.architectures.find(item => item.architectureId === architectureId)?.displayName ?? currentArchitectureName;
	// The canvas layout is part of every revision, so remember it before the first record.
	const rememberLayout = (ref: ArchitectureRef) => {
		if (!changeRecorder.currentCanvas(ref)) {
			changeRecorder.rememberCanvas(ref, canvasHistoryDocument(canvas.viewStateFor(ref.architectureId, architectureName(ref.architectureId))));
		}
	};
	const unsavedFilesOf = (architectureId: string) => workingCopyFiles(architectureName(architectureId), workspace.textDocuments.map(document => ({
		path: document.uri.scheme === 'file' ? document.uri.fsPath : '',
		dirty: document.isDirty,
	})));
	const workingState = (ref: ArchitectureRef): { unsavedFiles: ReturnType<typeof unsavedFilesOf>; canvasUnsaved: boolean; recording: boolean } => ({
		unsavedFiles: unsavedFilesOf(ref.architectureId),
		canvasUnsaved: canvas.hasUnsavedChangesFor(ref),
		recording: changeRecorder.isPending(ref),
	});
	const restorePanel: RestoreCenterPanel = new RestoreCenterPanel(context, revisionService, changeRecorder, historyDiff, {
		project: historyProject,
		workingState,
		openFile: async (ref, fileName) => {
			const folder = architectureFolder(ref.architectureId);
			if (folder) {
				const document = await window.showTextDocument(Uri.joinPath(folder, fileName), { preview: false });
				// Unsaved text: show it against the file on disk, as VS Code's Compare with Saved does.
				if (document.document.isDirty) {
					await commands.executeCommand('workbench.files.action.compareWithSaved');
				}
			}
		},
		openArchitectureId: () => provider.getGraph()?.architectureId,
		architectureFolder,
		readFiles: async ref => {
			const folder = architectureFolder(ref.architectureId);
			const files = new Map<string, string>();
			if (folder) {
				for (const [name, type] of await workspace.fs.readDirectory(folder)) {
					if (type === FileType.File && /\.tf$/i.test(name)) {
						files.set(name, new TextDecoder().decode(await workspace.fs.readFile(Uri.joinPath(folder, name))));
					}
				}
			}
			return files;
		},
		writeFiles: async (ref, files) => {
			const folder = architectureFolder(ref.architectureId);
			if (!folder) {
				return false;
			}
			// One workspace edit: all files or none, and Ctrl+Z in the editor can take it back.
			const edit = new WorkspaceEdit();
			const documents: TextDocument[] = [];
			for (const file of files) {
				const uri = Uri.joinPath(folder, file.name);
				if (file.created) {
					edit.createFile(uri, { overwrite: false, contents: new TextEncoder().encode(file.text) });
				} else {
					const document = await workspace.openTextDocument(uri);
					documents.push(document);
					edit.replace(uri, new Range(document.positionAt(0), document.positionAt(document.getText().length)), file.text);
				}
			}
			if (!await workspace.applyEdit(edit)) {
				return false;
			}
			return (await Promise.all(documents.map(document => document.save()))).every(Boolean);
		},
		blockReason: architectureId => {
			const graph = provider.getGraph();
			if (!graph || graph.architectureId !== architectureId) {
				return l10n.t('Open this architecture before restoring it.');
			}
			if (canvas.hasSaveInFlight(graph)) {
				return l10n.t('Wait for the save to finish before restoring.');
			}
			if (canvas.hasUnsavedChangesFor(graph)) {
				return l10n.t('Save or discard Studio changes before restoring. A restore never overwrites unsaved work.');
			}
			if (dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl')) {
				return l10n.t('Save or discard unsaved Terraform editor changes before restoring.');
			}
			return undefined;
		},
		applyCanvas: async (ref, document) => {
			let layout: Record<string, unknown>;
			try {
				layout = JSON.parse(document) as Record<string, unknown>;
			} catch {
				return;
			}
			const reopened = await canvas.restoreLayout(ref, architectureName(ref.architectureId), layout);
			if (reopened) {
				await commands.executeCommand('cloudforge.openArchitectureCanvas', ref.architectureId);
			}
		},
		refreshArchitecture: async ref => {
			const refreshed = await showGraph(provider, treeView, ref.workspaceId, ref.architectureId);
			if (refreshed) {
				updateStatusBar(refreshed);
				syncProblems(refreshed);
				canvas.updateIfOpen(toCanvasSnapshot(refreshed, currentArchitectureName), { historyCheckpoint: true });
			}
			canvas.reloadHistory();
		},
		onHistoryChanged: () => explorer.refresh(),
	});
	const explorer = activateHistoryExplorer(context, revisionService, {
		project: historyProject,
		openArchitectureId: () => provider.getGraph()?.architectureId,
		graphArchitectureId: () => restorePanel.currentArchitectureId,
		selectedRevisionId: () => restorePanel.selectedRevisionId,
		workingState,
		openGraph: (architectureId, revisionId) => restorePanel.open(architectureId, revisionId),
		createSnapshot: architectureId => {
			const project = historyProject();
			if (project) {
				rememberLayout({ workspaceId: project.workspaceId, architectureId });
			}
			return restorePanel.createSnapshot(architectureId);
		},
		recordNow: async architectureId => {
			const project = historyProject();
			if (project) {
				await changeRecorder.recordNow({ workspaceId: project.workspaceId, architectureId }, { origin: 'external', operation: 'external', label: l10n.t('Changes made outside CloudForge'), authoring: 'unknown' });
			}
		},
	});
	// GitLens-style status bar entry: is the open architecture's work in history? Click opens the graph.
	const historyStatus = window.createStatusBarItem('cloudforge.history', StatusBarAlignment.Left, 98);
	historyStatus.name = l10n.t('CloudForge History');
	historyStatus.command = 'cloudforge.restoreCenter.open';
	context.subscriptions.push(historyStatus);
	const updateHistoryStatus = () => {
		const graph = provider.getGraph();
		if (!graph) {
			historyStatus.hide();
			return;
		}
		const status = historyStatusBar(workingState({ workspaceId: graph.workspaceId, architectureId: graph.architectureId }), currentArchitectureName);
		historyStatus.text = status.text;
		historyStatus.tooltip = status.tooltip;
		historyStatus.show();
	};
	const historyStatusTimer = setInterval(updateHistoryStatus, 5000);
	context.subscriptions.push({ dispose: () => clearInterval(historyStatusTimer) });
	// Unsaved / saved / adding-to-history status: light, debounced, no service call.
	let workingTimer: ReturnType<typeof setTimeout> | undefined;
	workingListeners.add(architectureId => {
		if (workingTimer) {
			clearTimeout(workingTimer);
		}
		workingTimer = setTimeout(() => {
			workingTimer = undefined;
			restorePanel.postWorking(architectureId);
			explorer.refreshWorking();
			updateHistoryStatus();
		}, 250);
	});
	restoreCenter = {
		refresh: () => {
			explorer.refresh();
			void restorePanel.refresh();
			updateHistoryStatus();
		},
	};
	const revisionArgument = (value: unknown): string | undefined => {
		const record = value as { revisionId?: unknown } | undefined;
		return typeof record?.revisionId === 'string' && /^[0-9a-f]{32}$/.test(record.revisionId) ? record.revisionId : undefined;
	};
	const panelRef = (): ArchitectureRef | undefined => {
		const project = historyProject();
		const architectureId = restorePanel.currentArchitectureId;
		return project && architectureId ? { workspaceId: project.workspaceId, architectureId } : undefined;
	};
	/** A revision from the graph's context menu (webview context) or a Timeline row (its command arguments). */
	const revisionTarget = (value: unknown): { readonly ref: ArchitectureRef; readonly revisionId: string } | undefined => {
		const fromTimeline = timelineRevisionTarget(value);
		if (fromTimeline) {
			return fromTimeline;
		}
		const revisionId = revisionArgument(value);
		const ref = panelRef();
		return revisionId && ref ? { ref, revisionId } : undefined;
	};
	const revisionTimeline = registerRevisionTimeline(revisionService, {
		architectureOf: uri => documentArchitecture({ uri }),
		openArchitecture: () => {
			const graph = provider.getGraph();
			return graph ? { workspaceId: graph.workspaceId, architectureId: graph.architectureId } : undefined;
		},
	});
	context.subscriptions.push(revisionTimeline, changeRecorder.onDidRecord(() => revisionTimeline.refresh()), provider.onDidChangeGraph(() => revisionTimeline.refresh()));
	const sessionTimeline = registerSessionTimeline(() => canvas.sessionPanel()?.sessionSteps);
	sessionTimelineRef.refresh = sessionTimeline.refresh;
	context.subscriptions.push(
		sessionTimeline,
		window.onDidChangeActiveTextEditor(() => sessionTimeline.refresh()),
		commands.registerCommand('cloudforge.canvas.jumpToStep', (index: unknown) => {
			if (Number.isInteger(index) && (index as number) >= 0) {
				canvas.sessionPanel()?.jumpToStep(index as number);
			}
		}),
		commands.registerCommand('cloudforge.canvas.openSessionPin', (id: unknown) => {
			if (typeof id === 'string' && /^pin-[0-9]+-[0-9]+$/.test(id)) {
				canvas.sessionPanel()?.openSessionPin(id);
			}
		}),
	);
	// After a reload, VS Code reopens the Restore Center tab; the graph is rebuilt from history.
	context.subscriptions.push(window.registerWebviewPanelSerializer('cloudforge.restoreCenter', {
		deserializeWebviewPanel: async (panel, state) => {
			restorePanel.revive(panel, state);
		},
	}));
	const interruptedNoticeShown = new Set<string>();
	function documentArchitecture(document: { readonly uri: Uri }): ArchitectureRef | undefined {
		const project = historyProject();
		const folder = document.uri.scheme === 'file' ? architectureFolderName(document.uri.fsPath) : undefined;
		const fileName = document.uri.path.split('/').pop() ?? '';
		if (!project || !folder || !/\.tf(\.json)?$/i.test(fileName)) {
			return undefined;
		}
		const architecture = project.architectures.find(item => item.displayName.toLowerCase() === folder.toLowerCase());
		return architecture ? { workspaceId: project.workspaceId, architectureId: architecture.architectureId } : undefined;
	}
	let lastGraphKey = '';
	context.subscriptions.push(
		commands.registerCommand('cloudforge.restoreCenter.open', async (architectureId?: unknown, revisionId?: unknown, startRestore?: unknown) => {
			const revision = typeof revisionId === 'string' && /^[0-9a-f]{32}$/.test(revisionId) ? revisionId : undefined;
			await restorePanel.open(typeof architectureId === 'string' ? architectureId : undefined, revision, startRestore === true && !!revision);
		}),
		// GitLens "File History": the Restore Center filtered to the revisions that touched this file.
		commands.registerCommand('cloudforge.restoreCenter.fileHistory', async (target?: unknown) => {
			const uri = target instanceof Uri ? target : window.activeTextEditor?.document.uri;
			const ref = uri ? documentArchitecture({ uri }) : undefined;
			const fileName = uri?.path.split('/').pop();
			if (!uri || !ref || !fileName) {
				void window.showInformationMessage(l10n.t('Open a Terraform file of a CloudForge architecture to see its history.'));
				return;
			}
			await restorePanel.open(ref.architectureId, undefined, false, fileName);
		}),
		commands.registerCommand('cloudforge.restoreCenter.createSnapshot', async () => {
			const architectureId = restorePanel.currentArchitectureId ?? provider.getGraph()?.architectureId;
			const project = historyProject();
			if (project && architectureId) {
				rememberLayout({ workspaceId: project.workspaceId, architectureId });
			}
			await restorePanel.createSnapshot(architectureId);
		}),
		commands.registerCommand('cloudforge.restoreCenter.restoreRevision', async (context?: unknown) => {
			const target = revisionTarget(context);
			if (target) {
				await restorePanel.open(target.ref.architectureId, target.revisionId, true);
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.compareWithCurrent', async (context?: unknown) => {
			const target = revisionTarget(context);
			if (target) {
				await restorePanel.openChanges(target.ref, target.revisionId, 'working');
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.openChanges', async (context?: unknown) => {
			const target = revisionTarget(context);
			if (target) {
				await restorePanel.openChanges(target.ref, 'parent', target.revisionId);
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.verifyHistory', async () => {
			const architectureId = restorePanel.currentArchitectureId ?? provider.getGraph()?.architectureId;
			await restorePanel.open(architectureId);
			await restorePanel.verify(architectureId);
		}),
		commands.registerCommand('cloudforge.restoreCenter.openChangesFor', async (workspaceId?: unknown, architectureId?: unknown, revisionId?: unknown) => {
			const target = timelineRevisionTarget({ command: { arguments: [workspaceId, architectureId, revisionId] } });
			if (target) {
				await restorePanel.openChanges(target.ref, 'parent', target.revisionId);
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.diffRevisionChange', async (workspaceId?: unknown, architectureId?: unknown, revisionId?: unknown, fileName?: unknown) => {
			const target = timelineRevisionTarget({ command: { arguments: [workspaceId, architectureId, revisionId, fileName] } });
			if (target?.fileName) {
				await restorePanel.openDiff(target.ref, target.revisionId, target.fileName, 'parent');
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.diffRevisionFile', async (workspaceId?: unknown, architectureId?: unknown, revisionId?: unknown, fileName?: unknown) => {
			if (typeof workspaceId === 'string' && typeof architectureId === 'string' && typeof revisionId === 'string' && /^[0-9a-f]{32}$/.test(revisionId) && typeof fileName === 'string') {
				await restorePanel.openDiff({ workspaceId, architectureId }, revisionId, fileName, 'current');
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.nameRevision', async (context?: unknown) => {
			const revisionId = revisionArgument(context);
			const ref = panelRef();
			if (revisionId && ref) {
				await restorePanel.nameRevision(ref, revisionId);
			}
		}),
		commands.registerCommand('cloudforge.restoreCenter.copyRevisionId', async (context?: unknown) => {
			const revisionId = revisionArgument(context);
			if (revisionId) {
				await restorePanel.copyRevisionId(revisionId);
			}
		}),
		// Auto save (after delay, focus or window change) groups a typing session into one revision.
		workspace.onWillSaveTextDocument(event => {
			const ref = documentArchitecture(event.document);
			if (ref && event.reason !== TextDocumentSaveReason.Manual) {
				changeRecorder.markAuto(ref);
			}
		}),
		// A file saved from the code editor is a hand-written change, told apart from canvas output.
		// Save, Save As and Save All are VS Code's; history only follows them, it never saves.
		workspace.onDidSaveTextDocument(document => {
			const ref = documentArchitecture(document);
			if (ref) {
				const fileName = document.uri.path.split('/').pop() ?? '';
				changeRecorder.noteWrite(ref, {
					origin: 'user', operation: 'code-edit', authoring: 'manual', label: l10n.t('Edited {0} in the code editor', fileName),
				}, fileName);
			}
			workingChanged(ref?.architectureId);
		}),
		// Unsaved editor text is shown as unsaved, never recorded. Reverting or closing without
		// saving leaves history untouched.
		workspace.onDidChangeTextDocument(event => {
			if (event.contentChanges.length > 0 || !event.document.isDirty) {
				const ref = documentArchitecture(event.document);
				if (ref) {
					workingChanged(ref.architectureId);
				}
			}
		}),
		workspace.onDidCloseTextDocument(document => {
			const ref = documentArchitecture(document);
			if (ref) {
				workingChanged(ref.architectureId);
			}
		}),
		// Opening or refreshing an architecture records anything changed outside CloudForge (or
		// starts its history), and warns once about an interrupted restore.
		provider.onDidChangeGraph(() => {
			const graph = provider.getGraph();
			if (!graph) {
				return;
			}
			const key = `${graph.workspaceId}\n${graph.architectureId}\n${graph.sourceRevision}`;
			if (key === lastGraphKey) {
				return;
			}
			lastGraphKey = key;
			const ref = { workspaceId: graph.workspaceId, architectureId: graph.architectureId };
			rememberLayout(ref);
			changeRecorder.noteWrite(ref, { origin: 'external', operation: 'external', authoring: 'unknown' });
			const noticeKey = `${graph.workspaceId}\n${graph.architectureId}`;
			if (!interruptedNoticeShown.has(noticeKey)) {
				interruptedNoticeShown.add(noticeKey);
				void revisionService.history(ref, 1).then(result => {
					if (result.ok && result.value.recovery) {
						const open = l10n.t('Open Restore Center');
						void window.showWarningMessage(l10n.t('A restore of {0} was interrupted. Roll it back or finish it before editing.', result.value.architectureName), open).then(choice => {
							if (choice === open) {
								void restorePanel.open(graph.architectureId);
							}
						});
					}
				});
			}
		}),
	);
	context.subscriptions.push(commands.registerCommand('cloudforge.extractMirrorSchema', async (rawKey?: unknown) => {
		const preselectedKey: MirrorPackageKey | undefined = rawKey === undefined ? undefined : parseMirrorPackageKeyStrict(rawKey);
		if (rawKey !== undefined && !preselectedKey) {
			void window.showErrorMessage(l10n.t('The selected provider package identity is invalid.'));
			return;
		}
		const listed = await callService<unknown>('listMirrorPackages', {});
		if (!listed.ok) {
			showServiceError(listed.error);
			return;
		}
		const inventory = parseMirrorInventory(listed.value);
		if (!inventory.ok) {
			void window.showErrorMessage(inventory.reason);
			return;
		}
		const resolved = resolveMirrorExtractTarget(inventory.value.packages, preselectedKey);
		if (!resolved.ok) {
			void window.showWarningMessage(resolved.reason);
			return;
		}
		let targetPkg = resolved.value;
		if (!targetPkg) {
			const winPackages = inventory.value.packages.filter(pkg => pkg.key.platform === 'windows_amd64');
			if (winPackages.length === 0) {
				void window.showInformationMessage(
					l10n.t('No verified windows_amd64 provider packages were found in the local CloudForge mirror.')
				);
				return;
			}
			const picked = await window.showQuickPick(
				winPackages.map(pkg => ({
					label: `${pkg.key.address} ${pkg.key.version}`,
					description: pkg.publisher ? `${pkg.publisher} · ${pkg.sha256.slice(0, 8)}` : pkg.sha256.slice(0, 8),
					detail: l10n.t('windows_amd64 · {0} · recorded {1}', formatMirrorBytes(pkg.sizeBytes), pkg.recordedAt),
					pkg,
				})),
				{
					title: l10n.t('Extract Provider Schema from Local Offline Mirror'),
					placeHolder: l10n.t('Select a verified mirrored provider package to extract into the catalogue'),
				}
			);
			if (!picked) {
				return;
			}
			targetPkg = picked.pkg;
		}
		const extracted = await window.withProgress(
			{
				location: ProgressLocation.Notification,
				title: l10n.t('Extracting {0} {1} schema offline from local mirror…', targetPkg.key.address, targetPkg.key.version),
				cancellable: false,
			},
			() => callService<unknown>('extractProviderSchemaFromMirror', {
				address: targetPkg.key.address,
				version: targetPkg.key.version,
			})
		);
		if (!extracted.ok) {
			showServiceError(extracted.error);
			return;
		}
		invalidateCatalogue();
		cachedLiveSchemas.clear();
		canvas.refreshCatalogueTypes();
		const graph = provider.getGraph();
		if (graph) {
			canvas.updateIfOpen(toCanvasSnapshot(graph, currentArchitectureName));
		}
		void providersView.refresh();
		void window.showInformationMessage(
			l10n.t('Extracted {0} {1} into the CloudForge provider catalogue from the local offline mirror.', targetPkg.key.address, targetPkg.key.version)
		);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.importMirrorPackage', async (preset?: { readonly address?: unknown; readonly version?: unknown; readonly platform?: unknown }) => {
		const graph = provider.getGraph();
		let suggestedAddress = 'registry.terraform.io/hashicorp/azurerm';
		let suggestedVersion = '';
		let suggestedPlatform = 'windows_amd64';
		if (typeof preset?.address === 'string') {
			suggestedAddress = preset.address;
			suggestedVersion = typeof preset.version === 'string' ? preset.version : '';
			suggestedPlatform = typeof preset.platform === 'string' ? preset.platform : suggestedPlatform;
		} else if (graph) {
			const readiness = await checkArchitectureOfflineMirrorReadiness(graph.workspaceId, graph.architectureId, graph.sourceRevision);
			const firstMissing = readiness?.missing[0];
			if (firstMissing) {
				suggestedAddress = firstMissing.address;
				suggestedVersion = firstMissing.version;
				suggestedPlatform = firstMissing.platform;
			}
		}
		await runGuidedMirrorImport(offlineMirrorHost, {
			address: suggestedAddress,
			version: suggestedVersion,
			platform: suggestedPlatform,
		});
	}));
	const offlineMirrorHost: OfflineMirrorHost = {
		callService,
		showServiceError,
		getScope: () => {
			const graph = provider.getGraph();
			return graph
				? {
					workspaceId: graph.workspaceId,
					architectureId: graph.architectureId,
					architectureName: currentArchitectureName ?? graph.architectureId,
					sourceRevision: graph.sourceRevision,
				}
				: undefined;
		},
		onMirrorMutated: () => {
			void providersView.refresh();
			const currentGraph = provider.getGraph();
			if (currentGraph) {
				canvas.updateIfOpen(toCanvasSnapshot(currentGraph, currentArchitectureName));
			}
		},
		runExtractSchema: async key => {
			await commands.executeCommand('cloudforge.extractMirrorSchema', key);
		},
		runInitOffline: async () => {
			await commands.executeCommand('cloudforge.initArchitectureOffline');
		},
	};
	context.subscriptions.push(commands.registerCommand('cloudforge.manageOfflineMirror', async () => {
		await runOfflineProviderMirrorManager(offlineMirrorHost);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.evictMirrorPackage', async () => {
		const listed = await callService<unknown>('listMirrorPackages', {});
		if (!listed.ok) {
			showServiceError(listed.error);
			return;
		}
		const inventory = parseMirrorInventory(listed.value);
		if (!inventory.ok) {
			void window.showErrorMessage(inventory.reason);
			return;
		}
		if (inventory.value.packages.length === 0) {
			void window.showInformationMessage(l10n.t('The local CloudForge provider mirror is currently empty.'));
			return;
		}
		const picked = await window.showQuickPick(
			inventory.value.packages.map(pkg => ({
				label: formatMirrorPackageKey(pkg.key),
				description: `${formatMirrorBytes(pkg.sizeBytes)} · ${pkg.sha256.slice(0, 8)}`,
				detail: pkg.publisher ? l10n.t('{0} · recorded {1}', pkg.publisher, pkg.recordedAt) : l10n.t('Recorded {0}', pkg.recordedAt),
				pkg,
			})),
			{
				title: l10n.t('Remove Package from Local Offline Mirror'),
				placeHolder: l10n.t('Select a mirrored provider archive to review removal'),
			}
		);
		if (!picked) {
			return;
		}
		await confirmAndEvictMirrorPackage(offlineMirrorHost, picked.pkg.key, picked.pkg.sizeBytes);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.verifyMirrorIntegrity', async () => {
		await runVerifiedMirrorIntegrityCheck(offlineMirrorHost);
	}));
	context.subscriptions.push(commands.registerCommand('cloudforge.planMirrorCleanup', async () => {
		await runGuidedMirrorCleanup(offlineMirrorHost);
	}));
	let opening: Promise<void> | undefined;
	context.subscriptions.push(commands.registerCommand('cloudforge.openWorkspace', () => {
		return opening ??= openWorkspace(provider, treeView, (loaded, architectureName) => {
			currentArchitectureName = architectureName;
			updateStatusBar(loaded);
			syncProblems(loaded);
			canvas.show(toCanvasSnapshot(loaded, architectureName), true);
		}).finally(() => { opening = undefined; });
	}));

	// Stage 2: projects with repositories. Architectures chosen in the Projects view, including
	// those that live in imported repositories, show in both the native graph tree and the canvas.
	context.subscriptions.push(registerSketchFiles(openSketch, sketchId => canvas.startWith('openSketch', sketchId)));
	projectControllerRef.current = activateProjects(context, {
		async show(workspaceId, architectureId, architectureName, openTab = true) {
			const current = provider.getGraph();
			if (current?.workspaceId === workspaceId && current.architectureId === architectureId) {
				if (openTab) { canvas.show(toCanvasSnapshot(current, currentArchitectureName), true); }
				return true;
			}
			// A layout someone else shared goes in before the canvas opens, so it never opens on the old one.
			if (architectureName) {
				await sharingRef.current?.layouts.bringIn({ workspaceId, architectureId, name: architectureName });
			}
			provider.selectScope({ workspaceId, architectureId });
			updateStatusBar(undefined);
			syncProblems(undefined);
			const selected = await callService<unknown>('selectArchitecture', { workspaceId, architectureId });
			if (!selected.ok) {
				showServiceError(selected.error);
				return false;
			}
			currentArchitectureName = architectureName || l10n.t('Architecture');
			const loaded = await showGraph(provider, treeView, workspaceId, architectureId);
			if (loaded) {
				updateStatusBar(loaded);
				syncProblems(loaded);
				const snapshot = toCanvasSnapshot(loaded, currentArchitectureName);
				if (openTab) { canvas.show(snapshot, true); }
				else { canvas.updateIfOpen(snapshot); }
			}
			return !!loaded;
		},
		async openCanvas(focusMode = false) {
			const graph = provider.getGraph();
			canvas.show(graph ? toCanvasSnapshot(graph, currentArchitectureName) : undefined, false);
			if (focusMode) {
				await setCanvasFocusMode(true);
			}
		},
		async validateArchitecture() {
			const graph = provider.getGraph();
			if (graph) {
				canvas.triggerValidation(toCanvasSnapshot(graph, currentArchitectureName), 'architecture');
			}
		},
		async planArchitecture() {
			const graph = provider.getGraph();
			if (graph) {
				await runAndPresentLocalPlan(graph);
			}
		},
		openTemplates() {
			// Add Architecture › From a template opens the Template Library (spec Phase 3, task 9).
			void commands.executeCommand('cloudforge.openTemplateLibrary');
		},
		openProjectSetup() {
			canvas.startWith('newProject');
		},
		openNewSketch() {
			canvas.startWith('newSketch');
		},
		seedBundleLayout(architectureId, architecture) {
			canvas.seedBundleLayout(architectureId, architecture);
		},
		seedTemplateLayout(architectureId, seed) {
			canvas.seedTemplateLayout(architectureId, seed);
		},
		async bringInSharedLayout(folder, workspaceId, architectureId, name) {
			await sharingRef.current?.layouts.bringInFrom(folder, { workspaceId, architectureId, name });
		},
		pictures: canvasPictures,
		architectureRenamed(architectureId, name, oldName) {
			void canvasPictures.move(`name:${oldName}`, `name:${name}`);
			const graph = provider.getGraph();
			if (!graph || graph.architectureId !== architectureId) {
				return;
			}
			const previousName = currentArchitectureName;
			currentArchitectureName = name;
			void forgeHistory?.renameArchitecture(previousName, name);
			updateStatusBar(graph);
			// Re-send the same graph with the new title; Studio keeps its unsaved canvas edits.
			canvas.updateIfOpen(toCanvasSnapshot(graph, name));
			projectChanged.fire();
		},
		hasUnsavedCanvas: scope => canvas.hasUnsavedChangesFor(scope),
		async beforeArchitectureDelete(scope) {
			const folder = architectureFolder(scope.architectureId);
			const dirty = folder ? workspace.textDocuments.filter(document => document.isDirty && isInFolder(document.uri, folder)) : [];
			const saved = await Promise.all(dirty.map(document => document.save()));
			await changeRecorder.flushArchitecture(scope);
			return saved.every(Boolean);
		},
		async architectureDeleted(scope, name, deletedId) {
			const project = projectControllerRef.current?.projectFolder();
			const folder = project && isPathComponent(name) ? Uri.joinPath(project, 'architectures', name) : undefined;
			await canvas.closeFor(scope);
			restorePanel.closeFor(scope.architectureId);
			if (folder) {
				const tabs = window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof TabInputText && isInFolder(tab.input.uri, folder) && !tab.isDirty);
				await window.tabGroups.close(tabs, true);
			}
			const graph = provider.getGraph();
			if (graph?.workspaceId === scope.workspaceId && graph.architectureId === scope.architectureId) {
				provider.selectScope();
				updateStatusBar(undefined);
				syncProblems(undefined);
			}
			for (const counts of [architectureDiagnosticsById, lintDiagnosticsByArchId, canvasChecksByArchId]) {
				counts.delete(scope.architectureId);
			}
			void canvasBackups.discard(scope.workspaceId, scope.architectureId);
			if (deletedId) {
				await canvas.moveViewState([scope.architectureId, `name:${name}`], deletedId);
				await canvasPictures.move(`name:${name}`, deletedId);
			}
		},
		async architectureRestored(deletedId, name) {
			await canvas.moveViewState([deletedId], `name:${name}`);
			await canvasPictures.move(deletedId, `name:${name}`);
		},
		async architectureDiscarded(deletedId, name) {
			await canvas.moveViewState([deletedId]);
			await canvasPictures.remove(deletedId);
			if (name) {
				await context.workspaceState.update(baselineKey(name), undefined);
			}
		},
		getArchitectureDiagnostics(workspaceId, architectureId) {
			if (architectureDiagnosticsWorkspace !== workspaceId) {
				return undefined;
			}
			const graphCounts = architectureDiagnosticsById.get(architectureId);
			const lintCounts = lintDiagnosticsByArchId.get(architectureId);
			const canvasCounts = canvasChecksByArchId.get(architectureId);
			if (!graphCounts && !lintCounts && !canvasCounts) {
				return undefined;
			}
			return {
				errors: (graphCounts?.errors ?? 0) + (lintCounts?.errors ?? 0) + (canvasCounts?.errors ?? 0),
				warnings: (graphCounts?.warnings ?? 0) + (lintCounts?.warnings ?? 0) + (canvasCounts?.warnings ?? 0),
			};
		},
		onDidChangeDiagnostics: architectureDiagnosticsChanged.event,
	});
	sharingRef.current = activateSharing(context, projectControllerRef.current, {
		savedLayout: target => {
			const document = canvasHistoryDocument(canvas.viewStateFor(target.architectureId, target.name));
			return document ? JSON.parse(document) as Record<string, unknown> : undefined;
		},
		replaceLayout: (target, layout) => canvas.restoreLayout(target, target.name, layout),
		hasUnsaved: target => canvas.hasUnsavedChangesFor(target),
	});
	context.subscriptions.push(projectControllerRef.current.onDidChange(() => finopsProjectChanged.fire()));

	// Stage 11: the CloudForge side panel (Project Status, Terraform State, Cloud Connections).
	const projectChanged = new EventEmitter<void>();
	context.subscriptions.push(projectChanged, projectControllerRef.current.onDidChange(() => {
		const nextWorkspaceId = projectControllerRef.current?.current?.workspaceId;
		if (!nextWorkspaceId || nextWorkspaceId !== lastProjectWorkspaceId) {
			selectedVarFileByArch.clear();
			lastProjectWorkspaceId = nextWorkspaceId;
			deployTargetInventory = undefined;
			invalidateDeployReview(true);
			void loadDeployAccounts();
		}
		projectChanged.fire();
		terraformProviders.refresh();
		refreshCoordinatorView();
		canvas.refreshStartScreen();
	}));

	// Template Library: the Templates view, the library page and create-from-template.
	const templatesController = projectControllerRef.current;
	const ARCHITECTURE_SOURCE_BYTES = 1_048_576;
	const readActiveArchitecture = async () => {
		const project = templatesController.current;
		const architectureId = templatesController.activeArchitectureId;
		const architecture = project?.architectures.find(item => item.architectureId === architectureId);
		const folder = templatesController.projectFolder();
		if (!project || !architecture || !folder) {
			return { ok: false as const, message: l10n.t('Open an architecture before adding a template to it.') };
		}
		if (architecture.source !== 'local' || !isPathComponent(architecture.displayName)) {
			return { ok: false as const, message: l10n.t('Templates can be added only to a local architecture. Repository architectures stay read-only.') };
		}
		let graph = provider.getGraph();
		if (!graph || graph.workspaceId !== project.workspaceId || graph.architectureId !== architecture.architectureId) {
			const opened = await templatesController.openArchitecture(architecture.architectureId);
			graph = provider.getGraph();
			if (!opened || !graph || graph.architectureId !== architecture.architectureId) {
				return { ok: false as const, message: l10n.t('Open {0} before adding a template to it.', architecture.displayName) };
			}
		}
		let entries: [string, FileType][];
		try {
			entries = await workspace.fs.readDirectory(Uri.joinPath(folder, 'architectures', architecture.displayName));
		} catch {
			return { ok: false as const, message: l10n.t('CloudForge could not read {0}.', architecture.displayName) };
		}
		const names = entries
			.filter(([name, type]) => (type & FileType.File) !== 0 && isArchitectureSourceName(name))
			.map(([name]) => name)
			.sort((a, b) => a.localeCompare(b));
		if (names.length > 64) {
			return { ok: false as const, message: l10n.t('{0} has too many Terraform files to check before adding a template.', architecture.displayName) };
		}
		const files: { fileName: string; contents: string }[] = [];
		for (const name of names) {
			let bytes: Uint8Array;
			try {
				bytes = await workspace.fs.readFile(Uri.joinPath(folder, 'architectures', architecture.displayName, name));
			} catch {
				return { ok: false as const, message: l10n.t('CloudForge could not read {0}.', name) };
			}
			if (bytes.byteLength > ARCHITECTURE_SOURCE_BYTES) {
				return { ok: false as const, message: l10n.t('{0} is too large to check before adding a template.', name) };
			}
			try {
				files.push({ fileName: name, contents: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
			} catch {
				return { ok: false as const, message: l10n.t('{0} is not UTF-8, so CloudForge will not add a template beside it.', name) };
			}
		}
		return { ok: true as const, architectureId: architecture.architectureId, architectureName: architecture.displayName, sourceRevision: graph.sourceRevision, files };
	};
	const applyNewArchitectureFiles = async (sourceRevision: string, files: readonly { readonly fileName: string; readonly contents: string; readonly change?: 'create' | 'update' }[], pasted = false) => {
		const project = templatesController.current;
		const graph = provider.getGraph();
		if (!project || !graph || graph.workspaceId !== project.workspaceId || graph.architectureId !== templatesController.activeArchitectureId) {
			return { ok: false as const, message: pasted ? l10n.t('Open the architecture again before adding this Terraform.') : l10n.t('Open the architecture again before adding this template.') };
		}
		if (graph.sourceRevision !== sourceRevision) {
			return { ok: false as const, message: pasted ? l10n.t('The architecture changed. Try again.') : l10n.t('The architecture changed. Review the plan again.') };
		}
		if (!files.length || files.length > 16 || files.some(file => !isArchitectureSourceName(file.fileName))) {
			return { ok: false as const, message: pasted ? l10n.t('CloudForge could not add this Terraform.') : l10n.t('CloudForge could not add this template. Review the plan again.') };
		}
		// The project view can stay open while the service has a different architecture selected,
		// or has minted new ids after a reconnect. The same recovery a canvas save uses selects
		// this architecture and retries once.
		const requested = { workspaceId: graph.workspaceId, architectureId: graph.architectureId };
		// `additionsOnly`: written as planned. A merge would drop comments and `locals` between the blocks.
		const previewed = await callWritable(requested, target => callService<unknown>('previewFocusedSaveBatch', {
			workspaceId: target.workspaceId,
			architectureId: target.architectureId,
			expectedSourceRevision: sourceRevision,
			files: files.map(file => ({ fileName: file.fileName, contents: file.contents, additionsOnly: true })),
		}));
		if (!previewed.result.ok) {
			// The names were checked above, so a refused request means the app or its service predates `additionsOnly`.
			if (previewed.result.error.code === 'INVALID_PARAMS') {
				return { ok: false as const, message: l10n.t('This CloudForge installation is too old to add this. Install the latest CloudForge, then try again.') };
			}
			return { ok: false as const, message: draftSaveErrorMessage(previewed.result.error.code).message };
		}
		const preview = parseSaveAllPreview(previewed.result.value);
		// A new file must be new, and an existing one may only gain lines: the add never rewrites what is there.
		const planned = new Map(files.map(file => [file.fileName.toLowerCase(), file.change ?? 'create']));
		if (!preview || preview.files.length !== files.length || preview.files.some(file => {
			const change = planned.get(file.fileName.toLowerCase());
			return !change || (change === 'create' ? !file.created : file.created || file.removedLines > 0);
		})) {
			return { ok: false as const, message: pasted ? l10n.t('The architecture changed. Try again.') : l10n.t('The architecture changed. Review the plan again.') };
		}
		// Restore Center: checkpoint first, so the whole import can be reversed as one step.
		await checkpointBeforeChange(previewed.target, pasted ? l10n.t('Before adding pasted Terraform') : l10n.t('Before adding a template'));
		noteHistoryIntent(previewed.target, { origin: 'import', operation: pasted ? 'terraform-paste' : 'template-import', authoring: 'generated', label: pasted ? l10n.t('Added pasted Terraform to {0}', currentArchitectureName) : l10n.t('Added a template to {0}', currentArchitectureName), subsystems: ['files'] });
		const applied = await callWritable(previewed.target, target => callService<unknown>('applyFocusedSaveBatch', {
			workspaceId: target.workspaceId,
			architectureId: target.architectureId,
			expectedSourceRevision: sourceRevision,
			previewToken: preview.previewToken,
		}));
		if (!applied.result.ok) {
			return { ok: false as const, message: draftSaveErrorMessage(applied.result.error.code).message };
		}
		const appliedSave = parseSaveAllApply(applied.result.value);
		if (!appliedSave) {
			return { ok: false as const, message: l10n.t('CloudForge could not confirm the save. Refresh the architecture before trying again.') };
		}
		await forgeHistory?.recordOperation({
			architectureName: currentArchitectureName,
			label: pasted ? l10n.t('Added pasted Terraform') : l10n.t('Added a template'),
			createdFiles: appliedSave.files.filter(file => file.created).map(file => file.fileName),
			snapshotIds: [],
		});
		templatesController.rememberOpenArchitecture(applied.target.architectureId);
		const refreshed = await showGraph(provider, treeView, applied.target.workspaceId, applied.target.architectureId);
		if (refreshed) {
			updateStatusBar(refreshed);
			syncProblems(refreshed);
			// Take the user to the architecture the template went into, opening its tab if needed.
			canvas.show(toCanvasSnapshot(refreshed, currentArchitectureName), false);
		}
		return { ok: true as const };
	};
	addPastedTerraform = async (graph, text) => {
		if (canvas.hasSaveInFlight(graph)) {
			return { ok: false, message: l10n.t('Wait for the save to finish, then add the Terraform.') };
		}
		if (canvas.hasUnsavedChangesFor(graph) || dirtyBufferSaveError(graph.workspaceId, graph.architectureId, undefined, 'allHcl')) {
			return { ok: false, message: l10n.t('Save or undo your open changes first. The pasted Terraform joins the saved files.') };
		}
		if (templatesController.activeArchitectureId !== graph.architectureId) {
			return { ok: false, message: l10n.t('Open this architecture in the project first.') };
		}
		const architecture = await readActiveArchitecture();
		if (!architecture.ok) {
			return { ok: false, message: l10n.t('Terraform can be added only to an open architecture of this project. Copy a linked repository into the project first.') };
		}
		if (architecture.sourceRevision !== graph.sourceRevision) {
			return { ok: false, message: l10n.t('The architecture changed. Try again.') };
		}
		const planned = planPastedTerraform({ architectureName: architecture.architectureName, existing: architecture.files, text });
		if ('problem' in planned) {
			return { ok: false, message: planned.problem };
		}
		const add = l10n.t('Add to {0}', architecture.architectureName);
		const listed = planned.addresses.slice(0, 12).join(', ') + (planned.addresses.length > 12 ? l10n.t(' and {0} more', planned.addresses.length - 12) : '');
		const picked = await window.showInformationMessage(
			l10n.t('Add this Terraform to {0}?', architecture.architectureName),
			{ modal: true, detail: [...(listed ? [listed, ''] : []), l10n.t('Writes to {0}. Nothing is deployed.', planned.plan.files.map(file => file.fileName).join(', ')), ...(planned.notes.length ? ['', ...planned.notes.slice(0, 14).map(note => '• ' + note), ...(planned.notes.length > 14 ? [l10n.t('• and {0} more changes', planned.notes.length - 14)] : [])] : [])].join('\n') },
			add,
		);
		if (picked !== add) {
			return { ok: false, message: l10n.t('Nothing was added.') };
		}
		const applied = await applyNewArchitectureFiles(architecture.sourceRevision, planned.plan.files, true);
		return applied.ok
			? { ok: true, message: l10n.t('Added {0}.', planned.plan.summary) + (planned.secrets.length ? ' ' + l10n.t('Set {0} under Variables before you deploy.', planned.secrets.join(', ')) : ''), addresses: planned.addresses }
			: { ok: false, message: applied.message };
	};
	const createGeneratedArchitecture = async (name: string, files: readonly { readonly fileName: string; readonly contents: string }[], layout?: TemplateLayoutSeed): Promise<boolean> => {
		const created = await templatesController.createArchitectureFromTemplateFiles(name, files, layout);
		if (created) {
			const createdArchitecture = projectControllerRef.current?.current?.architectures.find(item => item.displayName === name);
			const createdProject = projectControllerRef.current?.current;
			if (createdArchitecture && createdProject) {
				await changeRecorder.recordNow({ workspaceId: createdProject.workspaceId, architectureId: createdArchitecture.architectureId }, {
					origin: 'import', operation: 'architecture-create', authoring: 'generated', label: l10n.t('Created {0} from a template', name), subsystems: ['files'],
				});
			}
			await forgeHistory?.recordOperation({
				architectureName: name,
				label: l10n.t('Created {0} from a template', name),
				createdFiles: files.map(file => file.fileName),
				snapshotIds: [],
			});
		}
		return created;
	};
	activateTemplates(context, {
		callService,
		project: () => {
			const project = templatesController.current;
			return project ? {
				workspaceId: project.workspaceId,
				name: project.displayName,
				architectures: project.architectures.map(item => ({ architectureId: item.architectureId, displayName: item.displayName })),
				...(templatesController.activeArchitectureId ? { activeArchitectureId: templatesController.activeArchitectureId } : {}),
			} : undefined;
		},
		onDidChangeProject: projectChanged.event,
		createArchitecture: createGeneratedArchitecture,
		readActiveArchitecture,
		applyNewArchitectureFiles,
		isValidArchitectureName,
		readCanvasLayout: (architectureId, addresses) => canvas.requestTemplateLayout(architectureId, addresses),
		seedTemplateLayout: (architectureId, seed) => canvas.seedTemplateLayout(architectureId, seed),
		organiseImportedFile: (architectureId, fileName) => canvas.organiseImportedFile(architectureId, fileName),
		activeArchitectureFolder: () => {
			const project = templatesController.current;
			const architecture = project?.architectures.find(item => item.architectureId === templatesController.activeArchitectureId);
			const folder = templatesController.projectFolder();
			if (!architecture || !folder || architecture.source !== 'local' || !isPathComponent(architecture.displayName)) {
				return undefined;
			}
			return Uri.joinPath(folder, 'architectures', architecture.displayName).fsPath;
		},
	});
	activateSidePanel(context, {
		callService,
		getGraph: () => provider.getGraph(),
		onDidChangeGraph: provider.onDidChangeGraph,
		canvasChecks: architectureId => canvasChecksByArchId.get(architectureId),
		onDidChangeCanvasChecks: architectureDiagnosticsChanged.event,
		resourceIcon: type => resourceIcons.iconFor(type),
		onDidChangeResourceIcons: resourceIcons.onDidChange,
		architectureName: () => provider.getGraph() ? currentArchitectureName : undefined,
		projectName: () => projectControllerRef.current?.current?.displayName,
		projectArchitectures: () => projectControllerRef.current?.current?.architectures ?? [],
		projectWorkspaceId: () => projectControllerRef.current?.current?.workspaceId,
		onDidChangeProject: projectChanged.event,
		openNodeSource: (graph, nodeId) => openNodeSource(graph.workspaceId, graph.architectureId, graph.sourceRevision, nodeId),
		reloadArchitecture: (workspaceId, architectureId) => reloadOpenArchitecture(workspaceId, architectureId).then(() => undefined),
		onCloudConnectionsChanged: changed => {
			clearLiveOfferingsCaches(changed);
			invalidateDeployReview(false);
			void loadDeployAccounts();
			void refreshCloudOpsConnections();
		},
		onSignInChecked: (checkedProvider, check) => {
			cloudOpsChecks[checkedProvider] = check;
			renderCloudOps();
		},
		openCloudTerminal: (targetProvider, intent, overrideCommand) => openGuardedCloudTerminal(targetProvider, intent, overrideCommand),
	});
	documents = activateDocuments(context, {
		resources: () => (provider.getGraph()?.nodes ?? []).flatMap(node => node.resourceType ? [{ address: issueAddress({ id: node.id, resourceType: node.resourceType, name: node.name }), label: node.label, type: node.resourceType }] : []),
		onDidChangeResources: listener => provider.onDidChangeGraph(() => listener()),
		reveal: async address => {
			const node = nodeForAddress((provider.getGraph()?.nodes ?? []).map(item => ({ id: item.id, resourceType: item.resourceType ?? null, name: item.name })), address);
			if (!node) {
				return false;
			}
			await commands.executeCommand('cloudforge.revealNodeInCanvas', node.id);
			return true;
		},
		projectName: () => projectControllerRef.current?.current?.displayName,
	});

	// CloudForge Cloud Bottom Panel (Sign-In tracker + Live Regional Quotas) & Status Bar indicator
	let cloudOpsView: WebviewView | undefined;
	let cloudOpsConnections: CloudConnection[] | undefined;
	const cloudOpsChecks: Partial<Record<CloudProvider, SignInCheck>> = {};
	const cloudOpsDefaultAccounts: Partial<Record<CloudProvider, { readonly account: CloudAccount; readonly label: string }>> = {};
	const cloudOpsChecking = new Set<CloudProvider>();
	let lastCloudOpsUsedProvidersKey = '';
	let cloudOpsAzureQuotas: { loading: boolean; data?: AzureComputeQuotasPayload } | undefined;
	let cloudOpsAwsQuotas: { loading: boolean; data?: AwsComputeQuotasPayload } | undefined;
	let cloudOpsGcpQuotas: { loading: boolean; data?: GcpComputeQuotasPayload } | undefined;
	let cloudOpsAzureRgs: { loading: boolean; data?: AzureResourceGroupsPayload } | undefined;
	let cloudOpsAwsVpcs: { loading: boolean; data?: AwsVpcsPayload } | undefined;
	let cloudOpsGcpNetworks: { loading: boolean; data?: GcpNetworksPayload } | undefined;
	let cloudOpsAzureKeyVaults: { loading: boolean; data?: AzureKeyVaultsPayload } | undefined;
	let cloudOpsAwsSecrets: { loading: boolean; data?: AwsSecretsPayload } | undefined;
	let cloudOpsGcpSecrets: { loading: boolean; data?: GcpSecretsPayload } | undefined;
	let cloudOpsAzureLocation = '';
	let cloudOpsAwsRegion = 'us-east-1';
	let cloudOpsGcpLocation = 'us-central1';
	const cloudStatusBar = window.createStatusBarItem(StatusBarAlignment.Left, 90);
	cloudStatusBar.command = 'cloudforge.cloudOps.focus';

	const renderCloudOps = () => {
		const workspaceId = provider.getGraph()?.workspaceId ?? projectControllerRef.current?.current?.workspaceId;
		const graph = provider.getGraph();
		const usedProviders = graph ? providersInUse(graph.nodes.map(n => n.resourceType)) : [];
		lastCloudOpsUsedProvidersKey = usedProviders.join(',');
		const state = {
			projectOpen: !!workspaceId,
			projectName: projectControllerRef.current?.current?.displayName,
			terminalEnabled: workspace.getConfiguration('cloudforge').get<boolean>('cloudTerminal.enabled', true),
			usedProviders,
			connections: cloudOpsConnections,
			signInChecks: cloudOpsChecks,
			defaultAccounts: cloudOpsDefaultAccounts,
			checking: [...cloudOpsChecking],
			azureQuotas: cloudOpsAzureQuotas,
			awsQuotas: cloudOpsAwsQuotas,
			gcpQuotas: cloudOpsGcpQuotas,
			azureResourceGroups: cloudOpsAzureRgs,
			awsVpcs: cloudOpsAwsVpcs,
			gcpNetworks: cloudOpsGcpNetworks,
			azureKeyVaults: cloudOpsAzureKeyVaults,
			awsSecrets: cloudOpsAwsSecrets,
			gcpSecrets: cloudOpsGcpSecrets,
			defaultAzureLocation: cloudOpsAzureLocation,
			defaultAwsRegion: cloudOpsAwsRegion,
			defaultGcpLocation: cloudOpsGcpLocation,
		};
		const sb = formatCloudStatusBar(state);
		cloudStatusBar.text = sb.text;
		cloudStatusBar.tooltip = sb.tooltip;
		cloudStatusBar.backgroundColor = sb.isProduction ? new ThemeColor('statusBarItem.warningBackground') : undefined;
		cloudStatusBar.show();
		if (cloudOpsView) {
			cloudOpsView.webview.html = buildCloudOpsPanelHtml(state, randomBytes(16).toString('hex'));
		}
	};

	let connectionRequest = 0;
	const accountRevision = { azure: 0, aws: 0, google: 0 };
	function resetCloudInventory(changed?: CloudProvider): void {
		if (!changed) { cloudOpsConnections = undefined; }
		for (const key of ['azure', 'aws', 'google'] as const) {
			if (changed && changed !== key) { continue; }
			accountRevision[key]++;
			delete cloudOpsDefaultAccounts[key];
			delete cloudOpsChecks[key];
			cloudOpsChecking.delete(key);
		}
		if (!changed || changed === 'azure') {
			cloudOpsAzureQuotas = undefined;
			cloudOpsAzureRgs = undefined;
			cloudOpsAzureKeyVaults = undefined;
		}
		if (!changed || changed === 'aws') {
			cloudOpsAwsQuotas = undefined;
			cloudOpsAwsVpcs = undefined;
			cloudOpsAwsSecrets = undefined;
		}
		if (!changed || changed === 'google') {
			cloudOpsGcpQuotas = undefined;
			cloudOpsGcpNetworks = undefined;
			cloudOpsGcpSecrets = undefined;
		}
		renderCloudOps();
	}

	const refreshCloudOpsConnections = async () => {
		const request = ++connectionRequest;
		const workspaceId = provider.getGraph()?.workspaceId ?? projectControllerRef.current?.current?.workspaceId;
		if (!workspaceId) {
			cloudOpsConnections = undefined;
			resetCloudInventory();
			return;
		}
		const res = await callService<unknown>('listCloudConnections', { workspaceId });
		if (request !== connectionRequest) { return; }
		if (res.ok) {
			cloudOpsConnections = parseCloudConnections(res.value);
			for (const conn of cloudOpsConnections ?? []) {
				if (conn.linked) { delete cloudOpsDefaultAccounts[conn.provider]; }
			}
		}
		renderCloudOps();
	};

	const checkCloudOpsSignIn = async (targetProvider: CloudProvider) => {
		const workspaceId = provider.getGraph()?.workspaceId ?? projectControllerRef.current?.current?.workspaceId;
		if (!workspaceId) { return; }
		const revision = accountRevision[targetProvider];
		cloudOpsChecking.add(targetProvider);
		renderCloudOps();
		try {
			const conn = cloudOpsConnections?.find(c => c.provider === targetProvider);
			if (conn?.linked) {
				delete cloudOpsDefaultAccounts[targetProvider];
				const res = await callService<unknown>('checkCloudSignIn', { workspaceId, provider: targetProvider });
				if (revision !== accountRevision[targetProvider]) { return; }
				const parsed = res.ok ? parseSignInCheck(res.value) : undefined;
				if (parsed) {
					// A matching sign-in is not a new account. Wiping the size list here made the open picker fetch Azure again.
					if (parsed.status === 'mismatch') { clearLiveOfferingsCaches(targetProvider); }
					cloudOpsChecks[targetProvider] = parsed;
				}
			} else {
				// Provider is not linked to the project yet: probe read-only CLI sign-in via listCloudAccounts
				const res = await callService<unknown>('listCloudAccounts', { workspaceId, provider: targetProvider });
				if (revision !== accountRevision[targetProvider]) { return; }
				const list = res.ok ? parseCloudAccountList(res.value) : undefined;
				if (list) {
					const picked = list.status === 'ok' ? pickDefaultCloudAccount(list.accounts) : undefined;
					if (picked) { cloudOpsDefaultAccounts[targetProvider] = picked; }
					else { delete cloudOpsDefaultAccounts[targetProvider]; }
					cloudOpsChecks[targetProvider] = {
						provider: targetProvider,
						status: list.status === 'ok' ? 'ok' : list.status === 'cliMissing' ? 'cliMissing' : list.status === 'timedOut' ? 'timedOut' : list.status === 'notSignedIn' ? 'notSignedIn' : 'failed',
						detail: list.status === 'ok'
							? `Signed in (${list.accounts.length} account${list.accounts.length === 1 ? '' : 's'} available · not linked to project)`
							: list.status === 'cliMissing'
								? 'Provider CLI was not found on this machine.'
								: 'Not signed in with the provider CLI.',
						...(list.status === 'ok' ? { targetName: `${list.accounts.length} available (unlinked)` } : {}),
					};
				}
			}
		} finally {
			if (revision === accountRevision[targetProvider]) { cloudOpsChecking.delete(targetProvider); }
			renderCloudOps();
		}
	};

	context.subscriptions.push(
		cloudStatusBar,
		projectChanged.event(() => {
			clearLiveOfferingsCaches();
			void refreshCloudOpsConnections();
		}),
		provider.onDidChangeGraph(() => {
			const graph = provider.getGraph();
			const nextKey = graph ? providersInUse(graph.nodes.map(n => n.resourceType)).join(',') : '';
			if (nextKey !== lastCloudOpsUsedProvidersKey) {
				renderCloudOps();
			}
		}),
		workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('cloudforge.cloudTerminal.enabled')) {
				renderCloudOps();
			}
		}),
		window.registerWebviewViewProvider('cloudforge.cloudOps', {
			resolveWebviewView(webviewView) {
				cloudOpsView = webviewView;
				webviewView.webview.options = { enableScripts: true };
				webviewView.onDidDispose(() => { cloudOpsView = undefined; });
				webviewView.webview.onDidReceiveMessage(async raw => {
					const msg = parseCloudOpsMessage(raw);
					if (!msg) { return; }
					const workspaceId = provider.getGraph()?.workspaceId ?? projectControllerRef.current?.current?.workspaceId;
					switch (msg.type) {
						case 'refreshAll':
							await refreshCloudOpsConnections();
							await Promise.all((['azure', 'aws', 'google'] as const).map(p => checkCloudOpsSignIn(p)));
							return;
						case 'checkSignIn':
							await checkCloudOpsSignIn(msg.provider);
							return;
						case 'openTerminal':
							await openGuardedCloudTerminal(msg.provider, 'shell');
							return;
						case 'signInTerminal':
							await openGuardedCloudTerminal(msg.provider, 'signIn');
							return;
						case 'openAccounts':
							await commands.executeCommand('cloudforge.openCloudAccounts', msg.provider);
							return;
						case 'linkDefault': {
							if (!workspaceId) { return; }
							const picked = cloudOpsDefaultAccounts[msg.provider];
							if (!picked) {
								await commands.executeCommand('cloudforge.openCloudAccounts', msg.provider);
								return;
							}
							const current = cloudOpsConnections?.find(c => c.provider === msg.provider)?.binding ?? {};
							const binding = bindingForAccount(picked.account, current);
							const res = await callService<unknown>('setCloudConnection', { workspaceId, provider: msg.provider, binding });
							if (!res.ok) {
								void window.showErrorMessage(l10n.t('CloudForge could not link {0} ({1}).', picked.label, res.error.code));
								return;
							}
							delete cloudOpsDefaultAccounts[msg.provider];
							clearLiveOfferingsCaches(msg.provider);
							invalidateDeployReview(false);
							void loadDeployAccounts();
							await refreshCloudOpsConnections();
							await checkCloudOpsSignIn(msg.provider);
							return;
						}
						case 'checkAzureQuotas': {
							if (!workspaceId) { return; }
							cloudOpsAzureLocation = msg.location;
							const pending = { loading: true };
							cloudOpsAzureQuotas = pending;
							renderCloudOps();
							const data = await loadAzureComputeQuotas(workspaceId, msg.location);
							if (cloudOpsAzureQuotas !== pending) { return; }
							cloudOpsAzureQuotas = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'checkAwsQuotas': {
							if (!workspaceId) { return; }
							cloudOpsAwsRegion = msg.region;
							const pending = { loading: true };
							cloudOpsAwsQuotas = pending;
							renderCloudOps();
							const data = await loadAwsComputeQuotas(workspaceId, msg.region);
							if (cloudOpsAwsQuotas !== pending) { return; }
							cloudOpsAwsQuotas = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'checkGcpQuotas': {
							if (!workspaceId) { return; }
							cloudOpsGcpLocation = msg.location;
							const pending = { loading: true };
							cloudOpsGcpQuotas = pending;
							renderCloudOps();
							const data = await loadGcpComputeQuotas(workspaceId, msg.location);
							if (cloudOpsGcpQuotas !== pending) { return; }
							cloudOpsGcpQuotas = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'listAzureResourceGroups': {
							if (!workspaceId) { return; }
							const pending = { loading: true };
							cloudOpsAzureRgs = pending;
							renderCloudOps();
							const data = await loadAzureResourceGroups(workspaceId);
							if (cloudOpsAzureRgs !== pending) { return; }
							cloudOpsAzureRgs = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'listAwsVpcs': {
							if (!workspaceId) { return; }
							cloudOpsAwsRegion = msg.region;
							const pending = { loading: true };
							cloudOpsAwsVpcs = pending;
							renderCloudOps();
							const data = await loadAwsVpcs(workspaceId, msg.region);
							if (cloudOpsAwsVpcs !== pending) { return; }
							cloudOpsAwsVpcs = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'listGcpNetworks': {
							if (!workspaceId) { return; }
							const pending = { loading: true };
							cloudOpsGcpNetworks = pending;
							renderCloudOps();
							const data = await loadGcpNetworks(workspaceId);
							if (cloudOpsGcpNetworks !== pending) { return; }
							cloudOpsGcpNetworks = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'loadAzureKeyVaults': {
							if (!workspaceId) { return; }
							const pending = { loading: true };
							cloudOpsAzureKeyVaults = pending;
							renderCloudOps();
							const data = await loadAzureKeyVaults(workspaceId);
							if (cloudOpsAzureKeyVaults !== pending) { return; }
							cloudOpsAzureKeyVaults = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'loadAwsSecrets': {
							if (!workspaceId) { return; }
							cloudOpsAwsRegion = msg.region;
							const pending = { loading: true };
							cloudOpsAwsSecrets = pending;
							renderCloudOps();
							const data = await loadAwsSecrets(workspaceId, msg.region);
							if (cloudOpsAwsSecrets !== pending) { return; }
							cloudOpsAwsSecrets = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'loadGcpSecrets': {
							if (!workspaceId) { return; }
							const pending = { loading: true };
							cloudOpsGcpSecrets = pending;
							renderCloudOps();
							const data = await loadGcpSecrets(workspaceId);
							if (cloudOpsGcpSecrets !== pending) { return; }
							cloudOpsGcpSecrets = { loading: false, data };
							renderCloudOps();
							return;
						}
						case 'copyText': {
							await env.clipboard.writeText(msg.text);
							void window.showInformationMessage(l10n.t('Copied {0}: {1}', msg.label, msg.text));
							return;
						}
						case 'copyDataBlock': {
							const snippet = buildInventoryDataBlock(msg.kind, msg.id, msg.secondary);
							await env.clipboard.writeText(snippet);
							void window.showInformationMessage(l10n.t('Copied Terraform data block for {0}.', msg.id));
							return;
						}
					}
				});
				void refreshCloudOpsConnections();
				renderCloudOps();
			},
		}),
		commands.registerCommand('cloudforge.openCloudTerminal', (arg?: CloudProvider) => openGuardedCloudTerminal(arg, 'shell')),
		commands.registerCommand('cloudforge.signInCloudTerminal', (arg?: CloudProvider) => openGuardedCloudTerminal(arg, 'signIn')),
	);
	renderCloudOps();

	// Stage 12B: Learning Studio, 12 baked-in skills, 6 multi-cloud starter blueprints,
	// guarded proposal review, seamless AI Models & Simple Auth, and VS Code Agent View MCP auto-discovery.
	activateLearning(context, {
		callService,
		getGraph: () => provider.getGraph(),
		onDidChangeGraph: provider.onDidChangeTreeData,
		architectureName: () => provider.getGraph() ? currentArchitectureName : undefined,
		reloadActiveArchitecture() {
			const current = provider.getGraph();
			return current ? reloadOpenArchitecture(current.workspaceId, current.architectureId).then(() => undefined) : Promise.resolve();
		}
	});

	// Phase C: CloudForge AI Studio, the chat panel on CloudForge's own agent engine (Ctrl+Alt+I, chat icon).
	context.subscriptions.push(activateAiStudio(context, {
		bindStudio: handler => { studioRequest = handler; },
		bindCanvasAsk: handler => { canvasAsk = handler; },
		selectedNode: () => selectedNode,
		showStudioState: (scope, message) => canvas.showStudioState(scope, message),
		callService,
		getGraph: () => provider.getGraph(),
		onDidChangeGraph: provider.onDidChangeTreeData,
		architectureName: () => provider.getGraph() ? currentArchitectureName : undefined,
		setGuidedPreview(scope, data) {
			const graph = provider.getGraph();
			if (data && graph && graph.workspaceId === scope.workspaceId && graph.architectureId === scope.architectureId && graph.sourceRevision === scope.sourceRevision) {
				canvas.revealGuided(toCanvasSnapshot(graph, currentArchitectureName));
			}
			canvas.setGuidedPreview(scope, data);
		},
		setCanvasComments: (scope, data) => canvas.setCanvasComments(scope, data),
		setCanvasAgents: (scope, data) => canvas.setCanvasAgents(scope, data),
		agentCanvas: (scope, call) => canvas.agentCanvas(scope, call),
		async createArchitecture(wanted, files, layout) {
			const taken = new Set(templatesController.current?.architectures.map(item => item.displayName.toLowerCase()));
			let name = wanted;
			for (let n = 2; taken.has(name.toLowerCase()); n++) { name = `${wanted} ${n}`; }
			return createGeneratedArchitecture(name, files, { templateName: name, layout, remaps: {}, placement: 'asIs' });
		},
		bindBeforeRefresh: ready => { beforeRefresh = ready; },
		async revealCanvas() {
			const graph = provider.getGraph();
			if (!graph) {
				return false;
			}
			canvas.show(toCanvasSnapshot(graph, currentArchitectureName), false);
			// Let the tab become the active editor before it is moved.
			await new Promise(resolve => setTimeout(resolve, 150));
			return true;
		}
	}));

	// Opt-in local architecture linting (TFLint + Trivy). Strictly on-demand: never auto-downloads
	// binaries and never runs in background timers; feeds Problems and Project panel error markers.
	function resolveLocalLintTarget(arg?: unknown): {
		readonly folderUri: Uri;
		readonly displayName: string;
		readonly architectureId?: string;
	} | { readonly error: string } {
		const requestedArchId = typeof arg === 'string'
			? arg
			: isRecord(arg) && isRecord(arg.architecture) && typeof arg.architecture.architectureId === 'string'
				? arg.architecture.architectureId
				: undefined;
		const controller = projectControllerRef.current;
		const project = controller?.current;
		const projectFolder = controller?.projectFolder();
		const activeGraph = provider.getGraph();
		const targetArchId = requestedArchId ?? controller?.activeArchitectureId ?? activeGraph?.architectureId;

		if (project && projectFolder && targetArchId) {
			const architecture = project.architectures.find(item => item.architectureId === targetArchId);
			if (architecture) {
				if (architecture.source !== 'local' || !isPathComponent(architecture.displayName)) {
					return { error: l10n.t('Local architecture linting currently supports local project architectures and opened Terraform folders.') };
				}
				return {
					folderUri: Uri.joinPath(projectFolder, 'architectures', architecture.displayName),
					displayName: architecture.displayName,
					architectureId: architecture.architectureId,
				};
			}
		}

		const workspaceFolder = workspace.workspaceFolders?.[0]?.uri;
		if (workspaceFolder) {
			return {
				folderUri: workspaceFolder,
				displayName: activeGraph ? currentArchitectureName : (workspace.workspaceFolders?.[0]?.name ?? 'workspace'),
				...(activeGraph ? { architectureId: activeGraph.architectureId } : {}),
			};
		}
		return { error: l10n.t('Open a CloudForge project or Terraform folder before running architecture lint.') };
	}

	context.subscriptions.push(
		commands.registerCommand('cloudforge.clearLintFindings', () => {
			lintProblems.clear();
			lintUrisByArchId.clear();
			lintDiagnosticsByArchId.clear();
			architectureDiagnosticsChanged.fire();
		}),
		commands.registerCommand('cloudforge.lintArchitecture', async (arg?: unknown) => {
			const cfg = workspace.getConfiguration('cloudforge');
			const useTflint = cfg.get<boolean>('lint.tflint', true);
			const useTrivy = cfg.get<boolean>('lint.trivy', true);
			if (!useTflint && !useTrivy) {
				const openSettings = l10n.t('Open Settings');
				const choice = await window.showInformationMessage(
					l10n.t('Architecture linting is disabled. Enable TFLint or Trivy in CloudForge settings to run local lint checks.'),
					openSettings
				);
				if (choice === openSettings) {
					await commands.executeCommand('workbench.action.openSettings', 'cloudforge.lint');
				}
				return;
			}

			const target = resolveLocalLintTarget(arg);
			if ('error' in target) {
				void window.showInformationMessage(target.error);
				return;
			}

			const { tflintResult, trivyResult } = await window.withProgress(
				{
					location: ProgressLocation.Notification,
					title: l10n.t('Linting {0}…', target.displayName),
					cancellable: false,
				},
				async () => {
					const [tflintRes, trivyRes] = await Promise.all([
						useTflint ? lintWithTflint(target.folderUri.fsPath) : Promise.resolve(undefined),
						useTrivy ? scanWithTrivy(target.folderUri.fsPath) : Promise.resolve(undefined),
					]);
					return { tflintResult: tflintRes, trivyResult: trivyRes };
				}
			);

			const ranTools: string[] = [];
			const unavailableTools: Array<'tflint' | 'trivy'> = [];
			const failureNotes: string[] = [];
			let truncated = false;

			if (tflintResult) {
				if (tflintResult.status === 'ok') {
					ranTools.push('TFLint');
					truncated = truncated || tflintResult.truncated;
				} else if (tflintResult.status === 'unavailable') {
					unavailableTools.push('tflint');
				} else {
					failureNotes.push(`TFLint: ${tflintResult.message}`);
				}
			}
			if (trivyResult) {
				if (trivyResult.status === 'ok') {
					ranTools.push('Trivy');
					truncated = truncated || trivyResult.truncated;
				} else if (trivyResult.status === 'unavailable') {
					unavailableTools.push('trivy');
				} else {
					failureNotes.push(`Trivy: ${trivyResult.message}`);
				}
			}

			if (ranTools.length === 0) {
				const actions: string[] = [];
				const installTflint = l10n.t('Install TFLint');
				const installTrivy = l10n.t('Install Trivy');
				if (unavailableTools.includes('tflint')) { actions.push(installTflint); }
				if (unavailableTools.includes('trivy')) { actions.push(installTrivy); }
				const parts: string[] = [];
				if (unavailableTools.length > 0) {
					const names = unavailableTools.map(tool => tool === 'tflint' ? 'TFLint' : 'Trivy').join(' and ');
					parts.push(l10n.t('{0} not found on PATH.', names));
				}
				if (failureNotes.length > 0) {
					parts.push(failureNotes.join(' '));
				}
				const choice = await window.showInformationMessage(
					parts.join(' ') || l10n.t('No lint tool completed.'),
					...actions
				);
				if (choice === installTflint) {
					void env.openExternal(Uri.parse('https://github.com/terraform-linters/tflint'));
				} else if (choice === installTrivy) {
					void env.openExternal(Uri.parse('https://trivy.dev'));
				}
				return;
			}

			const tflintFindings = tflintResult?.status === 'ok' ? tflintResult.findings : [];
			const trivyFindings = trivyResult?.status === 'ok' ? trivyResult.findings : [];
			const { findings, counts } = normalizeLintFindings(tflintFindings, trivyFindings);

			const archKey = target.architectureId ?? target.folderUri.toString();
			const previousUris = lintUrisByArchId.get(archKey);
			if (previousUris) {
				for (const uri of previousUris) {
					lintProblems.delete(uri);
				}
			}
			const byUri = new Map<string, { uri: Uri; list: Diagnostic[] }>();
			for (const finding of findings) {
				const segments = finding.file.split('/').filter(Boolean);
				const uri = segments.length > 0
					? Uri.joinPath(target.folderUri, ...segments)
					: Uri.joinPath(target.folderUri, 'main.tf');
				const lineIdx = Math.max(0, (finding.line ?? 1) - 1);
				const colIdx = Math.max(0, (finding.column ?? 1) - 1);
				const range = new Range(new Position(lineIdx, colIdx), new Position(lineIdx, colIdx));
				const diag = new Diagnostic(range, finding.message, toVsSeverity(finding.severity));
				diag.source = finding.tool === 'tflint' ? 'CloudForge (TFLint)' : 'CloudForge (Trivy)';
				diag.code = finding.url
					? { value: finding.code, target: Uri.parse(finding.url) }
					: finding.code;
				const key = uri.toString();
				let bucket = byUri.get(key);
				if (!bucket) {
					bucket = { uri, list: [] };
					byUri.set(key, bucket);
				}
				bucket.list.push(diag);
			}
			const nextUris: Uri[] = [];
			for (const { uri, list } of byUri.values()) {
				lintProblems.set(uri, list);
				nextUris.push(uri);
			}
			lintUrisByArchId.set(archKey, nextUris);
			if (target.architectureId) {
				lintDiagnosticsByArchId.set(target.architectureId, { errors: counts.errors, warnings: counts.warnings });
				architectureDiagnosticsChanged.fire();
			}

			const toolLabel = ranTools.join(' + ');
			const summaryParts: string[] = [];
			if (counts.total === 0) {
				summaryParts.push(l10n.t('Lint ({0}): No issues found in {1}.', toolLabel, target.displayName));
			} else {
				const countTokens: string[] = [
					l10n.t('{0} errors', counts.errors),
					l10n.t('{0} warnings', counts.warnings),
				];
				if (counts.info > 0) {
					countTokens.push(l10n.t('{0} info', counts.info));
				}
				summaryParts.push(l10n.t('Lint ({0}) for {1}: {2}.', toolLabel, target.displayName, countTokens.join(' · ')));
			}
			if (truncated) {
				summaryParts.push(l10n.t('Output capped at safety limit.'));
			}
			if (unavailableTools.length > 0) {
				const missing = unavailableTools.map(tool => tool === 'tflint' ? 'TFLint' : 'Trivy').join(', ');
				summaryParts.push(l10n.t('{0} not found on PATH.', missing));
			}
			if (failureNotes.length > 0) {
				summaryParts.push(failureNotes.join(' '));
			}

			if (counts.total > 0) {
				const showProblems = l10n.t('Show Problems');
				const choice = await window.showInformationMessage(summaryParts.join(' '), showProblems);
				if (choice === showProblems) {
					await commands.executeCommand('workbench.actions.view.problems');
				}
			} else {
				void window.showInformationMessage(summaryParts.join(' '));
			}
		}),
	);

	void runStartupSequence();

	/**
	 * Startup warm-up, behind a usable window: start the service and reopen the project and last
	 * architecture, load provider schemas so Studio forms open instantly, then check this
	 * architecture's providers (which raises the Get Ready prompt when something is missing).
	 * Nothing here downloads or reaches the network.
	 */
	async function runStartupSequence(): Promise<void> {
		const startupOutput = window.createOutputChannel(l10n.t('CloudForge Startup'));
		const sequence = new StartupSequence([
			{ id: 'project', label: l10n.t('Start the service and open the project') },
			{ id: 'schemas', label: l10n.t('Load provider schemas') },
			{ id: 'providers', label: l10n.t('Check this architecture\'s providers') },
		]);
		context.subscriptions.push(startupOutput, showStartupStatus(sequence, startupOutput));
		await sequence.run('project', async () => {
			const controller = projectControllerRef.current;
			if (!controller) {
				return { skipped: l10n.t('projects are not available') };
			}
			// Done when the last architecture is on screen, without waiting for later prompts.
			let subscription: { dispose(): void } | undefined;
			const graphShown = new Promise<void>(resolve => {
				subscription = provider.onDidChangeTreeData(() => { if (provider.getGraph()) { resolve(); } });
			});
			try {
				await Promise.race([controller.connect(), graphShown]);
			} finally {
				subscription?.dispose();
			}
			const project = controller.current;
			if (!project) {
				return { skipped: l10n.t('no CloudForge project in this window') };
			}
			return provider.getGraph()
				? l10n.t('{0} open, {1} architectures', currentArchitectureName, project.architectures.length)
				: l10n.t('{0} architectures, none open', project.architectures.length);
		});
		if (!workspace.getConfiguration('cloudforge').get<boolean>('startup.preload', true)) {
			sequence.skip('schemas', l10n.t('turned off in settings'));
			sequence.skip('providers', l10n.t('turned off in settings'));
			return;
		}
		await sequence.run('schemas', async () => {
			const snapshots = await loadCatalogueSnapshots();
			if (!snapshots.length) {
				return { skipped: l10n.t('none downloaded yet') };
			}
			await loadCatalogueTypes();
			return l10n.t('{0} schemas', snapshots.length);
		});
		await sequence.run('providers', async () => {
			if (!provider.getGraph()) {
				return { skipped: l10n.t('no architecture open') };
			}
			await providersView.refresh();
			const model = providersView.current;
			if (!model) {
				throw new Error(l10n.t('the provider report could not be read'));
			}
			return model.attentionCount
				? l10n.t('{0} of {1} need attention', model.attentionCount, model.project.length)
				: l10n.t('{0} ready', model.project.length);
		});
	}
}
