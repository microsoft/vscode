/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Shared sanitized protocol between the CloudForge extension host and the read-only Architecture
// Canvas Webview. Pure TypeScript with zero runtime `vscode` or DOM imports.
// Trust boundary: Webviews never receive or send filesystem paths or process commands.

import { MAX_PASTED_TERRAFORM } from '../templates/pastedTerraform.ts';
import { knownArmType, type AzureExistingResourcesPayload } from './existingCloudResources.ts';
import type { FormSchema } from './schemaForm';
import { keptPage, type KeptPage } from '../documents/pageProtocol.ts';
import type { ValidationRun } from './validationRunner';
import type { CloudDriftView } from '../deploy/cloudDrift';
import type { DeploymentView } from '../deploy/deployment';
import type { AzureVmPricesPayload } from '../pricing/azureRetailPrices';

/** Azure retail (list) prices for VM sizes in one region; see `pricing/azureRetailPrices.ts`. */
export type CanvasAzureVmPricesPayload = AzureVmPricesPayload;

export interface CanvasCostBadge {
	/** Monthly list price in `currency`; undefined when no part of the resource has a price. */
	readonly monthly?: number;
	/** Some part could not be priced, so `monthly` is a lower bound. */
	readonly partial: boolean;
	readonly free: boolean;
}

export interface CanvasCostBadges {
	readonly sourceRevision: string;
	readonly currency: string;
	/** Keyed by Terraform address (`type.name`, `module.name`). */
	readonly items: Readonly<Record<string, CanvasCostBadge>>;
}

export type CanvasCommentSeverity = 'info' | 'suggestion' | 'warning' | 'risk';

/** A comment an agent or a person pinned to a resource (by Terraform address); presentation only. */
export interface CanvasComment {
	readonly id: string;
	readonly target: string;
	readonly text: string;
	readonly severity: CanvasCommentSeverity;
	readonly author: string;
	readonly createdAt: string;
	readonly replies: number;
	readonly lastReply?: string;
	/** The newest replies, oldest first. */
	readonly thread?: readonly { readonly author: string; readonly text: string }[];
	/** Edits of the canvas a model proposes. The Studio checks them, and only a person applies them. */
	readonly edits?: readonly unknown[];
}

export interface CanvasComments {
	readonly items: readonly CanvasComment[];
	/** The model that answers a comment, when one is chosen. */
	readonly model?: string;
}

/** What the agents in Agent Studio are doing to this architecture now. Drawn over the canvas, never part of it. */
export interface CanvasAgents {
	readonly marks: readonly CanvasAgentMark[];
	/** Terraform addresses agents renamed, so a block keeps its place under its new name. */
	readonly renamed: readonly (readonly [string, string])[];
}
export interface CanvasAgentMark {
	readonly address: string;
	readonly agent: string;
	/** 0 to 5: every agent has its own colour. */
	readonly colour: number;
	/** `working`: it holds the block, so no other agent changes it. `changed`: it changed the block just now. */
	readonly state: 'working' | 'changed';
}

/** What an agent asks of the open drawing. The Studio checks and carries it out. */
export interface AgentCanvasCall {
	readonly agent: string;
	readonly request: Readonly<Record<string, unknown>>;
}
/** The service refuses longer answers to an agent. */
export const MAX_AGENT_CANVAS_ANSWER = 60 * 1024;

/** A comment written on the canvas, and what to ask the model about it. */
export interface CanvasAsk {
	readonly requestId: number;
	/** A Terraform address, or `canvas:` and the id of a drawing. */
	readonly target: string;
	/** What the person wrote; empty when the model is asked to put its own edits right. */
	readonly text: string;
	/** The whole question; absent to only keep the comment. */
	readonly prompt?: string;
	/** Continues this comment. */
	readonly id?: string;
}

export interface CanvasAnswer {
	readonly requestId: number;
	readonly id?: string;
	readonly problem?: string;
}

export const MAX_CANVAS_ASK = 60_000;
export const canvasCommentActions = ['open', 'resolve', 'ask', 'applied', 'dismiss', 'stop'] as const;
export type CanvasCommentAction = typeof canvasCommentActions[number];

export type CanvasViewMode = 'visual' | 'technical';
export type CanvasTheme = 'workbench' | 'light' | 'dark';
export type CanvasGridMode = 'lines' | 'dots' | 'none';
export type ArchitectureLayer = 'infrastructure' | 'platforms' | 'applications' | 'security' | 'operations';
export type CanvasFrameColor = 'blue' | 'emerald' | 'amber' | 'violet' | 'slate';
export type CanvasAnnotationColor = 'amber' | 'blue' | 'emerald' | 'rose';
export type ExportFormat = 'svg' | 'png' | 'pptx' | 'markdown' | 'html' | 'bicep' | 'arm' | 'cloudformation' | 'k8s' | 'bundle';

export const ARCHITECTURE_LAYERS: readonly ArchitectureLayer[] = [
	'infrastructure',
	'platforms',
	'applications',
	'security',
	'operations',
];

export interface CanvasPoint {
	readonly x: number;
	readonly y: number;
}

export interface CanvasFrame {
	readonly id: string;
	readonly title: string;
	readonly color: CanvasFrameColor;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface CanvasAnnotation {
	readonly id: string;
	readonly text: string;
	readonly color: CanvasAnnotationColor;
	readonly x: number;
	readonly y: number;
	readonly width: number;
}

export interface ArchitectureCheckpoint {
	readonly id: string;
	readonly name: string;
	readonly createdAtIso: string;
	readonly baseSourceRevision: string;
	readonly nodes: readonly CanvasNodeSummary[];
	readonly edges: readonly CanvasEdgeSummary[];
	readonly addedIds: readonly string[];
	readonly deletedIds: readonly string[];
	readonly modifiedDraftIds: readonly string[];
	readonly note?: string;
}

export interface SampleValidationContext {
	readonly label: string;
	readonly environment: 'dev' | 'staging' | 'prod';
	readonly region: string;
	readonly capturedAtIso: string;
	readonly sourceRevision: string;
	readonly schemaVersion: string;
}

export interface CanvasCatalogueSnapshot {
	readonly address: string;
	readonly version: string;
	readonly formatVersion: string;
	readonly sha256: string;
	readonly resourceCount: number;
	readonly dataSourceCount: number;
}

/** Resource types of the newest imported snapshot for one provider, for the Studio palette. */
export interface CanvasSchemaPreview {
	readonly resourceId: string;
	readonly hcl: string;
	readonly diagnostics: readonly { readonly path: string; readonly message: string; readonly severity: 'error' | 'warning' }[];
	readonly hasErrors: boolean;
	readonly providerVersion: string;
}

export interface CanvasCatalogueTypes {
	readonly provider: 'azure' | 'aws' | 'gcp' | 'azuread';
	readonly dataSources?: readonly string[]; readonly configurationFields?: readonly string[];
	readonly version: string;
	readonly resources: readonly string[];
	/** Every downloaded schema version for this provider, newest first, for the palette version picker. */
	readonly versions?: readonly string[];
	/** The user chose the bundled catalogue: `resources` is empty and Studio shows the bundled types. */
	readonly bundled?: boolean;
}

export interface DraftSaveFinding {
	readonly code: string;
	readonly file: string;
	readonly line?: number;
}

export interface DraftSavePreviewResult {
	readonly fileName: string;
	readonly created: boolean;
	readonly sourceRevision: string;
	readonly beforeSha256?: string;
	readonly afterSha256: string;
	readonly addedLines: number;
	readonly removedLines: number;
	readonly findings: readonly DraftSaveFinding[];
	readonly previewToken: string;
	/** Present when the service folded the draft into the file on disk (`previewFocusedSave`). */
	readonly merge?: DraftSaveMergeSummary;
}

/** Block addresses a focused save changes; everything else in the file is kept as written. */
export interface DraftSaveMergeSummary {
	readonly updated: readonly string[];
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly unchanged: number;
	readonly preserved: number;
	readonly skipped: readonly string[];
	readonly renamed: readonly { readonly from: string; readonly to: string }[];
}

export interface DraftSaveApplyResult {
	readonly fileName: string;
	readonly created: boolean;
	readonly newSourceRevision: string;
	readonly bytesWritten: number;
}

/** One file of a `previewFocusedSaveBatch` call, as the webview sends it. */
export interface SaveAllFile {
	readonly fileName: string;
	readonly contents: string;
	readonly removeAddresses?: readonly string[];
	readonly renames?: readonly { readonly from: string; readonly to: string }[];
	readonly baseContents?: string;
}

export interface SaveAllPreviewFile {
	readonly fileName: string;
	readonly created: boolean;
	readonly changed: boolean;
	readonly addedLines: number;
	readonly removedLines: number;
	readonly findings: readonly DraftSaveFinding[];
	readonly merge?: DraftSaveMergeSummary;
}

/** Several files merged under one preview token; nothing is written until `applySaveAll`. */
export interface SaveAllPreviewResult {
	readonly sourceRevision: string;
	readonly files: readonly SaveAllPreviewFile[];
	readonly previewToken: string;
	/** Organise files (`previewBlockMoves`): the blocks that move. */
	readonly moved?: readonly BlockMove[];
}

/** One block an Organise files preview moves, by Terraform address. */
export interface BlockMove {
	readonly address: string;
	readonly from: string;
	readonly to: string;
}

export interface SaveAllApplyResult {
	readonly files: readonly { readonly fileName: string; readonly created: boolean; readonly bytesWritten: number }[];
	readonly newSourceRevision: string;
}

export interface DraftSaveError {
	readonly code: string;
	readonly message: string;
}

export interface CanvasCloudRegion {
	readonly name: string;
	readonly displayName: string;
	readonly availabilityZones: readonly string[];
	readonly geography?: string;
}

export interface CanvasCloudRegionsPayload {
	readonly discovery?: 'loading' | 'ok' | 'failed' | 'credentials' | 'signInRequired' | 'unlinked' | 'changed' | 'timedOut';
	readonly provider: 'azure' | 'aws' | 'google';
	readonly source: 'authenticatedScopeApi' | 'bundledPublicFallback';
	readonly refreshedAt: string;
	readonly stale: boolean;
	readonly isFallback: boolean;
	readonly regions: readonly CanvasCloudRegion[];
}

export interface CanvasAzureVmSkuInfo {
	readonly name: string;
	readonly family?: string;
	readonly tier?: string;
	readonly vCpus?: number;
	readonly memoryGb?: number;
	readonly zones: readonly string[];
	readonly restricted: boolean;
	readonly restrictedZones?: readonly string[];
	readonly restrictionReason?: string;
}

export type CanvasAzureVmSizesStatus = 'ok' | 'cliMissing' | 'notSignedIn' | 'noAccess' | 'timedOut' | 'failed';

export interface CanvasAzureVmSizesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly skus: readonly CanvasAzureVmSkuInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzureAksVersionInfo {
	readonly version: string;
	readonly isDefault: boolean;
	readonly isPreview: boolean;
	readonly isLts: boolean;
}

export interface CanvasAzureAksVersionsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly versions: readonly CanvasAzureAksVersionInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzureDiskSkuInfo {
	readonly name: string;
	readonly tier?: string;
	readonly zones: readonly string[];
	readonly restricted: boolean;
	readonly restrictionReason?: string;
}

export interface CanvasAzureDiskSkusPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly skus: readonly CanvasAzureDiskSkuInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzureVmImageInfo {
	readonly alias?: string;
	readonly publisher: string;
	readonly offer: string;
	readonly sku: string;
	readonly version: string;
}

export interface CanvasAzureVmImagesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly images: readonly CanvasAzureVmImageInfo[];
	readonly truncated: boolean;
}

export interface CanvasAwsInstanceTypeInfo {
	readonly name: string;
	readonly family?: string;
	readonly zones: readonly string[];
}

export interface CanvasAwsInstanceTypesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly region: string;
	readonly refreshedAt: string;
	readonly instanceTypes: readonly CanvasAwsInstanceTypeInfo[];
	readonly truncated: boolean;
}

export interface CanvasAwsEksVersionInfo {
	readonly version: string;
	readonly status?: string;
	readonly isDefault: boolean;
	readonly defaultPlatformVersion?: string;
}

export interface CanvasAwsEksVersionsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly region: string;
	readonly refreshedAt: string;
	readonly versions: readonly CanvasAwsEksVersionInfo[];
	readonly truncated: boolean;
}

export interface CanvasGcpMachineTypeInfo {
	readonly name: string;
	readonly guestCpus?: number;
	readonly memoryMb?: number;
	readonly isSharedCpu: boolean;
	readonly description?: string;
}

export interface CanvasGcpMachineTypesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly machineTypes: readonly CanvasGcpMachineTypeInfo[];
	readonly truncated: boolean;
}

export interface CanvasGcpGkeVersionInfo {
	readonly version: string;
	readonly isDefault: boolean;
	readonly channel?: string;
}

export interface CanvasGcpGkeVersionsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly versions: readonly CanvasGcpGkeVersionInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzurePostgresSkuInfo {
	readonly skuName: string;
	readonly tier: string;
	readonly vCores?: number;
	readonly memoryGb?: number;
	readonly zones: readonly string[];
	readonly zoneRedundantHa: boolean;
}

export interface CanvasAzurePostgresSkusPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly skus: readonly CanvasAzurePostgresSkuInfo[];
	readonly versions: readonly string[];
	readonly truncated: boolean;
}

export interface CanvasAwsRdsInstanceClassInfo {
	readonly name: string;
	readonly multiAz: boolean;
}

export interface CanvasAwsRdsOfferingsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly region: string;
	readonly engine: string;
	readonly refreshedAt: string;
	readonly instanceClasses: readonly CanvasAwsRdsInstanceClassInfo[];
	readonly versions: readonly string[];
	readonly truncated: boolean;
}

export interface CanvasGcpSqlTierInfo {
	readonly name: string;
	readonly ramBytes?: number;
	readonly diskQuotaBytes?: number;
}

export interface CanvasGcpSqlTiersPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly tiers: readonly CanvasGcpSqlTierInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzureStorageSkuInfo {
	readonly name: string;
	readonly tier: string;
	readonly kind: string;
	readonly replication: string;
	readonly zones: readonly string[];
	readonly restricted: boolean;
	readonly restrictionReason?: string;
}

export interface CanvasAzureStorageSkusPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly skus: readonly CanvasAzureStorageSkuInfo[];
	readonly truncated: boolean;
}

export interface CanvasAwsAvailabilityZoneInfo {
	readonly zoneName: string;
	readonly zoneId?: string;
	readonly zoneType?: string;
	readonly state?: string;
}

export interface CanvasAwsAvailabilityZonesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly region: string;
	readonly refreshedAt: string;
	readonly zones: readonly CanvasAwsAvailabilityZoneInfo[];
	readonly truncated: boolean;
}

export interface CanvasGcpZoneInfo {
	readonly name: string;
	readonly status?: string;
}

export interface CanvasGcpZonesPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly location: string;
	readonly refreshedAt: string;
	readonly zones: readonly CanvasGcpZoneInfo[];
	readonly truncated: boolean;
}

export interface CanvasAzureResourceGroupInfo {
	readonly name: string;
	readonly location: string;
	readonly state?: string;
}

export interface CanvasAzureResourceGroupsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly refreshedAt: string;
	readonly groups: readonly CanvasAzureResourceGroupInfo[];
	readonly truncated: boolean;
}

export interface CanvasAwsVpcInfo {
	readonly vpcId: string;
	readonly cidrBlock?: string;
	readonly isDefault: boolean;
	readonly state?: string;
	readonly name?: string;
}

export interface CanvasAwsVpcsPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly region: string;
	readonly refreshedAt: string;
	readonly vpcs: readonly CanvasAwsVpcInfo[];
	readonly truncated: boolean;
}

export interface CanvasGcpNetworkInfo {
	readonly name: string;
	readonly autoCreateSubnetworks: boolean;
	readonly routingMode?: string;
}

export interface CanvasGcpNetworksPayload {
	readonly status: CanvasAzureVmSizesStatus;
	readonly detail?: string;
	readonly refreshedAt: string;
	readonly networks: readonly CanvasGcpNetworkInfo[];
	readonly truncated: boolean;
}

export interface CanvasProviderDependency {
	readonly display: string;
	readonly address?: string;
	readonly status: 'locked' | 'unlocked' | 'lockOutsideConstraints' | 'noMatchingRelease' | 'conflict';
	readonly lockedVersion?: string;
	readonly conflictCount: number;
	readonly requirementCount: number;
	/** Every condition from every requirement, such as `~> 5.14, < 5.40`. */
	readonly constraint?: string;
}

export interface CanvasDependencyReport {
	readonly sourceRevision: string;
	readonly engine: 'opentofu' | 'terraform';
	readonly engineInferred: boolean;
	readonly lockState: 'absent' | 'valid' | 'invalid' | 'unreadable';
	readonly lockEntries?: readonly { readonly address: string; readonly version: string }[];
	readonly providers: readonly CanvasProviderDependency[];
	readonly unusedLockEntries: readonly string[];
	readonly diagnosticCount: number;
}

export interface CanvasModuleVariable {
	readonly name: string;
	readonly typeExpr?: string;
	readonly description?: string;
	readonly required: boolean;
	readonly sensitive: boolean;
	readonly hasDefault: boolean;
}

export interface CanvasModuleOutput {
	readonly name: string;
	readonly description?: string;
	readonly sensitive: boolean;
}

export interface CanvasChildModuleRef {
	readonly name: string;
	readonly source: string;
	readonly isLocal: boolean;
}

export interface CanvasModuleInspection {
	readonly modulePath: readonly string[];
	readonly status: 'local' | 'external';
	readonly sourceKind: 'local' | 'registry' | 'git' | 'remote';
	readonly source: string;
	readonly moduleRevision?: string;
	readonly passedInputs: readonly string[];
	readonly variables: readonly CanvasModuleVariable[];
	readonly outputs: readonly CanvasModuleOutput[];
	readonly childModules: readonly CanvasChildModuleRef[];
	readonly graph: CanvasGraphSnapshot | null;
}

export interface CanvasSchemaImpactedItem {
	readonly resourceAddress: string;
	readonly kind: 'resource' | 'dataSource';
	readonly typeName: string;
	readonly path?: string;
	readonly breaking: boolean;
	readonly summary: string;
}

export interface CanvasSchemaDiffReport {
	readonly provider: string;
	readonly fromVersion: string;
	readonly toVersion: string;
	readonly addedTypeCount: number;
	readonly removedTypeCount: number;
	readonly pathChangeCount: number;
	readonly impactedArchitectureItems: readonly CanvasSchemaImpactedItem[];
	readonly hasBreakingChanges: boolean;
	readonly hasArchitectureBreakingChanges: boolean;
	readonly truncated: boolean;
}

export interface CanvasExportAuditReport {
	readonly sourceRevision: string;
	readonly engine: 'openTofu' | 'terraform';
	readonly engineInferred: boolean;
	readonly reproducible: boolean;
	readonly lockState: 'absent' | 'valid' | 'invalid' | 'unreadable';
	readonly lockEntryCount: number;
	readonly moduleCount: number;
	readonly unresolvedReasonKinds: readonly string[];
}

export interface CanvasDetectedEngine {
	readonly engine: 'openTofu' | 'terraform';
	readonly status: 'available' | 'missing' | 'failed';
	readonly version?: string;
	readonly platform?: string;
	readonly message?: string;
}

export interface CanvasEngineValidateDiagnostic {
	readonly severity: 'error' | 'warning';
	readonly summary: string;
	readonly detail?: string;
	readonly address?: string;
	readonly filename?: string;
	readonly line?: number;
	readonly column?: number;
}

export interface CanvasEngineValidateReport {
	readonly sourceRevision: string;
	readonly engine: 'openTofu' | 'terraform';
	readonly engineVersion: string;
	readonly engineInferred: boolean;
	readonly valid: boolean;
	readonly errorCount: number;
	readonly warningCount: number;
	readonly durationMs: number;
	readonly diagnostics: readonly CanvasEngineValidateDiagnostic[];
	readonly truncated: boolean;
}

export type CanvasEnginePlanActionKind = 'create' | 'update' | 'replace' | 'delete' | 'read' | 'no-op';

export interface CanvasEnginePlanSummary {
	readonly create: number;
	readonly update: number;
	readonly replace: number;
	readonly delete: number;
	readonly read: number;
	readonly noOp: number;
	readonly total: number;
}

export interface CanvasEnginePlanResourceChange {
	readonly address: string;
	readonly moduleAddress?: string;
	readonly mode: 'managed' | 'data';
	readonly typeName: string;
	readonly name: string;
	readonly providerName?: string;
	readonly actions: readonly string[];
	readonly actionKind: CanvasEnginePlanActionKind;
	readonly hasSensitiveAttributes: boolean;
	readonly changedAttributePaths: readonly string[];
}

export interface CanvasEnginePlanOutputChange {
	readonly name: string;
	readonly actions: readonly string[];
	readonly sensitive: boolean;
}

export interface CanvasEnginePlanReport {
	readonly sourceRevision: string;
	readonly engine: 'openTofu' | 'terraform';
	readonly engineVersion: string;
	readonly engineInferred: boolean;
	readonly status: 'planned' | 'failed';
	readonly formatVersion?: string;
	readonly errored: boolean;
	readonly durationMs: number;
	readonly summary: CanvasEnginePlanSummary;
	readonly resourceChanges: readonly CanvasEnginePlanResourceChange[];
	readonly outputChanges: readonly CanvasEnginePlanOutputChange[];
	readonly diagnostics: readonly CanvasEngineValidateDiagnostic[];
	readonly truncated: boolean;
	/** Linked cloud accounts the plan ran with, confirmed by a sign-in check (masked); empty when credential-free. */
	readonly cloudTargets?: readonly CanvasPlanCloudTarget[];
}

export interface CanvasPlanCloudTarget {
	readonly provider: 'azure' | 'aws' | 'google';
	/** A provider alias (`west` for `azurerm.west`) that planned against its own linked account. */
	readonly alias?: string;
	readonly signedInAs?: string;
	readonly targetName?: string;
}

export interface CanvasMirrorPackageKey {
	readonly address: string;
	readonly version: string;
	readonly platform: string;
}

export interface CanvasMirrorPackageSummary {
	readonly key: CanvasMirrorPackageKey;
	readonly sizeBytes: number;
	readonly sha256: string;
	readonly recordedAt: string;
	readonly publisher?: string;
}

export interface CanvasCorruptedMirrorPackage {
	readonly key: CanvasMirrorPackageKey;
	readonly reason: string;
}

export interface CanvasOfflineMirrorReadiness {
	readonly sourceRevision: string;
	readonly engine: 'openTofu' | 'terraform';
	readonly engineInferred: boolean;
	readonly lockState: 'absent' | 'valid' | 'invalid' | 'unreadable';
	readonly isReady: boolean;
	readonly ready: readonly CanvasMirrorPackageKey[];
	readonly missing: readonly CanvasMirrorPackageKey[];
	readonly corrupted: readonly CanvasCorruptedMirrorPackage[];
}

export interface CanvasEngineInitOfflineReport {
	readonly sourceRevision: string;
	readonly engine: 'openTofu' | 'terraform';
	readonly engineVersion: string;
	readonly engineInferred: boolean;
	readonly status: 'initialized' | 'failed';
	readonly exitCode: number;
	readonly durationMs: number;
	readonly summary: string;
	/** True when init wrote a new `.terraform.lock.hcl` for an architecture that had none. */
	readonly lockFileCreated?: boolean;
}

export interface CanvasViewport {
	readonly x: number;
	readonly y: number;
	readonly zoom: number;
}

export interface CanvasNodeSummary {
	readonly id: string;
	readonly kind: string;
	readonly resourceType: string | null;
	readonly name: string;
	readonly label: string;
	readonly hasSource: boolean;
	readonly sourceFile?: string;
	readonly sourceLine?: number;
}

export interface CanvasEdgeSummary {
	readonly fromId: string;
	readonly toId: string;
	readonly kind: string;
}

/** Where the service found a graph diagnostic: a project-relative .tf file and a 1-based line. */
export interface CanvasDiagnosticSource {
	readonly file: string;
	readonly line: number;
	readonly column?: number;
}

export interface CanvasDiagnosticSummary {
	readonly code: string;
	readonly severity: string;
	readonly message: string;
	readonly source?: CanvasDiagnosticSource;
}

/** Reads the service's `source` range on a graph diagnostic; anything unsafe or malformed is dropped. */
export function parseDiagnosticSource(raw: unknown): CanvasDiagnosticSource | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as { file?: unknown; line?: unknown; column?: unknown };
	const line = value.line;
	const column = value.column;
	if (
		typeof value.file !== 'string' || value.file.length > 255 || value.file.startsWith('.')
		|| !/^[^<>:"/\\|?*\u0000-\u001f]+\.tf(\.json)?$/i.test(value.file)
		|| typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1
	) {
		return undefined;
	}
	return {
		file: value.file,
		line,
		...(typeof column === 'number' && Number.isSafeInteger(column) && column >= 1 ? { column } : {}),
	};
}

export interface CanvasGraphSnapshot {
	readonly workspaceId: string;
	readonly architectureId: string;
	readonly architectureName: string;
	readonly sourceRevision: string;
	readonly status: 'complete' | 'partial';
	readonly nodes: readonly CanvasNodeSummary[];
	readonly edges: readonly CanvasEdgeSummary[];
	readonly diagnostics: readonly CanvasDiagnosticSummary[];
}

export interface CanvasLiveBufferFileState {
	readonly relativePath: string;
	readonly kind: 'hcl' | 'tfvars' | 'lockfile';
	readonly origin: 'ephemeralBuffer' | 'diskBaseline';
	readonly documentVersion?: number;
	readonly dirty: boolean;
	readonly parseStatus: 'valid' | 'invalid' | 'metadataOnly' | 'childModuleOnly';
	readonly projectedInRootGraph: boolean;
	readonly redacted: boolean;
}

export interface CanvasLiveBufferDiagnostic {
	readonly code: string;
	readonly severity: string;
	readonly message: string;
	readonly origin: 'ephemeralBuffer' | 'diskBaseline';
	readonly documentVersion?: number;
	readonly file?: string;
	readonly line?: number;
}

export type CanvasLiveProjectionStatus = 'saved' | 'live' | 'partial' | 'invalid' | 'stale' | 'unavailable';

export interface CanvasLiveProjectionPayload {
	readonly workspaceId: string;
	readonly architectureId: string;
	readonly diskSourceRevision: string;
	readonly ephemeralSnapshotKey?: string;
	readonly generation: number;
	readonly status: CanvasLiveProjectionStatus;
	readonly incomplete: boolean;
	readonly hasDirtyBuffers: boolean;
	readonly dirtyFiles: readonly string[];
	readonly omittedFiles: readonly { readonly relativePath: string; readonly reason: string }[];
	readonly fileStates: readonly CanvasLiveBufferFileState[];
	readonly diagnostics: readonly CanvasLiveBufferDiagnostic[];
	readonly graph?: CanvasGraphSnapshot;
	readonly resourceValues?: unknown;
	readonly reason?: string;
}

export interface CanvasViewState {
	readonly libraryProvider?: 'azure' | 'aws' | 'gcp';
	readonly defaultRegions?: Partial<Record<'azure' | 'aws' | 'gcp', string>>;
	readonly mode: CanvasViewMode;
	readonly theme: CanvasTheme;
	readonly grid: CanvasGridMode;
	readonly selectedId: string | null;
	readonly focusedWorkspaceOpen: boolean;
	readonly inspectorOpen: boolean;
	readonly listOpen: boolean;
	readonly collapsedGroups: readonly string[];
	readonly viewports: Partial<Record<CanvasViewMode, CanvasViewport>>;
	readonly hiddenLayers: readonly ArchitectureLayer[];
	readonly snapToGrid: boolean;
	readonly frames: readonly CanvasFrame[];
	readonly annotations: readonly CanvasAnnotation[];
	readonly nodePositions: Partial<Record<CanvasViewMode, Readonly<Record<string, CanvasPoint>>>>;
	readonly checkpoints: readonly ArchitectureCheckpoint[];
	readonly sampleContext: SampleValidationContext | null;
	/**
	 * Technical Graph presentation (lens, layout, spacing, graph-only pins). Stored apart from
	 * `nodePositions` so the graph can never move a resource in the Architecture design.
	 */
	readonly graph?: CanvasGraphViewState;
	/** What was drawn on the canvas (drawings, lines, groups, layers), as the Studio wrote it; the Studio checks it on reading. */
	readonly board?: CanvasBoard;
	/** Per-resource icon choices (Library icon, Replace icon, icon size), which Terraform does not record. */
	readonly appearance?: Readonly<Record<string, CanvasResourceAppearance>>;
	/** Resource id → Terraform address when the state was written, so the Studio can follow renumbered node ids. */
	readonly addresses?: Readonly<Record<string, string>>;
	/** 'template' while the layout is still the one a template placed; the Studio may repair its containment once. */
	readonly layoutOrigin?: 'template' | 'user';
}

export interface CanvasResourceAppearance {
	readonly icon?: string;
	readonly iconSize?: number;
	readonly iconKind?: string;
	readonly override?: { readonly provider: 'azure' | 'aws' | 'gcp'; readonly icon: string; readonly label: string };
	readonly visualParent?: string | null;
	readonly containerSize?: { readonly width: number; readonly height: number };
	/** A container shown as just its icon and name. */
	readonly containerStyle?: 'icon';
	/** The colours chosen for a container box. */
	readonly containerFill?: string;
	readonly containerBorder?: string;
	/** The page of documentation written on it. */
	readonly doc?: { readonly kind: string; readonly body: string };
}

/** Covers the 2,000-resource graph limit, so every icon keeps its appearance. */
const MAX_APPEARANCE_ENTRIES = 2048;
const isIconPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.svg$/.test(value) && !value.includes('..');

export interface CanvasComponent {
	readonly id: string;
	readonly name: string;
	readonly createdAt: number;
	readonly architecture: Readonly<Record<string, unknown>>;
}

/** Components belong to a project and are shared by its architectures. */
export interface CanvasComponentList {
	readonly components: readonly CanvasComponent[];
	/** The project they belong to; absent when none is open. */
	readonly project?: string;
	/** How many wait outside any project, ready to be moved into this one. */
	readonly loose?: number;
}

export interface CanvasBoard {
	readonly items: readonly unknown[];
	readonly connections: readonly unknown[];
	readonly groups?: readonly unknown[];
	readonly layerOrder?: readonly unknown[];
	readonly dependencyStyles?: Readonly<Record<string, unknown>>;
	readonly views?: readonly unknown[];
}

/** One page of documentation, and all the pages on the resources of one architecture. */
const MAX_DOC_CHARS = 20_000;
const MAX_ALL_DOC_CHARS = 1024 * 1024;
const MAX_BOARD_CHARS = 1024 * 1024;

/** A plain-data copy of the drawn board with only its known parts, or undefined when it is malformed or too large. */
function sanitizeBoard(value: unknown): CanvasBoard | undefined {
	if (!isRecord(value) || !Array.isArray(value.items) || !Array.isArray(value.connections)) {
		return undefined;
	}
	try {
		const text = JSON.stringify({
			items: value.items.filter(isRecord),
			connections: value.connections.filter(isRecord),
			...(Array.isArray(value.groups) ? { groups: value.groups.filter(isRecord) } : {}),
			...(Array.isArray(value.layerOrder) ? { layerOrder: value.layerOrder.filter(id => typeof id === 'string') } : {}),
			...(isRecord(value.dependencyStyles) ? { dependencyStyles: value.dependencyStyles } : {}),
			...(Array.isArray(value.views) ? { views: value.views.filter(isRecord).slice(0, 40) } : {}),
		});
		return text.length <= MAX_BOARD_CHARS ? JSON.parse(text) as CanvasBoard : undefined;
	} catch {
		return undefined;
	}
}

/** Keeps only well-formed icon paths, sizes and kinds; unknown keys are dropped. */
const TERRAFORM_ADDRESS = /^(?:module\.[A-Za-z_][A-Za-z0-9_-]{0,127}|(?:data\.)?[A-Za-z][A-Za-z0-9_]{0,127}\.[A-Za-z_][A-Za-z0-9_-]{0,127})$/;

/** At most 512 `id → type.name` / `module.name` pairs; anything else is dropped. */
export function sanitizeResourceAddresses(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const result: Record<string, string> = {};
	let count = 0;
	for (const [id, address] of Object.entries(value)) {
		if (count >= MAX_NODE_POSITIONS) {
			break;
		}
		if (isOpaqueId(id) && typeof address === 'string' && TERRAFORM_ADDRESS.test(address)) {
			result[id] = address;
			count++;
		}
	}
	return count ? result : undefined;
}

export function sanitizeResourceAppearance(value: unknown): Record<string, CanvasResourceAppearance> | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const out: Record<string, CanvasResourceAppearance> = {};
	let count = 0; let documentation = 0;
	for (const [id, raw] of Object.entries(value)) {
		if (count >= MAX_APPEARANCE_ENTRIES) {
			break;
		}
		if (!isOpaqueId(id) || !isRecord(raw)) {
			continue;
		}
		const icon = isIconPath(raw.icon) ? raw.icon : undefined;
		const iconSize = typeof raw.iconSize === 'number' && Number.isFinite(raw.iconSize) && raw.iconSize >= 16 && raw.iconSize <= 256 ? Math.round(raw.iconSize) : undefined;
		const iconKind = typeof raw.iconKind === 'string' && /^[A-Za-z]{1,32}$/.test(raw.iconKind) ? raw.iconKind : undefined;
		const o = raw.override;
		const label = isRecord(o) ? sanitizeShortText(o.label, 120) : undefined;
		const override = isRecord(o) && (o.provider === 'azure' || o.provider === 'aws' || o.provider === 'gcp') && isIconPath(o.icon) && label ? { provider: o.provider as 'azure' | 'aws' | 'gcp', icon: o.icon, label } : undefined;
		const visualParent = raw.visualParent === null || (typeof raw.visualParent === 'string' && TERRAFORM_ADDRESS.test(raw.visualParent)) ? raw.visualParent : undefined;
		const size = raw.containerSize;
		const validDimension = (dimension: unknown): dimension is number => typeof dimension === 'number' && Number.isFinite(dimension) && dimension > 0 && dimension <= 1_000_000;
		const containerSize = isRecord(size) && validDimension(size.width) && validDimension(size.height) ? { width: size.width, height: size.height } : undefined;
		const page = raw.doc;
		const doc = isRecord(page) && typeof page.kind === 'string' && /^[a-z]{1,16}$/.test(page.kind) && typeof page.body === 'string' && page.body.length <= MAX_DOC_CHARS && documentation + page.body.length <= MAX_ALL_DOC_CHARS ? { kind: page.kind, body: page.body } : undefined;
		documentation += doc?.body.length ?? 0;
		const containerStyle = raw.containerStyle === 'icon' ? raw.containerStyle : undefined;
		const colour = (hex: unknown) => typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex : undefined;
		const containerFill = colour(raw.containerFill);
		const containerBorder = colour(raw.containerBorder);
		if (icon || iconSize || iconKind || override || visualParent !== undefined || containerSize || containerStyle || containerFill || containerBorder || doc) {
			out[id] = { ...(icon ? { icon } : {}), ...(iconSize ? { iconSize } : {}), ...(iconKind ? { iconKind } : {}), ...(override ? { override } : {}), ...(visualParent !== undefined ? { visualParent } : {}), ...(containerSize ? { containerSize } : {}), ...(containerStyle ? { containerStyle } : {}), ...(containerFill ? { containerFill } : {}), ...(containerBorder ? { containerBorder } : {}), ...(doc ? { doc } : {}) };
			count++;
		}
	}
	return Object.keys(out).length ? out : undefined;
}

export interface CanvasGraphViewState {
	readonly lens: string;
	readonly layout: string;
	readonly route: string;
	readonly density: string;
	readonly overlay: string;
	readonly spacing: 'auto' | number;
	readonly height: number;
	readonly showMembership: boolean;
	readonly showInputs?: boolean;
	readonly expanded: readonly string[];
	readonly collapsed?: readonly string[];
	readonly pins: Readonly<Record<string, CanvasPoint>>;
	/** Network (force) view options; presentation-only. */
	readonly network?: CanvasNetworkOptions;
}

export interface CanvasNetworkOptions {
	readonly sizeBy: number;
	readonly sizeCount: string;
	readonly spread: number;
	readonly linkLength: number;
	readonly spacing: number;
	readonly clusters: string;
	readonly labels: string;
	readonly links: string;
}

const networkEnums = { sizeCount: ['all', 'dependents', 'dependencies'], clusters: ['scope', 'layer', 'none'], labels: ['auto', 'all', 'none'], links: ['curved', 'straight'] } as const;
function sanitizeNetworkOptions(value: unknown): CanvasNetworkOptions | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const num = (raw: unknown, min: number, max: number, fallback: number) => typeof raw === 'number' && Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.round(raw))) : fallback;
	const pick = (key: keyof typeof networkEnums): string => { const raw = value[key]; const allowed: readonly string[] = networkEnums[key]; return typeof raw === 'string' && allowed.includes(raw) ? raw : allowed[0]; };
	return { sizeBy: num(value.sizeBy, 0, 300, 150), sizeCount: pick('sizeCount'), spread: num(value.spread, 50, 400, 150), linkLength: num(value.linkLength, 40, 300, 100), spacing: num(value.spacing, 40, 300, 100), clusters: pick('clusters'), labels: pick('labels'), links: pick('links') };
}

const graphEnums = {
	lens: ['all', 'dependencies', 'topology', 'runtime', 'observability', 'security'],
	layout: ['layers', 'scopes', 'tree', 'bundled', 'force'],
	route: ['curved', 'orthogonal', 'straight'],
	density: ['auto', 'detailed', 'compact'],
	overlay: ['none', 'plan', 'order', 'impact'],
} as const;

/** Keeps only known graph presentation values; unknown values fall back to the graph defaults. */
export function sanitizeGraphViewState(value: unknown): CanvasGraphViewState | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const pick = (key: keyof typeof graphEnums): string => {
		const raw = value[key]; const allowed: readonly string[] = graphEnums[key];
		return typeof raw === 'string' && allowed.includes(raw) ? raw : allowed[0];
	};
	const spacing = value.spacing === 'auto' ? 'auto' : typeof value.spacing === 'number' && Number.isFinite(value.spacing) ? Math.min(300, Math.max(100, Math.round(value.spacing))) : 'auto';
	const height = typeof value.height === 'number' && Number.isFinite(value.height) ? Math.min(300, Math.max(100, Math.round(value.height))) : 100;
	const expanded = Array.isArray(value.expanded) ? [...new Set(value.expanded.filter(isOpaqueId))].slice(0, MAX_NODE_POSITIONS) : [];
	return { lens: pick('lens'), layout: pick('layout'), route: pick('route'), density: pick('density'), overlay: pick('overlay'), spacing, height, showMembership: value.showMembership === true, ...(Array.isArray(value.collapsed) ? { collapsed: [...new Set(value.collapsed.filter(isOpaqueId))].slice(0, MAX_NODE_POSITIONS) } : {}), ...(typeof value.showInputs === 'boolean' ? { showInputs: value.showInputs } : {}), expanded, pins: sanitizeNodePositionMap(value.pins) ?? {}, ...(sanitizeNetworkOptions(value.network) ? { network: sanitizeNetworkOptions(value.network) } : {}) };
}

export type CanvasNoticeKind = 'stale' | 'unavailable' | 'info';

export interface CanvasNotice {
	readonly kind: CanvasNoticeKind;
	readonly message: string;
}

export interface CanvasRecoverySnapshot {
	readonly snapshotId: string;
	/** Unix time in milliseconds. */
	readonly createdAt: number;
	readonly fileName: string;
	readonly bytes: number;
	readonly sha256: string;
}

/** One Timeline step shown in the inspector. File names only. No file contents. */
export interface CanvasHistoryStep {
	readonly id: string;
	readonly at: number;
	readonly label: string;
	readonly detail: string;
	readonly added?: readonly string[];
	readonly changed?: readonly string[];
	/** Short tag beside the label (Snapshot, AI, Restore, Checkpoint, Import, Layout). */
	readonly tag?: string;
}

/** Which graph the inspector is showing. A file graph is one file inside one architecture. */
export interface CanvasHistoryScope {
	readonly kind: 'architecture' | 'file';
	readonly title: string;
	readonly fileName?: string;
	readonly restore: string;
	/** `revisions`: steps are Restore Center revisions; the action opens a restore plan, not a one-step undo. */
	readonly source?: 'revisions' | 'operations';
}

/** One row of the canvas session step list, mirrored to the Timeline. */
export interface CanvasSessionStep {
	readonly index: number;
	readonly label: string;
	readonly at: number;
	readonly state: 'done' | 'current' | 'undone';
}

export interface CanvasSessionPin {
	readonly id: string;
	readonly label: string;
	readonly at: number;
}

const MAX_SESSION_ROWS = 120;

function sessionText(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value.slice(0, 160) : undefined;
}

export function parseSessionSteps(value: readonly unknown[]): CanvasSessionStep[] {
	const steps: CanvasSessionStep[] = [];
	for (const item of value.slice(0, MAX_SESSION_ROWS)) {
		const row = item as Record<string, unknown> | null;
		const label = sessionText(row?.label);
		if (!row || !label || !Number.isInteger(row.index) || (row.index as number) < 0 || typeof row.at !== 'number' || !Number.isFinite(row.at)
			|| (row.state !== 'done' && row.state !== 'current' && row.state !== 'undone')) {
			continue;
		}
		steps.push({ index: row.index as number, label, at: row.at, state: row.state });
	}
	return steps;
}

export function parseSessionPins(value: readonly unknown[]): CanvasSessionPin[] {
	const pins: CanvasSessionPin[] = [];
	for (const item of value.slice(0, 20)) {
		const row = item as Record<string, unknown> | null;
		const label = sessionText(row?.label);
		if (!row || !label || typeof row.id !== 'string' || !/^pin-[0-9]+-[0-9]+$/.test(row.id) || typeof row.at !== 'number' || !Number.isFinite(row.at)) {
			continue;
		}
		pins.push({ id: row.id, label, at: row.at });
	}
	return pins;
}

export type ExtensionToWebviewMessage =
	/** What became of pasted Terraform. `addresses` are the resources that are now in the architecture. */
	| { readonly type: 'addTerraformResult'; readonly requestId: string; readonly ok: boolean; readonly message: string; readonly addresses?: readonly string[] }
	| { type: 'studioInputResult'; requestId: string; result: unknown }
	/** Unsaved canvas edits kept from an earlier session; the Studio opens them in Save All for review. */
	| { readonly type: 'recoverCanvasBackup'; readonly files: readonly SaveAllFile[]; readonly savedMs: number }
	| { readonly type: 'jumpToStep'; readonly index: number }
	| { readonly type: 'openSessionPin'; readonly id: string }
	| { readonly type: 'recoveryHistory'; readonly ok: boolean; readonly snapshots: readonly CanvasRecoverySnapshot[]; readonly steps?: readonly CanvasHistoryStep[]; readonly scope?: CanvasHistoryScope; readonly message?: string }
	| {
		readonly type: 'graph';
		readonly graph: CanvasGraphSnapshot;
		readonly viewState: CanvasViewState;
		readonly notice: CanvasNotice | null;
		/**
		 * A history restore just wrote the files. The canvas adopts this graph as the new
		 * undo baseline. An ordinary refresh leaves this unset and rebases, so canvas undo
		 * keeps unsaved edits when something else changes the files.
		 */
		readonly historyCheckpoint?: boolean;
		/** Addresses agents renamed in the files since the canvas last read them. */
		readonly renamed?: CanvasAgents['renamed'];
	}
	| {
		readonly type: 'selectNode';
		readonly nodeId: string | null;
		/** Opens the form on this field and marks it (a Problems row was clicked). */
		readonly fieldPath?: string;
	}
	| {
		readonly type: 'notice';
		readonly notice: CanvasNotice | null;
	}
	| {
		readonly type: 'empty';
		readonly message: string;
		/** What the start screen offers when no architecture is open. */
		readonly start?: CanvasStartContext;
		/** The drawing on the start canvas was saved as an architecture: start from blank again. */
		readonly clear?: boolean;
	}
	/** Recent and deleted quick sketches, sent after the start screen and after every sketch change. */
	| { readonly type: 'sketchList'; readonly sketches: readonly CanvasSketchSummary[]; readonly deleted: readonly CanvasSketchSummary[] }
	/** The project's reusable components, sent when asked for and after every change. */
	| CanvasComponentList & { readonly type: 'componentList'; readonly saved?: string; readonly message?: string }
	/** `key` names the sketch the canvas saved, so an answer for one already left is not taken for the open one. */
	| { readonly type: 'sketchSaved'; readonly sketch: CanvasSketchSummary; readonly key?: number }
	| { readonly type: 'sketchSaveFailed'; readonly message: string; readonly key?: number }
	| { readonly type: 'sketchLoaded'; readonly sketch: CanvasSketchSummary; readonly architecture: Readonly<Record<string, unknown>>; readonly message?: string }
	/** A command asked the start canvas to open the setup page, a new sketch or a listed one. */
	| { readonly type: 'startIntent'; readonly intent: CanvasStartIntent; readonly sketchId?: string }
	| { readonly type: 'projectSetupResult'; readonly ok: boolean; readonly cancelled?: boolean; readonly message?: string }
	| {
		readonly type: 'runValidation';
		readonly scope: 'architecture' | 'resource';
		readonly nodeId?: string;
		readonly localOnly?: boolean;
	}
	| {
		readonly type: 'cancelValidation';
	}
	| {
		readonly type: 'validationRunUpdate';
		readonly run: ValidationRun;
	}
	| {
		readonly type: 'draftSavePreview';
		readonly result:
		| { readonly ok: true; readonly preview: DraftSavePreviewResult }
		| { readonly ok: false; readonly error: DraftSaveError };
	}
	| {
		readonly type: 'draftSaveApplied';
		readonly result:
		| { readonly ok: true; readonly applied: DraftSaveApplyResult }
		| { readonly ok: false; readonly error: DraftSaveError };
	}
	| {
		readonly type: 'saveAllPreview';
		readonly result:
		| { readonly ok: true; readonly preview: SaveAllPreviewResult }
		| { readonly ok: false; readonly error: DraftSaveError };
	}
	| {
		readonly type: 'blockMovePreview';
		readonly result:
		| { readonly ok: true; readonly preview: SaveAllPreviewResult }
		| { readonly ok: false; readonly error: DraftSaveError };
	}
	| {
		readonly type: 'saveAllApplied';
		readonly result:
		| { readonly ok: true; readonly applied: SaveAllApplyResult }
		| { readonly ok: false; readonly error: DraftSaveError };
	}
	| { readonly type: 'directoryLookup'; readonly architectureId: string; readonly sourceRevision: string; readonly typeName: string; readonly selector: string; readonly version: string }
	| {
		readonly type: 'catalogueTypes';
		readonly types: readonly CanvasCatalogueTypes[];
	}
	| {
		/** Rust `readResourceValues` result for the current graph revision (passed through; Studio validates). */
		readonly type: 'resourceValues';
		readonly sourceRevision: string;
		readonly values: unknown;
	}
	| {
		/** Stage 14 live editor-buffer projection or fail-closed invalid diagnostic state (M3 T06-T08). */
		readonly type: 'liveProjection';
		readonly projection: CanvasLiveProjectionPayload;
	}
	| {
		/** Rust `renderResourceDraft` result for one canvas resource (null when unavailable). */
		readonly type: 'resourceDraftRendered';
		readonly resourceId: string;
		readonly preview: CanvasSchemaPreview | null;
	}
	| {
		readonly type: 'catalogueSnapshots';
		readonly snapshots: readonly CanvasCatalogueSnapshot[];
	}
	| {
		readonly type: 'liveSchema';
		readonly kind?: 'resource' | 'dataSource';
		readonly typeName: string;
		readonly schema: FormSchema | null;
	}
	| {
		readonly type: 'cloudRegions';
		readonly data: CanvasCloudRegionsPayload;
	}
	| { readonly type: 'invalidateOfferings'; readonly provider?: 'azure' | 'aws' | 'google' }
	/** FinOps list-price estimate per Terraform address for the saved files; `null` hides the badges. */
	| { readonly type: 'costBadges'; readonly data: CanvasCostBadges | null }
	/** Open AI Studio and user comments pinned to resources; `null` hides the pins. Never part of undo history. */
	| import('./studioAi.ts').StudioState
	| { readonly type: 'guidedPreview'; readonly data: GuidedPreview | null }
	| { readonly type: 'canvasComments'; readonly data: CanvasComments | null }
	| { readonly type: 'canvasAgents'; readonly marks: CanvasAgents['marks'] }
	/** An agent looks at the drawing or changes it, while the person's live switch is on. */
	| ({ readonly type: 'agentCanvas'; readonly requestId: string } & AgentCanvasCall)
	| ({ readonly type: 'canvasAnswer' } & CanvasAnswer)
	| {
		readonly type: 'azureVmSizes';
		readonly data: CanvasAzureVmSizesPayload;
	}
	| {
		readonly type: 'azureVmPrices';
		readonly data: CanvasAzureVmPricesPayload;
	}
	| {
		/** Catalogue estimate for priced resources. Empty clears the inspector amounts. */
		readonly type: 'resourceCosts';
		readonly badges: readonly { readonly address: string; readonly label: string }[];
	}
	| {
		readonly type: 'azureAksVersions';
		readonly data: CanvasAzureAksVersionsPayload;
	}
	| {
		readonly type: 'azureDiskSkus';
		readonly data: CanvasAzureDiskSkusPayload;
	}
	| {
		readonly type: 'azureVmImages';
		readonly data: CanvasAzureVmImagesPayload;
	}
	| {
		readonly type: 'awsInstanceTypes';
		readonly data: CanvasAwsInstanceTypesPayload;
	}
	| {
		readonly type: 'awsEksVersions';
		readonly data: CanvasAwsEksVersionsPayload;
	}
	| {
		readonly type: 'gcpMachineTypes';
		readonly data: CanvasGcpMachineTypesPayload;
	}
	| {
		readonly type: 'gcpGkeVersions';
		readonly data: CanvasGcpGkeVersionsPayload;
	}
	| {
		readonly type: 'azurePostgresSkus';
		readonly data: CanvasAzurePostgresSkusPayload;
	}
	| {
		readonly type: 'awsRdsOfferings';
		readonly data: CanvasAwsRdsOfferingsPayload;
	}
	| {
		readonly type: 'gcpSqlTiers';
		readonly data: CanvasGcpSqlTiersPayload;
	}
	| {
		readonly type: 'azureStorageSkus';
		readonly data: CanvasAzureStorageSkusPayload;
	}
	| {
		readonly type: 'awsAvailabilityZones';
		readonly data: CanvasAwsAvailabilityZonesPayload;
	}
	| {
		readonly type: 'gcpZones';
		readonly data: CanvasGcpZonesPayload;
	}
	| {
		readonly type: 'azureResourceGroups';
		readonly data: CanvasAzureResourceGroupsPayload;
	}
	| {
		readonly type: 'azureExistingResources';
		readonly data: AzureExistingResourcesPayload;
	}
	| {
		readonly type: 'awsVpcs';
		readonly data: CanvasAwsVpcsPayload;
	}
	| {
		readonly type: 'gcpNetworks';
		readonly data: CanvasGcpNetworksPayload;
	}
	| {
		readonly type: 'dependencyReport';
		readonly report: CanvasDependencyReport | null;
	}
	| {
		readonly type: 'moduleInspection';
		readonly modulePath: readonly string[];
		readonly inspection: CanvasModuleInspection | null;
		readonly error?: string;
	}
	| {
		readonly type: 'exportAuditReport';
		readonly report: CanvasExportAuditReport | null;
	}
	| {
		readonly type: 'schemaDiffReport';
		readonly report: CanvasSchemaDiffReport | null;
		readonly error?: string;
	}
	| {
		readonly type: 'detectedEngines';
		readonly engines: readonly CanvasDetectedEngine[];
	}
	| {
		readonly type: 'engineValidateReport';
		readonly report: CanvasEngineValidateReport | null;
		readonly error?: string;
	}
	| {
		readonly type: 'enginePlanReport';
		readonly report: CanvasEnginePlanReport | null;
		readonly error?: string;
	}
	| {
		/** The latest state of this architecture's guarded deploy, for the Deployment Centre. */
		readonly type: 'deployment';
		readonly deployment: DeploymentView;
	}
	| {
		/** What somebody changed in the cloud outside the files, from the last check the person asked for. */
		readonly type: 'cloudDrift';
		readonly drift: CloudDriftView;
	}
	| {
		readonly type: 'offlineMirrorReadiness';
		readonly report: CanvasOfflineMirrorReadiness | null;
	}
	| {
		readonly type: 'engineInitOfflineReport';
		readonly report: CanvasEngineInitOfflineReport | null;
		readonly error?: string;
	}
	| {
		readonly type: 'deployContext';
		readonly varFiles: readonly string[];
		readonly autoVarFiles?: readonly string[];
		readonly selectedVarFile?: string;
		readonly isLinkedRepository: boolean;
		readonly environment?: string;
		readonly targetSummary?: CanvasDeployTargetSummary;
		readonly stateSummary?: CanvasDeployStateSummary;
	}
	| {
		readonly type: 'openExport';
	}
	| {
		readonly type: 'openTemplates';
	}
	| { readonly type: 'organiseImportedFile'; readonly fileName: string }
	| { readonly type: 'studioRestorePlan'; readonly requestId: number; readonly result: unknown }
	| { readonly type: 'studioRestoreApplied'; readonly requestId: number; readonly ok: boolean }
	| {
		readonly type: 'exportResult';
		readonly ok: boolean;
		readonly message: string;
	}
	| {
		readonly type: 'focusModeChanged';
		readonly active: boolean;
	}
	| {
		/** Ctrl+S / Cmd+S while the Studio has focus: save the canvas changes to the Terraform files. */
		readonly type: 'requestSave';
	}
	| {
		/** Canvas model from an imported project bundle, laid over the new architecture once. */
		readonly type: 'applyBundleLayout';
		readonly architecture: unknown;
	}
	| {
		/** Asks the canvas for its layout.json, of every resource or only of these addresses. */
		readonly type: 'requestTemplateLayout';
		readonly requestId: string;
		readonly addresses?: readonly string[];
	}
	| {
		/**
		 * A template's layout.json, laid over the resources it added once they are on the canvas.
		 * `remaps` maps template addresses to the addresses adding gave them.
		 */
		readonly type: 'applyTemplateLayout';
		readonly architectureId: string;
		readonly templateName: string;
		readonly layout: unknown;
		readonly remaps: Readonly<Record<string, string>>;
		readonly placement: 'beside' | 'asIs';
	}
	| {
		/** Result of a Studio top-bar rename; on success a refreshed graph with the new name follows. */
		readonly type: 'architectureRenamed';
		readonly ok: boolean;
		readonly name: string;
		readonly message?: string;
	}
	| {
		/** A JSON document opened with `openJsonGraph` for a resource argument was saved. */
		readonly type: 'jsonDocumentSaved';
		readonly nodeId: string;
		readonly attribute: string;
		readonly content: string;
	};

export type CanvasHostAction = 'formatArchitecture' | 'exportPortableBundle' | 'upgradeProvider' | 'openProviderLibrary' | 'chooseAzureSubscription' | 'discoverIdentities' | 'browseIdentities' | 'openTemplateLibrary' | 'saveAsTemplate' | 'deployArchitecture' | 'destroyDeployment' | 'checkCloudDrift';

export type WebviewToExtensionMessage =
	/** Terraform pasted in the Studio, to join the .tf files as real resources. The host plans it and asks first. */
	| { readonly type: 'addTerraform'; readonly requestId: string; readonly sourceRevision: string; readonly text: string }
	/** Several public values for one variables file, confirmed once. */
	| { type: 'studioInput'; requestId: string; sourceRevision: string; action: 'setMany'; name: string; file: string; revision: string; values: Readonly<Record<string, unknown>>; value?: undefined }
	/** Whose resources are the ones deployed before each environment had its own state? The host asks the person. */
	| { type: 'studioInput'; requestId: string; sourceRevision: string; action: 'claimState'; name: string; file: string; revision?: undefined; value?: undefined }
	| { type: 'studioInput'; requestId: string; sourceRevision: string; action: 'read' | 'set' | 'clear' | 'store' | 'forget' | 'inventory'; name: string; file?: string; revision?: string; value?: unknown }
	| { readonly type: 'ready' }
	| { readonly type: 'requestRecoveryHistory' }
	/** Opens the Restore Center on this architecture, optionally on one revision. */
	| { readonly type: 'openRestoreCenter'; readonly revisionId?: string }
	| { readonly type: 'restoreRecoverySnapshot'; readonly snapshotId: string }
	| { readonly type: 'revertHistoryStep'; readonly stepId: string }
	| { readonly type: 'requestStudioRestore'; readonly requestId: number; readonly revisionId: string; readonly scope: 'full' | 'code' | 'canvas' | 'files'; readonly files: readonly string[] }
	| { readonly type: 'applyStudioRestore'; readonly requestId: number; readonly planToken: string }
	/** Compare one saved step's file with the file on disk. No step id opens the current file. */
	| { readonly type: 'compareHistoryFile'; readonly fileName: string; readonly stepId?: string }
	| { readonly type: 'templateLayout'; readonly requestId: string; readonly layout: Readonly<Record<string, unknown>> | null }
	| { readonly type: 'saveSelectionAsTemplate'; readonly addresses: readonly string[] }
	/** Save with no architecture open: create one from the drawn files and keep the canvas layout. */
	| { readonly type: 'saveAsNewArchitecture'; readonly files: readonly SaveAllFile[]; readonly layout: Record<string, unknown> }
	| { readonly type: 'selectNode'; readonly nodeId: string | null }
	| { readonly type: 'openSource'; readonly nodeId: string }
	| { readonly type: 'renderResourceDraft'; readonly resourceId: string; readonly draft: Readonly<Record<string, unknown>> }
	| { readonly type: 'openSourceLocation'; readonly sourceRevision: string; readonly fileName: string; readonly line?: number; readonly column?: number }
	| { readonly type: 'refresh' }
	| { readonly type: 'toggleFocusMode'; readonly active?: boolean }
	| { readonly type: 'dirtyState'; readonly dirty: boolean }
	/** A canvas save has started and has not finished. History must not write over it. */
	| { readonly type: 'saveActivity'; readonly active: boolean }
	| { readonly type: 'sessionSteps'; readonly steps: readonly CanvasSessionStep[]; readonly pins: readonly CanvasSessionPin[] }
	/** Unsaved canvas edits as Save All files (empty when the canvas is clean again). Kept as a local backup. */
	/** The canvas as it was last seen, as base64 WebP, for the project dashboard. Empty: nothing on it. */
	| { readonly type: 'canvasPicture'; readonly architectureId: string; readonly content: string }
	| { readonly type: 'canvasBackup'; readonly files: readonly SaveAllFile[]; readonly recovered?: true }
	| { readonly type: 'viewState'; readonly state: CanvasViewState }
	/** The canvas's own checks (fields, ranges, rules) so the project, side bar and Problems count what the canvas counts. */
	| { readonly type: 'canvasChecks'; readonly findings: readonly CanvasCheckFinding[] }
	| { readonly type: 'requestValidation'; readonly scope: 'architecture' | 'resource'; readonly nodeId?: string }
	| { readonly type: 'cancelValidation' }
	| { readonly type: 'requestDraftSavePreview'; readonly fileName: string; readonly contents: string; readonly removeAddresses?: readonly string[]; readonly renames?: readonly { readonly from: string; readonly to: string }[]; readonly baseContents?: string; readonly focusedOnly?: true }
	/** `auto`: written by Studio Auto mode, so history groups a typing session into one revision. */
	| { readonly type: 'applyDraftSave'; readonly fileName: string; readonly contents: string; readonly previewToken: string; readonly auto?: true }
	| { readonly type: 'requestSaveAllPreview'; readonly files: readonly SaveAllFile[] }
	| { readonly type: 'applySaveAll'; readonly previewToken: string }
	| { readonly type: 'requestBlockMovePreview'; readonly moves: readonly { readonly address: string; readonly toFile: string }[] }
	| { readonly type: 'requestSchema'; readonly kind: 'resource' | 'dataSource'; readonly typeName: string }
	| { readonly type: 'requestModule'; readonly modulePath: readonly string[] }
	| { readonly type: 'requestLiveRegions'; readonly provider: 'azure' | 'aws' | 'google' }
	| { readonly type: 'requestAzureVmSizes'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureVmPrices'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureAksVersions'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureDiskSkus'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureVmImages'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAwsInstanceTypes'; readonly region: string; readonly refresh?: boolean }
	| { readonly type: 'requestAwsEksVersions'; readonly region: string; readonly refresh?: boolean }
	| { readonly type: 'requestGcpMachineTypes'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestGcpGkeVersions'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzurePostgresSkus'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAwsRdsOfferings'; readonly region: string; readonly engine: string; readonly refresh?: boolean }
	| { readonly type: 'requestGcpSqlTiers'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureStorageSkus'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAwsAvailabilityZones'; readonly region: string; readonly refresh?: boolean }
	| { readonly type: 'requestGcpZones'; readonly location: string; readonly refresh?: boolean }
	| { readonly type: 'requestAzureResourceGroups'; readonly refresh?: boolean }
	| { readonly type: 'requestAzureExistingResources'; readonly resourceType: string; readonly refresh?: boolean }
	| { readonly type: 'requestAwsVpcs'; readonly region: string; readonly refresh?: boolean }
	| { readonly type: 'requestGcpNetworks'; readonly refresh?: boolean }
	| {
		readonly type: 'requestSchemaDiff';
		readonly fromKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string };
		readonly toKey: { readonly address: string; readonly version: string; readonly formatVersion: string; readonly sha256: string };
	}
	| { readonly type: 'requestEngineValidate'; readonly engine?: 'openTofu' | 'terraform' }
	| { readonly type: 'requestEnginePlan'; readonly engine?: 'openTofu' | 'terraform'; readonly varFile?: string }
	| { readonly type: 'requestEngineInit'; readonly engine?: 'openTofu' | 'terraform' }
	| { readonly type: 'requestEngineInitOffline'; readonly engine?: 'openTofu' | 'terraform' }
	/** A page of the canvas that becomes a Markdown file among the project documents. */
	| { readonly type: 'keepPage'; readonly page: KeptPage }
	| { readonly type: 'exportArtifact'; readonly format: ExportFormat; readonly suggestedFileName: string; readonly content: string; readonly encoding: 'utf8' | 'base64' }
	| { readonly type: 'startAction'; readonly action: CanvasStartAction; readonly architectureId?: string }
	/** Quick sketches: the webview never names a file, only a sketch id the host gave it. `file` saves to its file, or asks for one. */
	| { readonly type: 'sketchSave'; readonly sketchId?: string; readonly name?: string; readonly key?: number; readonly keep?: boolean; readonly close?: boolean; readonly file?: 'save' | 'as'; readonly architecture: Readonly<Record<string, unknown>> }
	/** Reusable components: named by the id the host gave them, as sketches are. */
	| { readonly type: 'requestComponents' }
	| { readonly type: 'componentSave'; readonly name: string; readonly architecture: Readonly<Record<string, unknown>> }
	| { readonly type: 'componentRename'; readonly componentId: string; readonly name: string }
	| { readonly type: 'componentDelete'; readonly componentId: string }
	| { readonly type: 'componentsMoveIn' }
	| { readonly type: 'sketchOpen'; readonly sketchId: string }
	| { readonly type: 'sketchRename'; readonly sketchId: string; readonly name: string }
	| { readonly type: 'sketchDelete'; readonly sketchId: string }
	| { readonly type: 'sketchRestore'; readonly sketchId: string }
	/** The sketch was put away: back to the start screen, or another one was started. */
	| { readonly type: 'sketchClose' }
	| { readonly type: 'createProjectFromSetup'; readonly setup: CanvasProjectSetup }
	| { readonly type: 'runHostAction'; readonly action: CanvasHostAction; readonly varFile?: string }
	| { readonly type: 'selectVarFile'; readonly varFile?: string }
	/** Which downloaded schema version the palette lists for a provider; null is the newest, 'bundled' the bundled catalogue. */
	| { readonly type: 'selectPaletteVersion'; readonly provider: 'azure' | 'aws' | 'gcp'; readonly version: string | null }
	| { readonly type: 'setEngineChoice'; readonly choice: 'auto' | 'openTofu' | 'terraform' }
	| { readonly type: 'openCloudAccounts'; readonly provider?: 'azure' | 'aws' | 'google' }
	/** A comment pin was used: show it in AI Studio, resolve it, or ask the agent about it. */
	| import('./studioAi.ts').StudioRequest
	| { readonly type: 'canvasComment'; readonly action: CanvasCommentAction; readonly id: string }
	| ({ readonly type: 'canvasAsk' } & CanvasAsk)
	| { readonly type: 'agentCanvasAnswer'; readonly requestId: string; readonly answer: Readonly<Record<string, unknown>> }
	| { readonly type: 'canvasModel' }
	/** Renames the open architecture in the project (Rust `renameArchitecture`). */
	| { readonly type: 'renameArchitecture'; readonly name: string }
	/** Opens JSON (a policy document) in an editor beside the canvas with the JSON Crack graph. */
	| { readonly type: 'openJsonGraph'; readonly title: string; readonly content: string; readonly nodeId?: string; readonly attribute?: string };

/** Start-screen buttons; each maps to one fixed CloudForge or workbench command in the host. */
export type CanvasStartAction = 'createProject' | 'openProject' | 'createArchitecture' | 'switchArchitecture' | 'openArchitecture' | 'openSketch';
const START_ACTIONS: ReadonlySet<string> = new Set<CanvasStartAction>(['createProject', 'openProject', 'createArchitecture', 'switchArchitecture', 'openArchitecture', 'openSketch']);

export interface CanvasDeployTargetBlocker {
	readonly code: string;
	readonly message: string;
	readonly sourceFile?: string;
	readonly sourceLine?: number;
	readonly provider?: string;
	readonly alias?: string;
}

export interface CanvasDeployTargetDestination {
	readonly provider: string;
	readonly providerType?: string;
	readonly alias?: string;
	readonly targetName?: string;
	readonly directoryOrRole?: string;
	readonly locations: readonly string[];
	readonly operationCount?: number;
	readonly sourceFile?: string;
	readonly sourceLine?: number;
	readonly status: 'verified' | 'localOnly' | 'unresolved';
	readonly blockers: readonly CanvasDeployTargetBlocker[];
}

export interface CanvasDeployTargetSummary {
	readonly status: 'verified' | 'localOnly' | 'unresolved';
	readonly destinations: readonly CanvasDeployTargetDestination[];
	readonly blockers: readonly CanvasDeployTargetBlocker[];
}

export interface CanvasDeployStateBlocker {
	readonly code: string;
	readonly message: string;
}

export interface CanvasDeployStateSummary {
	readonly stateLabel: string;
	readonly workspace: string;
	readonly ownershipStatus: 'new' | 'owned' | 'unattributed' | 'conflict' | 'reconciliationRequired' | 'blocked';
	readonly stateRevision: string;
	readonly blockers: readonly CanvasDeployStateBlocker[];
}

export interface CanvasDeployContext {
	readonly varFiles: readonly string[];
	readonly autoVarFiles?: readonly string[];
	readonly selectedVarFile?: string;
	readonly isLinkedRepository: boolean;
	readonly environment?: string;
	readonly targetSummary?: CanvasDeployTargetSummary;
	readonly stateSummary?: CanvasDeployStateSummary;
	/** Engine picked for this architecture; `auto` lets the service choose from the lock file. */
	readonly engineChoice?: 'auto' | 'openTofu' | 'terraform';
}

/** The canvas start screen: whether a project is open and which architectures it can open. */
export interface CanvasStartContext {
	readonly projectOpen: boolean;
	readonly projectName?: string;
	readonly architectures: readonly { readonly architectureId: string; readonly name: string }[];
	readonly moreArchitectures: number;
}

export type CanvasStartIntent = 'newProject' | 'newSketch' | 'openSketch';

export interface CanvasSketchSummary {
	readonly id: string;
	readonly name: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly resources: number;
	readonly drawings: number;
	readonly movedTo?: string;
	readonly deletedAt?: number;
	/** Not saved by the person: removed when it is closed. */
	readonly draft?: true;
	/** Where its `.cfsketch` file is. */
	readonly file?: string;
}

/** The New project setup page. Files are what the canvas generated (a sketch, or cloud starter files). */
export interface CanvasProjectSetup {
	readonly name: string;
	readonly location: 'documents' | 'choose';
	readonly startFrom: 'blank' | 'template' | 'sketch' | 'existing';
	readonly sketchId?: string;
	readonly files?: readonly { readonly fileName: string; readonly contents: string }[];
	readonly layout?: Readonly<Record<string, unknown>>;
}

const MAX_SKETCH_MESSAGE_CHARS = 8 * 1024 * 1024;
const SKETCH_ID = /^[a-f0-9]{16}$/;
const PROJECT_SETUP_STARTS: ReadonlySet<string> = new Set(['blank', 'template', 'sketch', 'existing']);

function parseSketchCanvas(value: unknown): Readonly<Record<string, unknown>> | undefined {
	if (!isRecord(value) || typeof value.name !== 'string' || !Array.isArray(value.resources) || !Array.isArray(value.items) || !Array.isArray(value.connections)) {
		return undefined;
	}
	return JSON.stringify(value).length <= MAX_SKETCH_MESSAGE_CHARS ? value : undefined;
}

function parseProjectSetup(value: unknown): CanvasProjectSetup | undefined {
	if (!isRecord(value) || typeof value.name !== 'string' || !isWindowsFolderName(value.name.trim())) {
		return undefined;
	}
	if ((value.location !== 'documents' && value.location !== 'choose') || typeof value.startFrom !== 'string' || !PROJECT_SETUP_STARTS.has(value.startFrom)) {
		return undefined;
	}
	if (value.sketchId !== undefined && (typeof value.sketchId !== 'string' || !SKETCH_ID.test(value.sketchId))) {
		return undefined;
	}
	let files: CanvasProjectSetup['files'];
	if (value.files !== undefined) {
		const parsed = parseWebviewMessage({ type: 'requestSaveAllPreview', files: value.files });
		if (parsed?.type !== 'requestSaveAllPreview') {
			return undefined;
		}
		files = parsed.files.map(file => ({ fileName: file.fileName, contents: file.contents }));
	}
	let layout: CanvasProjectSetup['layout'];
	if (value.layout !== undefined) {
		if (!isRecord(value.layout) || JSON.stringify(value.layout).length > MAX_TEMPLATE_LAYOUT_BYTES) {
			return undefined;
		}
		layout = value.layout;
	}
	return {
		name: value.name.trim(),
		location: value.location,
		startFrom: value.startFrom as CanvasProjectSetup['startFrom'],
		...(value.sketchId ? { sketchId: value.sketchId as string } : {}),
		...(files ? { files } : {}),
		...(layout ? { layout } : {}),
	};
}

/** One Windows folder name: what the service accepts for a project. */
function isWindowsFolderName(value: string): boolean {
	return value.length > 0
		&& value.length <= 200
		&& !/[\u0000-\u001f<>:"/\\|?*]/.test(value)
		&& !/[. ]$/.test(value)
		&& !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(value);
}

const MAX_COLLAPSED_GROUPS = 256;
const MAX_DRAFT_SAVE_CHARS = 512 * 1024;
/** Mirrors the broker: 16 files, and the whole batch must fit one 2 MiB service request. */
const MAX_SAVE_ALL_FILES = 16;
/** Organise files: `resource`, `data` and `module` addresses moved to another top-level `.tf` file. */
const MAX_BLOCK_MOVES = 256;
const BLOCK_ADDRESS = /^(?:data\.|module\.)?[A-Za-z_][A-Za-z0-9_-]{0,127}(?:\.[A-Za-z_][A-Za-z0-9_-]{0,127})?$/;
const TF_MOVE_TARGET = /^(?!\.)[A-Za-z0-9._-]{1,120}\.tf$/i;
const MAX_SAVE_ALL_CHARS = 1_800_000;
const MAX_PICTURE_CHARS = 4 * 1024 * 1024;
const MAX_EXPORT_CHARS = 8 * 1024 * 1024;
const MAX_FRAMES = 48;
const MAX_ANNOTATIONS = 64;
/** Covers the 2,000-resource graph limit: with 512, positions past the 512th node were dropped on save. */
const MAX_NODE_POSITIONS = 2048;
const MAX_CHECKPOINTS = 12;
const MAX_CHECKPOINT_NODES = 256;
const MAX_CHECKPOINT_EDGES = 512;

export function isValidTfFileName(value: unknown): value is string {
	return typeof value === 'string'
		&& value.length > 3
		&& value.length <= 255
		&& !value.startsWith('.')
		&& !/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value)
		&& value.toLowerCase().endsWith('.tf');
}

export function isValidExportFileName(value: unknown, format: ExportFormat): value is string {
	if (typeof value !== 'string' || value.length < 4 || value.length > 255 || value.startsWith('.')) {
		return false;
	}
	if (/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value)) {
		return false;
	}
	const lower = value.toLowerCase();
	switch (format) {
		case 'svg': return lower.endsWith('.svg');
		case 'png': return lower.endsWith('.png');
		case 'pptx': return lower.endsWith('.pptx');
		case 'markdown': return lower.endsWith('.md');
		case 'html': return lower.endsWith('.html');
		case 'bundle': return lower.endsWith('.zip');
		case 'bicep': return lower.endsWith('.bicep');
		case 'arm': return lower.endsWith('.json');
		case 'cloudformation':
		case 'k8s':
			return lower.endsWith('.yaml') || lower.endsWith('.yml');
	}
}

function isTypeName(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function defaultCanvasViewState(): CanvasViewState {
	return {
		mode: 'visual',
		theme: 'workbench',
		grid: 'lines',
		selectedId: null,
		focusedWorkspaceOpen: false,
		inspectorOpen: false,
		listOpen: false,
		collapsedGroups: [],
		viewports: {},
		hiddenLayers: [],
		snapToGrid: true,
		frames: [],
		annotations: [],
		nodePositions: {},
		checkpoints: [],
		sampleContext: null,
	};
}

/** One canvas-only check result; the resource id is the graph node id when the resource came from Terraform. */
export interface CanvasCheckFinding {
	readonly resourceId: string;
	readonly severity: 'error' | 'warning';
	readonly message: string;
	/** The form field the check is about (`address_prefixes`, `security_rule.priority`), when it names one. */
	readonly path?: string;
	/** The resource is only on the canvas so far: its Terraform type and name, and the file it will be saved to. */
	readonly draft?: { readonly type: string; readonly name: string; readonly file?: string };
}

function parseCanvasChecks(value: unknown): readonly CanvasCheckFinding[] | undefined {
	if (!Array.isArray(value) || value.length > 5000) {
		return undefined;
	}
	const findings: CanvasCheckFinding[] = [];
	for (const item of value) {
		if (!isRecord(item) || typeof item.resourceId !== 'string' || item.resourceId.length > 512 || (item.severity !== 'error' && item.severity !== 'warning')
			|| typeof item.message !== 'string' || !item.message || item.message.length > 2000) {
			return undefined;
		}
		if (item.path !== undefined && (typeof item.path !== 'string' || !item.path || item.path.length > 256)) {
			return undefined;
		}
		const draft = item.draft;
		if (draft !== undefined && (!isRecord(draft) || typeof draft.type !== 'string' || !/^[a-z][a-z0-9_]{1,127}$/.test(draft.type) || typeof draft.name !== 'string' || !draft.name || draft.name.length > 256
			|| (draft.file !== undefined && !isValidTfFileName(draft.file)))) {
			return undefined;
		}
		findings.push({
			resourceId: item.resourceId, severity: item.severity, message: item.message,
			...(typeof item.path === 'string' ? { path: item.path } : {}),
			...(isRecord(draft) ? { draft: { type: draft.type as string, name: draft.name as string, ...(draft.file !== undefined ? { file: draft.file as string } : {}) } } : {}),
		});
	}
	return findings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A policy document is a few kilobytes; AWS caps managed policies at 6,144 characters. */
const MAX_JSON_GRAPH_BYTES = 1024 * 1024;

function isOpaqueId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
}

function isSafeViewport(value: unknown): value is CanvasViewport {
	if (!isRecord(value)) {
		return false;
	}
	return typeof value.x === 'number' && Number.isFinite(value.x) && Math.abs(value.x) <= 1_000_000
		&& typeof value.y === 'number' && Number.isFinite(value.y) && Math.abs(value.y) <= 1_000_000
		&& typeof value.zoom === 'number' && Number.isFinite(value.zoom) && value.zoom >= 0.05 && value.zoom <= 8;
}

function isSafePoint(value: unknown): value is CanvasPoint {
	if (!isRecord(value)) {
		return false;
	}
	return typeof value.x === 'number' && Number.isFinite(value.x) && Math.abs(value.x) <= 1_000_000
		&& typeof value.y === 'number' && Number.isFinite(value.y) && Math.abs(value.y) <= 1_000_000;
}

function isArchitectureLayer(value: unknown): value is ArchitectureLayer {
	return value === 'infrastructure' || value === 'platforms' || value === 'applications' || value === 'security' || value === 'operations';
}

function isFrameColor(value: unknown): value is CanvasFrameColor {
	return value === 'blue' || value === 'emerald' || value === 'amber' || value === 'violet' || value === 'slate';
}

function isAnnotationColor(value: unknown): value is CanvasAnnotationColor {
	return value === 'amber' || value === 'blue' || value === 'emerald' || value === 'rose';
}

function sanitizeShortText(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, maxLen);
	return cleaned;
}

function sanitizeNodePositionMap(value: unknown): Readonly<Record<string, CanvasPoint>> | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const out: Record<string, CanvasPoint> = {};
	let count = 0;
	for (const [key, pt] of Object.entries(value)) {
		if (count >= MAX_NODE_POSITIONS) {
			break;
		}
		if (isOpaqueId(key) && isSafePoint(pt)) {
			out[key] = { x: pt.x, y: pt.y };
			count++;
		}
	}
	return count > 0 ? out : undefined;
}

/** The layout parts a Restore Center canvas restore owns (the same keys `canvasHistoryDocument` keeps). */
const RESTORABLE_LAYOUT_KEYS = ['nodePositions', 'frames', 'annotations', 'appearance', 'addresses', 'collapsedGroups', 'hiddenLayers', 'board', 'graph', 'layoutOrigin'] as const;

/**
 * The view state after a Restore Center canvas restore. The revision's layout replaces the current one
 * outright: a layout key the revision did not store (no positions or drawings yet) is cleared, so moves
 * made after that revision do not survive the restore. Presentation (theme, zoom, panels) is kept.
 */
export function restoredViewState(previous: Record<string, unknown>, layout: Record<string, unknown>): CanvasViewState {
	const base: Record<string, unknown> = { ...previous };
	for (const key of RESTORABLE_LAYOUT_KEYS) {
		delete base[key];
	}
	return sanitizeViewState({ ...base, ...layout });
}

export function sanitizeViewState(value: unknown): CanvasViewState {
	const fallback = defaultCanvasViewState();
	if (!isRecord(value)) {
		return fallback;
	}
	const mode: CanvasViewMode = value.mode === 'technical' ? 'technical' : 'visual';
	const theme: CanvasTheme = value.theme === 'light' || value.theme === 'dark' ? value.theme : 'workbench';
	const grid: CanvasGridMode = value.grid === 'dots' || value.grid === 'none' ? value.grid : 'lines';
	const selectedId = value.selectedId === null ? null : isOpaqueId(value.selectedId) ? value.selectedId : null;
	const focusedWorkspaceOpen = typeof value.focusedWorkspaceOpen === 'boolean' && selectedId !== null ? value.focusedWorkspaceOpen : false;
	const inspectorOpen = typeof value.inspectorOpen === 'boolean' ? value.inspectorOpen : fallback.inspectorOpen;
	const listOpen = typeof value.listOpen === 'boolean' ? value.listOpen : fallback.listOpen;
	const defaultRegions: NonNullable<CanvasViewState['defaultRegions']> = {};
	if (isRecord(value.defaultRegions)) {
		for (const provider of ['azure', 'aws', 'gcp'] as const) {
			const region = value.defaultRegions[provider];
			if (typeof region === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 ()_.-]{0,127}$/.test(region)) {
				defaultRegions[provider] = region;
			}
		}
	}
	const snapToGrid = typeof value.snapToGrid === 'boolean' ? value.snapToGrid : fallback.snapToGrid;

	const collapsedGroups: string[] = [];
	if (Array.isArray(value.collapsedGroups)) {
		const seen = new Set<string>();
		for (const item of value.collapsedGroups) {
			if (collapsedGroups.length >= MAX_COLLAPSED_GROUPS) {
				break;
			}
			if (isOpaqueId(item) && !seen.has(item)) {
				seen.add(item);
				collapsedGroups.push(item);
			}
		}
	}

	const hiddenLayers: ArchitectureLayer[] = [];
	if (Array.isArray(value.hiddenLayers)) {
		const seen = new Set<ArchitectureLayer>();
		for (const item of value.hiddenLayers) {
			if (isArchitectureLayer(item) && !seen.has(item)) {
				seen.add(item);
				hiddenLayers.push(item);
			}
		}
	}

	const viewports: Partial<Record<CanvasViewMode, CanvasViewport>> = {};
	if (isRecord(value.viewports)) {
		if (isSafeViewport(value.viewports.visual)) {
			viewports.visual = { x: value.viewports.visual.x, y: value.viewports.visual.y, zoom: value.viewports.visual.zoom };
		}
		if (isSafeViewport(value.viewports.technical)) {
			viewports.technical = { x: value.viewports.technical.x, y: value.viewports.technical.y, zoom: value.viewports.technical.zoom };
		}
	}

	const frames: CanvasFrame[] = [];
	if (Array.isArray(value.frames)) {
		const seen = new Set<string>();
		for (const raw of value.frames) {
			if (frames.length >= MAX_FRAMES) {
				break;
			}
			if (
				isRecord(raw)
				&& isOpaqueId(raw.id)
				&& !seen.has(raw.id)
				&& typeof raw.x === 'number' && Number.isFinite(raw.x) && Math.abs(raw.x) <= 1_000_000
				&& typeof raw.y === 'number' && Number.isFinite(raw.y) && Math.abs(raw.y) <= 1_000_000
				&& typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width >= 160 && raw.width <= 12_000
				&& typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height >= 100 && raw.height <= 12_000
			) {
				const title = sanitizeShortText(raw.title, 120) ?? 'Section';
				seen.add(raw.id);
				frames.push({
					id: raw.id,
					title: title || 'Section',
					color: isFrameColor(raw.color) ? raw.color : 'blue',
					x: raw.x,
					y: raw.y,
					width: raw.width,
					height: raw.height,
				});
			}
		}
	}

	const annotations: CanvasAnnotation[] = [];
	if (Array.isArray(value.annotations)) {
		const seen = new Set<string>();
		for (const raw of value.annotations) {
			if (annotations.length >= MAX_ANNOTATIONS) {
				break;
			}
			if (
				isRecord(raw)
				&& isOpaqueId(raw.id)
				&& !seen.has(raw.id)
				&& typeof raw.x === 'number' && Number.isFinite(raw.x) && Math.abs(raw.x) <= 1_000_000
				&& typeof raw.y === 'number' && Number.isFinite(raw.y) && Math.abs(raw.y) <= 1_000_000
			) {
				const text = sanitizeShortText(raw.text, 600) ?? '';
				const width = typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width >= 140 && raw.width <= 480 ? raw.width : 200;
				seen.add(raw.id);
				annotations.push({
					id: raw.id,
					text,
					color: isAnnotationColor(raw.color) ? raw.color : 'amber',
					x: raw.x,
					y: raw.y,
					width,
				});
			}
		}
	}

	const graph = sanitizeGraphViewState(value.graph);
	const appearance = sanitizeResourceAppearance(value.appearance);
	const addresses = sanitizeResourceAddresses(value.addresses);
	const nodePositions: Partial<Record<CanvasViewMode, Readonly<Record<string, CanvasPoint>>>> = {};
	if (isRecord(value.nodePositions)) {
		const visualPos = sanitizeNodePositionMap(value.nodePositions.visual);
		if (visualPos) {
			nodePositions.visual = visualPos;
		}
		const techPos = sanitizeNodePositionMap(value.nodePositions.technical);
		if (techPos) {
			nodePositions.technical = techPos;
		}
	}

	const checkpoints: ArchitectureCheckpoint[] = [];
	if (Array.isArray(value.checkpoints)) {
		const seen = new Set<string>();
		for (const raw of value.checkpoints) {
			if (checkpoints.length >= MAX_CHECKPOINTS) {
				break;
			}
			if (
				!isRecord(raw)
				|| !isOpaqueId(raw.id)
				|| seen.has(raw.id)
				|| typeof raw.baseSourceRevision !== 'string'
				|| !/^[0-9a-f]{64}$/.test(raw.baseSourceRevision)
				|| !Array.isArray(raw.nodes)
				|| raw.nodes.length > MAX_CHECKPOINT_NODES
				|| !Array.isArray(raw.edges)
				|| raw.edges.length > MAX_CHECKPOINT_EDGES
			) {
				continue;
			}
			const nodes: CanvasNodeSummary[] = [];
			const nodeIdSet = new Set<string>();
			for (const n of raw.nodes) {
				if (
					isRecord(n)
					&& isOpaqueId(n.id)
					&& !nodeIdSet.has(n.id)
					&& typeof n.kind === 'string' && n.kind.length <= 64
					&& (n.resourceType === null || (typeof n.resourceType === 'string' && n.resourceType.length <= 128))
					&& typeof n.name === 'string' && n.name.length <= 128
					&& typeof n.label === 'string' && n.label.length <= 256
					&& typeof n.hasSource === 'boolean'
				) {
					nodeIdSet.add(n.id);
					nodes.push({
						id: n.id,
						kind: n.kind,
						resourceType: n.resourceType,
						name: n.name,
						label: n.label,
						hasSource: n.hasSource,
					});
				}
			}
			const edges: CanvasEdgeSummary[] = [];
			for (const e of raw.edges) {
				if (
					isRecord(e)
					&& isOpaqueId(e.fromId) && nodeIdSet.has(e.fromId)
					&& isOpaqueId(e.toId) && nodeIdSet.has(e.toId)
					&& typeof e.kind === 'string' && e.kind.length <= 64
				) {
					edges.push({ fromId: e.fromId, toId: e.toId, kind: e.kind });
				}
			}
			const sanitizeIdList = (arr: unknown): string[] => {
				if (!Array.isArray(arr)) {
					return [];
				}
				return arr.filter(isOpaqueId).slice(0, MAX_CHECKPOINT_NODES);
			};
			const cpName = sanitizeShortText(raw.name, 80) || 'Checkpoint';
			const createdAtIso = sanitizeShortText(raw.createdAtIso, 40) || new Date(0).toISOString();
			const note = sanitizeShortText(raw.note, 240);
			seen.add(raw.id);
			checkpoints.push({
				id: raw.id,
				name: cpName,
				createdAtIso,
				baseSourceRevision: raw.baseSourceRevision,
				nodes,
				edges,
				addedIds: sanitizeIdList(raw.addedIds),
				deletedIds: sanitizeIdList(raw.deletedIds),
				modifiedDraftIds: sanitizeIdList(raw.modifiedDraftIds),
				...(note ? { note } : {}),
			});
		}
	}

	let sampleContext: SampleValidationContext | null = null;
	if (isRecord(value.sampleContext)) {
		const sc = value.sampleContext;
		const env = sc.environment === 'dev' || sc.environment === 'staging' || sc.environment === 'prod' ? sc.environment : undefined;
		if (
			env
			&& typeof sc.sourceRevision === 'string' && /^[0-9a-f]{64}$/.test(sc.sourceRevision)
		) {
			const label = sanitizeShortText(sc.label, 80) || 'Sample Context';
			const region = sanitizeShortText(sc.region, 64) || 'uksouth';
			const capturedAtIso = sanitizeShortText(sc.capturedAtIso, 40) || new Date(0).toISOString();
			const schemaVersion = sanitizeShortText(sc.schemaVersion, 64) || 'azurerm 5.14.0';
			sampleContext = { label, environment: env, region, capturedAtIso, sourceRevision: sc.sourceRevision, schemaVersion };
		}
	}

	const board = sanitizeBoard(value.board);
	return {
		mode,
		theme,
		grid,
		selectedId,
		focusedWorkspaceOpen,
		inspectorOpen,
		listOpen,
		collapsedGroups,
		viewports,
		hiddenLayers,
		snapToGrid,
		frames,
		annotations,
		nodePositions,
		checkpoints,
		sampleContext,
		...(value.libraryProvider === 'azure' || value.libraryProvider === 'aws' || value.libraryProvider === 'gcp' ? { libraryProvider: value.libraryProvider } : {}),
		...(Object.keys(defaultRegions).length ? { defaultRegions } : {}),
		...(graph ? { graph } : {}),
		...(board ? { board } : {}),
		...(appearance ? { appearance } : {}),
		...(addresses ? { addresses } : {}),
		...(value.layoutOrigin === 'template' || value.layoutOrigin === 'user' ? { layoutOrigin: value.layoutOrigin } : {}),
	};
}

/** Validates messages coming from the untrusted Webview before acting on them in the extension host. */
/** A template's layout.json may hold up to 2,000 resources; this bounds what the canvas can send. */
const MAX_TEMPLATE_LAYOUT_BYTES = 4 * 1024 * 1024;
const MAX_TEMPLATE_SELECTION = 2000;

/** `type.name` or `module.name`, as Terraform addresses resources in a root module. */
export function isTerraformAddressText(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 300 && /^(data\.)?(module\.)?[A-Za-z_][A-Za-z0-9_-]*\.[A-Za-z_][A-Za-z0-9_-]*$/.test(value);
}

/** Recovery snapshot IDs are 32 lowercase hex characters from the service. */
export function isOpaqueRecoveryId(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

/** A Timeline step id: a snapshot id, or an operation id such as `op-` or `trash-`. */
export function isHistoryStepId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 80 && /^[A-Za-z0-9_-]+$/.test(value);
}

function isHistoryCompareFile(value: unknown): value is string {
	return typeof value === 'string'
		&& /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(value)
		&& !value.includes('..')
		&& !value.toLowerCase().includes('.tfstate')
		&& !value.toLowerCase().endsWith('.lock.hcl')
		&& /\.(tf\.json|tf|tofu|tfvars)$/i.test(value);
}

/**
 * A VM size list belongs to the open architecture, not to one file revision.
 * Removing a NIC changes the source revision and must not throw the list away.
 * Clearing the offering cache bumps `generation`, and that result is dropped.
 */
export function vmSizeListStillCurrent(
	requested: { readonly workspaceId: string; readonly architectureId: string; readonly generation: number },
	current: { readonly workspaceId?: string; readonly architectureId?: string; readonly generation: number },
): boolean {
	return current.generation === requested.generation
		&& current.workspaceId === requested.workspaceId
		&& current.architectureId === requested.architectureId;
}

export function parseWebviewMessage(value: unknown): WebviewToExtensionMessage | undefined {
	if (!isRecord(value) || typeof value.type !== 'string') {
		return undefined;
	}
	switch (value.type) {
		case 'ready':
			return { type: 'ready' };
		case 'requestRecoveryHistory':
			return { type: 'requestRecoveryHistory' };
		case 'openRestoreCenter':
			if (value.revisionId !== undefined && (typeof value.revisionId !== 'string' || !/^[0-9a-f]{32}$/.test(value.revisionId))) {
				return undefined;
			}
			return { type: 'openRestoreCenter', ...(typeof value.revisionId === 'string' ? { revisionId: value.revisionId } : {}) };
		case 'restoreRecoverySnapshot':
			return isOpaqueRecoveryId(value.snapshotId) ? { type: 'restoreRecoverySnapshot', snapshotId: value.snapshotId } : undefined;
		case 'revertHistoryStep':
			return isHistoryStepId(value.stepId) ? { type: 'revertHistoryStep', stepId: value.stepId } : undefined;
		case 'requestStudioRestore': {
			const { requestId, revisionId, scope, files } = value;
			return typeof requestId === 'number' && Number.isSafeInteger(requestId) && typeof revisionId === 'string' && /^[0-9a-f]{32}$/.test(revisionId)
				&& (scope === 'full' || scope === 'code' || scope === 'canvas' || scope === 'files')
				&& Array.isArray(files) && files.length <= 256 && files.every(file => typeof file === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,200}\.tf(\.json)?$/i.test(file) && !file.includes('..'))
				? { type: 'requestStudioRestore', requestId, revisionId, scope, files } : undefined;
		}
		case 'applyStudioRestore':
			return typeof value.requestId === 'number' && Number.isSafeInteger(value.requestId) && typeof value.planToken === 'string' && /^hist-[0-9a-f]{32}$/.test(value.planToken)
				? { type: 'applyStudioRestore', requestId: value.requestId, planToken: value.planToken } : undefined;
		case 'compareHistoryFile': {
			if (!isHistoryCompareFile(value.fileName)) {
				return undefined;
			}
			if (value.stepId !== undefined && !isHistoryStepId(value.stepId)) {
				return undefined;
			}
			return {
				type: 'compareHistoryFile',
				fileName: value.fileName,
				...(value.stepId === undefined ? {} : { stepId: value.stepId }),
			};
		}
		case 'refresh':
			return { type: 'refresh' };
		case 'toggleFocusMode':
			if (value.active !== undefined && typeof value.active !== 'boolean') {
				return undefined;
			}
			return value.active === undefined ? { type: 'toggleFocusMode' } : { type: 'toggleFocusMode', active: value.active };
		case 'selectNode':
			if (value.nodeId === null) {
				return { type: 'selectNode', nodeId: null };
			}
			return isOpaqueId(value.nodeId) ? { type: 'selectNode', nodeId: value.nodeId } : undefined;
		case 'openSource':
			return isOpaqueId(value.nodeId) ? { type: 'openSource', nodeId: value.nodeId } : undefined;
		case 'renderResourceDraft': {
			// Shape only; the Electron-main broker validates the draft body field by field.
			const draft = value.draft;
			if (
				typeof value.resourceId !== 'string' || value.resourceId.length === 0 || value.resourceId.length > 256
				|| typeof draft !== 'object' || draft === null || Array.isArray(draft)
				|| (draft as { kind?: unknown }).kind !== 'resource'
				|| typeof (draft as { typeName?: unknown }).typeName !== 'string' || !/^[a-z][a-z0-9_]{0,127}$/.test((draft as { typeName: string }).typeName)
				|| JSON.stringify(draft).length > 48 * 1024
			) {
				return undefined;
			}
			return { type: 'renderResourceDraft', resourceId: value.resourceId, draft: draft as Record<string, unknown> };
		}
		case 'addTerraform':
			return typeof value.requestId === 'string' && /^[\w-]{1,64}$/.test(value.requestId) && typeof value.sourceRevision === 'string' && /^[a-f0-9]{64}$/.test(value.sourceRevision)
				&& typeof value.text === 'string' && value.text.trim().length > 0 && value.text.length <= MAX_PASTED_TERRAFORM
				? { type: 'addTerraform', requestId: value.requestId, sourceRevision: value.sourceRevision, text: value.text }
				: undefined;
		case 'studioInput': {
			const { requestId, sourceRevision, name, file, action, revision } = value;
			if (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId) ||
				typeof sourceRevision !== 'string' || !/^[a-f0-9]{64}$/.test(sourceRevision) ||
				typeof name !== 'string' || !/^[a-zA-Z_][\w-]{0,127}$/.test(name)) { return undefined; }
			const base = { type: 'studioInput' as const, requestId, sourceRevision, name };
			if (action === 'store' || action === 'forget' || action === 'inventory') {
				if (value.value !== undefined || file !== undefined && (typeof file !== 'string' || !/^[\w-][\w.-]{0,230}\.tfvars(\.json)?$/.test(file))) { return undefined; }
				return { ...base, action, ...(file ? { file } : {}) };
			}
			if (action === 'claimState') { return typeof file === 'string' && /^[\w-][\w.-]{0,230}\.tfvars(\.json)?$/.test(file) && value.value === undefined ? { ...base, action, file } : undefined; }
			if (typeof file !== 'string' || !/^[\w-][\w.-]{0,230}\.tfvars$/.test(file)) { return undefined; }
			if (action === 'read') { return { ...base, action, file }; }
			if (typeof revision !== 'string' || !/^(missing|[a-f0-9]{64})$/.test(revision)) { return undefined; }
			if (action === 'clear') { return { ...base, action, file, revision }; }
			if (action === 'setMany') {
				const { values } = value; if (!isRecord(values)) { return undefined; }
				const entries = Object.entries(values);
				if (!entries.length || entries.length > 200 || entries.some(([key, item]) => !/^[a-zA-Z_][\w-]{0,127}$/.test(key) || item === undefined || item === null) || JSON.stringify(values).length > 65536) { return undefined; }
				return { ...base, action, file, revision, values };
			}
			if (action !== 'set' || value.value == null || JSON.stringify(value.value).length > 65536) { return undefined; }
			return { ...base, action, file, revision, value: value.value };
		}
		case 'openSourceLocation': {
			const position = (raw: unknown) => raw === undefined || (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1);
			if (
				typeof value.sourceRevision !== 'string' || !/^[0-9a-f]{64}$/.test(value.sourceRevision)
				|| typeof value.fileName !== 'string' || value.fileName.length > 255 || !/^[^<>:"/\\|?*\u0000-\u001f]+\.tf(\.json)?$/i.test(value.fileName) || value.fileName.startsWith('.')
				|| !position(value.line) || !position(value.column)
			) {
				return undefined;
			}
			return {
				type: 'openSourceLocation',
				sourceRevision: value.sourceRevision,
				fileName: value.fileName,
				...(value.line === undefined ? {} : { line: value.line as number }),
				...(value.column === undefined ? {} : { column: value.column as number }),
			};
		}
		case 'viewState':
			return isRecord(value.state) ? { type: 'viewState', state: sanitizeViewState(value.state) } : undefined;
		case 'dirtyState':
			return typeof value.dirty === 'boolean' ? { type: 'dirtyState', dirty: value.dirty } : undefined;
		case 'saveActivity':
			return typeof value.active === 'boolean' ? { type: 'saveActivity', active: value.active } : undefined;
		case 'sessionSteps':
			return Array.isArray(value.steps) && Array.isArray(value.pins)
				? { type: 'sessionSteps', steps: parseSessionSteps(value.steps), pins: parseSessionPins(value.pins) }
				: undefined;
		case 'canvasPicture':
			// "UklGR" is how a WebP file starts in base64.
			return isOpaqueId(value.architectureId) && typeof value.content === 'string' && value.content.length <= MAX_PICTURE_CHARS && /^(?:UklGR[A-Za-z0-9+/]+={0,2})?$/.test(value.content)
				? { type: 'canvasPicture', architectureId: value.architectureId, content: value.content } : undefined;
		case 'canvasBackup': {
			if (Array.isArray(value.files) && value.files.length === 0) {
				return value.recovered === true ? { type: 'canvasBackup', files: [], recovered: true } : { type: 'canvasBackup', files: [] };
			}
			const parsed = parseWebviewMessage({ type: 'requestSaveAllPreview', files: value.files });
			return parsed?.type === 'requestSaveAllPreview' ? { type: 'canvasBackup', files: parsed.files } : undefined;
		}
		case 'canvasChecks': {
			const findings = parseCanvasChecks(value.findings);
			return findings ? { type: 'canvasChecks', findings } : undefined;
		}
		case 'requestValidation': {
			if (value.scope !== 'architecture' && value.scope !== 'resource') {
				return undefined;
			}
			if (value.nodeId !== undefined && !isOpaqueId(value.nodeId)) {
				return undefined;
			}
			return {
				type: 'requestValidation',
				scope: value.scope,
				...(value.nodeId ? { nodeId: value.nodeId } : {}),
			};
		}
		case 'cancelValidation':
			return { type: 'cancelValidation' };
		case 'requestDraftSavePreview':
			if (!isValidTfFileName(value.fileName) || typeof value.contents !== 'string' || value.contents.length > MAX_DRAFT_SAVE_CHARS) {
				return undefined;
			}
			{
				const remove = value.removeAddresses;
				const renames = value.renames;
				const isAddress = (item: unknown) => typeof item === 'string' && item.length > 0 && item.length <= 512;
				if (remove !== undefined && (!Array.isArray(remove) || remove.length > 256 || !remove.every(isAddress))) {
					return undefined;
				}
				if (renames !== undefined && (!Array.isArray(renames) || renames.length > 256 || !renames.every(item =>
					typeof item === 'object' && item !== null && Object.keys(item).length === 2 && isAddress((item as { from?: unknown }).from) && isAddress((item as { to?: unknown }).to)))) {
					return undefined;
				}
				const base = value.baseContents;
				if (base !== undefined && (typeof base !== 'string' || base.length > MAX_DRAFT_SAVE_CHARS)) {
					return undefined;
				}
				return {
					type: 'requestDraftSavePreview', fileName: value.fileName, contents: value.contents,
					...(value.focusedOnly === true ? { focusedOnly: true } : {}),
					...(typeof base === 'string' ? { baseContents: base } : {}),
					...(Array.isArray(remove) && remove.length ? { removeAddresses: [...remove as string[]] } : {}),
					...(Array.isArray(renames) && renames.length ? { renames: (renames as { from: string; to: string }[]).map(({ from, to }) => ({ from, to })) } : {}),
				};
			}
		case 'applyDraftSave':
			if (
				!isValidTfFileName(value.fileName)
				|| typeof value.contents !== 'string'
				|| value.contents.length > MAX_DRAFT_SAVE_CHARS
				|| !isOpaqueId(value.previewToken)
			) {
				return undefined;
			}
			return {
				type: 'applyDraftSave',
				fileName: value.fileName,
				contents: value.contents,
				previewToken: value.previewToken,
				...(value.auto === true ? { auto: true as const } : {}),
			};
		case 'requestSaveAllPreview': {
			if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > MAX_SAVE_ALL_FILES) {
				return undefined;
			}
			const files: SaveAllFile[] = [];
			const names = new Set<string>();
			let total = 0;
			for (const file of value.files) {
				if (typeof file !== 'object' || file === null || Array.isArray(file) || Object.hasOwn(file, 'type')) {
					return undefined;
				}
				const parsed = parseWebviewMessage({ ...file, type: 'requestDraftSavePreview' });
				if (!parsed || parsed.type !== 'requestDraftSavePreview' || names.has(parsed.fileName.toLowerCase())) {
					return undefined;
				}
				names.add(parsed.fileName.toLowerCase());
				total += parsed.contents.length + (parsed.baseContents?.length ?? 0);
				files.push({
					fileName: parsed.fileName,
					contents: parsed.contents,
					...(parsed.baseContents !== undefined ? { baseContents: parsed.baseContents } : {}),
					...(parsed.removeAddresses ? { removeAddresses: parsed.removeAddresses } : {}),
					...(parsed.renames ? { renames: parsed.renames } : {}),
				});
			}
			if (total > MAX_SAVE_ALL_CHARS) {
				return undefined;
			}
			return { type: 'requestSaveAllPreview', files };
		}
		case 'saveAsNewArchitecture': {
			const parsed = parseWebviewMessage({ type: 'requestSaveAllPreview', files: value.files });
			return parsed?.type === 'requestSaveAllPreview' && isRecord(value.layout) && JSON.stringify(value.layout).length <= MAX_TEMPLATE_LAYOUT_BYTES
				? { type: 'saveAsNewArchitecture', files: parsed.files, layout: value.layout }
				: undefined;
		}
		case 'applySaveAll':
			return isOpaqueId(value.previewToken) ? { type: 'applySaveAll', previewToken: value.previewToken } : undefined;
		case 'requestBlockMovePreview': {
			if (!Array.isArray(value.moves) || value.moves.length === 0 || value.moves.length > MAX_BLOCK_MOVES) {
				return undefined;
			}
			const moves: { address: string; toFile: string }[] = [];
			for (const move of value.moves) {
				if (
					typeof move !== 'object' || move === null || Array.isArray(move) || Object.keys(move).some(key => key !== 'address' && key !== 'toFile') ||
					typeof move.address !== 'string' || !BLOCK_ADDRESS.test(move.address) ||
					typeof move.toFile !== 'string' || !TF_MOVE_TARGET.test(move.toFile)
				) {
					return undefined;
				}
				moves.push({ address: move.address, toFile: move.toFile });
			}
			return { type: 'requestBlockMovePreview', moves };
		}
		case 'requestSchema':
			if ((value.kind !== 'resource' && value.kind !== 'dataSource') || !isTypeName(value.typeName)) {
				return undefined;
			}
			return { type: 'requestSchema', kind: value.kind, typeName: value.typeName };
		case 'requestModule': {
			if (!Array.isArray(value.modulePath) || value.modulePath.length === 0 || value.modulePath.length > 8) {
				return undefined;
			}
			const modulePath: string[] = [];
			for (const segment of value.modulePath) {
				if (typeof segment !== 'string' || segment.length === 0 || segment.length > 128 || !/^[A-Za-z0-9_-]+$/.test(segment)) {
					return undefined;
				}
				modulePath.push(segment);
			}
			return { type: 'requestModule', modulePath };
		}
		case 'requestLiveRegions':
			return (value.provider === 'azure' || value.provider === 'aws' || value.provider === 'google') && Object.keys(value).length === 2
				? { type: 'requestLiveRegions', provider: value.provider } : undefined;
		case 'requestAzureVmSizes':
		case 'requestAzureVmPrices':
		case 'requestAzureAksVersions':
		case 'requestAzureDiskSkus':
		case 'requestAzureVmImages':
		case 'requestAzurePostgresSkus':
		case 'requestAzureStorageSkus': {
			const location = typeof value.location === 'string' ? value.location.trim().toLowerCase() : '';
			if (!/^[a-z0-9]{2,40}$/.test(location)) {
				return undefined;
			}
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: value.type, location, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestAwsInstanceTypes':
		case 'requestAwsEksVersions':
		case 'requestAwsAvailabilityZones':
		case 'requestAwsVpcs': {
			const region = typeof value.region === 'string' ? value.region.trim().toLowerCase() : '';
			if (region.length < 4 || region.length > 32 || !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(region) || !region.includes('-') || region.includes('--')) {
				return undefined;
			}
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: value.type, region, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestAwsRdsOfferings': {
			const region = typeof value.region === 'string' ? value.region.trim().toLowerCase() : '';
			if (region.length < 4 || region.length > 32 || !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(region) || !region.includes('-') || region.includes('--')) {
				return undefined;
			}
			const engine = typeof value.engine === 'string' ? value.engine.trim().toLowerCase() : '';
			const allowedEngines = ['postgres', 'mysql', 'mariadb', 'aurora-postgresql', 'aurora-mysql', 'sqlserver-ee', 'sqlserver-se', 'sqlserver-ex', 'sqlserver-web', 'oracle-ee'];
			if (!allowedEngines.includes(engine)) {
				return undefined;
			}
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: 'requestAwsRdsOfferings', region, engine, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestGcpMachineTypes':
		case 'requestGcpGkeVersions':
		case 'requestGcpSqlTiers':
		case 'requestGcpZones': {
			const location = typeof value.location === 'string' ? value.location.trim().toLowerCase() : '';
			if (location.length < 4 || location.length > 40 || !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(location) || !location.includes('-') || location.includes('--')) {
				return undefined;
			}
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: value.type, location, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestAzureExistingResources': {
			const resourceType = knownArmType(value.resourceType);
			if (!resourceType) { return undefined; }
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: value.type, resourceType, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestAzureResourceGroups':
		case 'requestGcpNetworks': {
			const refresh = typeof value.refresh === 'boolean' ? value.refresh : undefined;
			return { type: value.type, ...(refresh !== undefined ? { refresh } : {}) };
		}
		case 'requestSchemaDiff': {
			const parseKey = (raw: unknown) => {
				if (!isRecord(raw) || typeof raw.address !== 'string' || typeof raw.version !== 'string' || typeof raw.formatVersion !== 'string' || typeof raw.sha256 !== 'string') {
					return undefined;
				}
				const segOk = (s: string) => s.length > 0 && s.length <= 256 && s !== '.' && s !== '..' && /^[A-Za-z0-9._+-]+$/.test(s);
				const parts = raw.address.split('/');
				if (parts.length !== 3 || !parts.every(segOk) || !segOk(raw.version) || !segOk(raw.formatVersion) || !/^[0-9a-f]{64}$/.test(raw.sha256)) {
					return undefined;
				}
				return { address: raw.address, version: raw.version, formatVersion: raw.formatVersion, sha256: raw.sha256 };
			};
			const fromKey = parseKey(value.fromKey);
			const toKey = parseKey(value.toKey);
			return fromKey && toKey ? { type: 'requestSchemaDiff', fromKey, toKey } : undefined;
		}
		case 'requestEngineValidate': {
			if (value.engine !== undefined && value.engine !== 'openTofu' && value.engine !== 'terraform') {
				return undefined;
			}
			return value.engine ? { type: 'requestEngineValidate', engine: value.engine } : { type: 'requestEngineValidate' };
		}
		case 'requestEnginePlan': {
			if (value.engine !== undefined && value.engine !== 'openTofu' && value.engine !== 'terraform') {
				return undefined;
			}
			if (value.varFile !== undefined && !isValidVarFileName(value.varFile)) {
				return undefined;
			}
			return {
				type: 'requestEnginePlan',
				...(value.engine ? { engine: value.engine } : {}),
				...(typeof value.varFile === 'string' ? { varFile: value.varFile } : {}),
			};
		}
		case 'requestEngineInit': {
			if (value.engine !== undefined && value.engine !== 'openTofu' && value.engine !== 'terraform') {
				return undefined;
			}
			return value.engine ? { type: 'requestEngineInit', engine: value.engine } : { type: 'requestEngineInit' };
		}
		case 'requestEngineInitOffline': {
			if (value.engine !== undefined && value.engine !== 'openTofu' && value.engine !== 'terraform') {
				return undefined;
			}
			return value.engine ? { type: 'requestEngineInitOffline', engine: value.engine } : { type: 'requestEngineInitOffline' };
		}
		case 'keepPage': {
			const page = keptPage(value.page);
			return page && { type: 'keepPage', page };
		}
		case 'exportArtifact': {
			if (
				value.format !== 'svg'
				&& value.format !== 'png'
				&& value.format !== 'pptx'
				&& value.format !== 'markdown'
				&& value.format !== 'html'
				&& value.format !== 'bicep'
				&& value.format !== 'arm'
				&& value.format !== 'cloudformation'
				&& value.format !== 'k8s'
				&& value.format !== 'bundle'
			) {
				return undefined;
			}
			if (!isValidExportFileName(value.suggestedFileName, value.format)) {
				return undefined;
			}
			if (value.encoding !== 'utf8' && value.encoding !== 'base64') {
				return undefined;
			}
			if ((value.format === 'png' || value.format === 'pptx' || value.format === 'bundle') && value.encoding !== 'base64') {
				return undefined;
			}
			if (typeof value.content !== 'string' || value.content.length === 0 || value.content.length > MAX_EXPORT_CHARS) {
				return undefined;
			}
			return {
				type: 'exportArtifact',
				format: value.format,
				suggestedFileName: value.suggestedFileName,
				content: value.content,
				encoding: value.encoding,
			};
		}
		case 'startAction': {
			if (typeof value.action !== 'string' || !START_ACTIONS.has(value.action)) {
				return undefined;
			}
			if (value.action === 'openArchitecture') {
				return isOpaqueId(value.architectureId) ? { type: 'startAction', action: 'openArchitecture', architectureId: value.architectureId } : undefined;
			}
			return value.architectureId === undefined ? { type: 'startAction', action: value.action as CanvasStartAction } : undefined;
		}
		case 'templateLayout':
			if (typeof value.requestId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value.requestId)) {
				return undefined;
			}
			if (value.layout === null) {
				return { type: 'templateLayout', requestId: value.requestId, layout: null };
			}
			return isRecord(value.layout) && JSON.stringify(value.layout).length <= MAX_TEMPLATE_LAYOUT_BYTES
				? { type: 'templateLayout', requestId: value.requestId, layout: value.layout }
				: undefined;
		case 'saveSelectionAsTemplate': {
			const addresses = Array.isArray(value.addresses) ? value.addresses : [];
			return addresses.length > 0 && addresses.length <= MAX_TEMPLATE_SELECTION && addresses.every(isTerraformAddressText)
				? { type: 'saveSelectionAsTemplate', addresses: [...new Set(addresses as string[])] }
				: undefined;
		}
		case 'runHostAction':
			if (value.action === 'browseIdentities') {
				return Object.keys(value).length === 2 ? { type: 'runHostAction', action: 'browseIdentities' } : undefined;
			}
			if (value.action === 'discoverIdentities') {
				return Object.keys(value).length === 2 ? { type: 'runHostAction', action: 'discoverIdentities' } : undefined;
			}
			if (value.action === 'chooseAzureSubscription') {
				return Object.keys(value).length === 2 ? { type: 'runHostAction', action: 'chooseAzureSubscription' } : undefined;
			}
			if (
				value.action !== 'formatArchitecture'
				&& value.action !== 'exportPortableBundle'
				&& value.action !== 'upgradeProvider'
				&& value.action !== 'openProviderLibrary'
				&& value.action !== 'openTemplateLibrary'
				&& value.action !== 'saveAsTemplate'
				&& value.action !== 'deployArchitecture'
				&& value.action !== 'destroyDeployment'
				&& value.action !== 'checkCloudDrift'
			) {
				return undefined;
			}
			if (value.varFile !== undefined && !isValidVarFileName(value.varFile)) {
				return undefined;
			}
			return {
				type: 'runHostAction',
				action: value.action,
				...(typeof value.varFile === 'string' ? { varFile: value.varFile } : {}),
			};
		case 'sketchSave': {
			const architecture = parseSketchCanvas(value.architecture);
			if (!architecture || (value.sketchId !== undefined && (typeof value.sketchId !== 'string' || !SKETCH_ID.test(value.sketchId)))) {
				return undefined;
			}
			if ((value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 200)) || (value.close !== undefined && value.close !== true)) {
				return undefined;
			}
			if ((value.keep !== undefined && value.keep !== true) || (value.file !== undefined && value.file !== 'save' && value.file !== 'as') || (value.key !== undefined && !(Number.isSafeInteger(value.key) && Number(value.key) > 0))) {
				return undefined;
			}
			return {
				type: 'sketchSave',
				architecture,
				...(typeof value.sketchId === 'string' ? { sketchId: value.sketchId } : {}),
				...(typeof value.name === 'string' && value.name.trim() ? { name: value.name } : {}),
				...(typeof value.key === 'number' ? { key: value.key } : {}),
				...(value.keep === true ? { keep: true } : {}),
				...(value.file === 'save' || value.file === 'as' ? { file: value.file } : {}),
				...(value.close === true ? { close: true } : {}),
			};
		}
		case 'requestComponents':
			return { type: 'requestComponents' };
		case 'componentsMoveIn':
			return { type: 'componentsMoveIn' };
		case 'componentSave': {
			const architecture = parseSketchCanvas(value.architecture);
			return architecture && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 200
				? { type: 'componentSave', name: value.name, architecture }
				: undefined;
		}
		case 'componentDelete':
			return typeof value.componentId === 'string' && SKETCH_ID.test(value.componentId) ? { type: 'componentDelete', componentId: value.componentId } : undefined;
		case 'componentRename':
			return typeof value.componentId === 'string' && SKETCH_ID.test(value.componentId) && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 200
				? { type: 'componentRename', componentId: value.componentId, name: value.name }
				: undefined;
		case 'sketchOpen':
		case 'sketchDelete':
		case 'sketchRestore':
			return typeof value.sketchId === 'string' && SKETCH_ID.test(value.sketchId) ? { type: value.type, sketchId: value.sketchId } : undefined;
		case 'sketchRename':
			return typeof value.sketchId === 'string' && SKETCH_ID.test(value.sketchId) && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 200
				? { type: 'sketchRename', sketchId: value.sketchId, name: value.name }
				: undefined;
		case 'sketchClose':
			return { type: 'sketchClose' };
		case 'createProjectFromSetup': {
			const setup = parseProjectSetup(value.setup);
			return setup ? { type: 'createProjectFromSetup', setup } : undefined;
		}
		case 'selectPaletteVersion':
			return (value.provider === 'azure' || value.provider === 'aws' || value.provider === 'gcp')
				&& (value.version === null || value.version === 'bundled' || (typeof value.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/.test(value.version)))
				&& Object.keys(value).length === 3
				? { type: 'selectPaletteVersion', provider: value.provider, version: value.version as string | null }
				: undefined;
		case 'setEngineChoice':
			return value.choice === 'auto' || value.choice === 'openTofu' || value.choice === 'terraform' ? { type: 'setEngineChoice', choice: value.choice } : undefined;
		case 'selectVarFile':
			if (value.varFile === undefined || value.varFile === null || value.varFile === '') {
				return { type: 'selectVarFile' };
			}
			return isValidVarFileName(value.varFile) ? { type: 'selectVarFile', varFile: value.varFile } : undefined;
		case 'openCloudAccounts': {
			const provider = value.provider === 'azure' || value.provider === 'aws' || value.provider === 'google' ? value.provider : undefined;
			if (value.provider !== undefined && value.provider !== '' && !provider) {
				return undefined;
			}
			return { type: 'openCloudAccounts', ...(provider ? { provider } : {}) };
		}
		case 'studioRequest': {
			const { scope, action, value: payload, version } = value;
			if (typeof scope !== 'string' || scope.length > 2048 || typeof action !== 'string' || !/^(open|close|selection|model|send|stop|guide-[a-z]+|configureModels)$/.test(action)
				|| typeof payload !== 'string' || payload.length > 8000 || typeof version !== 'number' || !Number.isSafeInteger(version)) { return undefined; }
			return { type: 'studioRequest', scope, action, value: payload, version };
		}
		case 'canvasComment':
			return canvasCommentActions.includes(value.action as CanvasCommentAction) && typeof value.id === 'string' && /^c[a-z0-9]{1,40}$/.test(value.id)
				? { type: 'canvasComment', action: value.action as CanvasCommentAction, id: value.id }
				: undefined;
		case 'canvasModel':
			return { type: 'canvasModel' };
		case 'agentCanvasAnswer':
			return typeof value.requestId === 'string' && /^[0-9a-f]{24}$/.test(value.requestId) && isRecord(value.answer) && JSON.stringify(value.answer).length <= MAX_AGENT_CANVAS_ANSWER
				? { type: 'agentCanvasAnswer', requestId: value.requestId, answer: value.answer } : undefined;
		case 'canvasAsk': {
			const { requestId, target, text, prompt, id } = value;
			if (typeof requestId !== 'number' || !Number.isSafeInteger(requestId) || typeof target !== 'string' || !/^[\w.:"\[\]/-]{1,300}$/.test(target) || typeof text !== 'string' || text.length > 2000
				|| (prompt !== undefined && (typeof prompt !== 'string' || !prompt || prompt.length > MAX_CANVAS_ASK)) || (id !== undefined && (typeof id !== 'string' || !/^c[a-z0-9]{1,40}$/.test(id))) || (!text.trim() && !(id && prompt))) {
				return undefined;
			}
			return { type: 'canvasAsk', requestId, target, text: text.trim(), ...(prompt ? { prompt } : {}), ...(id ? { id } : {}) };
		}
		case 'renameArchitecture':
			return typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 255 && !/[\u0000-\u001f<>:"/\\|?*]/.test(value.name)
				? { type: 'renameArchitecture', name: value.name.trim() }
				: undefined;
		case 'openJsonGraph': {
			if (typeof value.title !== 'string' || value.title.length > 200 || typeof value.content !== 'string' || value.content.length > MAX_JSON_GRAPH_BYTES) {
				return undefined;
			}
			try { JSON.parse(value.content); } catch { return undefined; }
			const linked = value.nodeId !== undefined || value.attribute !== undefined;
			if (linked && !(isOpaqueId(value.nodeId) && typeof value.attribute === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value.attribute))) {
				return undefined;
			}
			return linked
				? { type: 'openJsonGraph', title: value.title, content: value.content, nodeId: value.nodeId as string, attribute: value.attribute as string }
				: { type: 'openJsonGraph', title: value.title, content: value.content };
		}
		default:
			return undefined;
	}
}

function isValidVarFileName(value: unknown): value is string {
	return typeof value === 'string'
		&& value.length > 0
		&& value.length <= 255
		&& !value.startsWith('.')
		&& !value.includes('..')
		&& !/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value)
		&& /\.tfvars(\.json)?$/i.test(value);
}

export interface GuidedPreview {
	workspaceId: string; architectureId: string; sourceRevision: string;
	title: string;
	nodes: {address: string; change: string; why: string; tradeoff: string; dependsOn: string[]}[];
}
