/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/**
 * Pure helpers for CF-SDK-001 V1 Azure Live VM Offerings (filtering, formatting, zone availability,
 * and non-blocking restriction notices). Never blocks manual entry or offline authoring.
 */
import type { ResourceBlock } from './model.ts';
import type { HostAzureAksVersionsPayload, HostAzureDiskSkusPayload, HostAzureVmImageInfo, HostAzureVmImagesPayload, HostAzureVmSizesPayload, HostAzureVmSkuInfo } from './webviewBridge.ts';

export const AZURE_VM_RESOURCE_TYPES = new Set([
	'azurerm_linux_virtual_machine',
	'azurerm_windows_virtual_machine',
	'azurerm_linux_virtual_machine_scale_set',
	'azurerm_windows_virtual_machine_scale_set',
]);

export function isAzureVmType(typeName: string): boolean {
	return AZURE_VM_RESOURCE_TYPES.has(typeName);
}

/** Attribute name holding the VM SKU for an Azure VM (`size`) or VMSS (`sku`) resource. */
export function azureVmSkuFieldName(typeName: string): 'size' | 'sku' | undefined {
	if (typeName === 'azurerm_linux_virtual_machine' || typeName === 'azurerm_windows_virtual_machine') {
		return 'size';
	}
	if (typeName === 'azurerm_linux_virtual_machine_scale_set' || typeName === 'azurerm_windows_virtual_machine_scale_set') {
		return 'sku';
	}
	return undefined;
}

/** Normalizes an Azure region string into the compact CLI location form (`UK South` -> `uksouth`). */
export function normalizeAzureLocation(region: string | undefined): string {
	return (region ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The size list loads by itself once per location. A cleared cache must not fetch again; the refresh button does that. */
export function shouldAutoLoadVmSizes(location: string, requested: ReadonlySet<string>, hasEntry: boolean): boolean {
	return location.length > 0 && !hasEntry && !requested.has(location);
}

/** Formats concise hardware specs for a VM SKU (`2 vCPU · 8 GB · Zones 1,2,3`). */
export function formatSkuSpecs(sku: HostAzureVmSkuInfo): string {
	const parts: string[] = [];
	if (typeof sku.vCpus === 'number' && sku.vCpus > 0) {
		parts.push(sku.vCpus + ' vCPU');
	}
	if (typeof sku.memoryGb === 'number' && sku.memoryGb > 0) {
		parts.push((Number.isInteger(sku.memoryGb) ? sku.memoryGb : sku.memoryGb.toFixed(1)) + ' GB');
	}
	const available = availableZonesForSku(sku);
	if (available.length > 0) {
		parts.push('Zones ' + available.join(','));
	}
	return parts.join(' · ');
}

/** Zones reported by Azure for `sku` minus any zones flagged as restricted for this subscription. */
export function availableZonesForSku(sku: HostAzureVmSkuInfo | undefined): string[] {
	if (!sku) { return []; }
	const blocked = new Set(sku.restrictedZones ?? []);
	return sku.zones.filter(zone => !blocked.has(zone));
}

/** Filters live SKUs by free-text query (matching name or family), optionally hiding location-restricted SKUs. */
export function filterAzureVmSkus(
	skus: readonly HostAzureVmSkuInfo[],
	query: string,
	includeRestricted = true,
	limit = 60,
): HostAzureVmSkuInfo[] {
	const needle = query.trim().toLowerCase();
	const out: HostAzureVmSkuInfo[] = [];
	for (const sku of skus) {
		if (!includeRestricted && sku.restricted) { continue; }
		if (needle && !sku.name.toLowerCase().includes(needle) && !(sku.family ?? '').toLowerCase().includes(needle)) { continue; }
		out.push(sku);
		if (out.length >= limit) { break; }
	}
	return out;
}

/**
 * Returns a non-blocking warning message when `selectedSize` is confirmed restricted in the live
 * payload (either region-wide or in `selectedZone`). Per CF-SDK-001, restrictions warn without blocking.
 */
export function vmSkuRestrictionWarning(
	payload: HostAzureVmSizesPayload | undefined,
	selectedSize: string | undefined,
	selectedZone?: string,
): string | undefined {
	if (!payload || payload.status !== 'ok' || !selectedSize?.trim()) { return undefined; }
	const needle = selectedSize.trim().toLowerCase();
	const match = payload.skus.find(sku => sku.name.toLowerCase() === needle);
	if (!match) {
		if (!/^standard_[a-z0-9_-]+$/i.test(needle)) { return undefined; }
		return selectedSize.trim() + ' was not listed for ' + payload.location + (payload.truncated ? ' in this partial result' : '') + '. Refresh or verify availability before deploying.';
	}
	const reason = match.restrictionReason ? ' (' + match.restrictionReason + ')' : '';
	if (match.restricted) {
		return match.name + ' is reported restricted in ' + payload.location + reason + '. Choose another size or verify subscription quota before deploying.';
	}
	const zone = selectedZone?.trim();
	if (zone && /^\d+$/.test(zone) && (match.restrictedZones?.includes(zone) || (match.zones.length > 0 && !match.zones.includes(zone)))) {
		const avail = availableZonesForSku(match);
		return match.name + (match.restrictedZones?.includes(zone) ? ' is reported restricted in zone ' : ' is not listed in zone ') + zone + ' of ' + payload.location + reason + (avail.length ? '. Available zones: ' + avail.join(', ') + '.' : '.');
	}
	return undefined;
}

/** Human-readable status summary when live SKU discovery did not return `ok`. */
export function vmSizesStatusNotice(payload: HostAzureVmSizesPayload): string {
	switch (payload.status) {
		case 'cliMissing':
			return 'Azure CLI (az) was not found on this machine. Enter a VM size manually or install Azure CLI.';
		case 'notSignedIn':
			return 'Not signed in to Azure CLI. Sign in via CloudForge Cloud Accounts or run `az login`, then refresh.';
		case 'noAccess':
			return 'Your signed-in Azure account could not list VM SKUs for ' + payload.location + '. Check subscription access.';
		case 'timedOut':
			return 'Timed out while querying Azure VM SKUs for ' + payload.location + '. Try refreshing again.';
		case 'failed':
			return payload.detail || ('Unable to load Azure VM SKUs for ' + payload.location + '. Manual entry remains available.');
		default:
			return 'Live offerings for ' + payload.location + ' (' + payload.skus.length + (payload.truncated ? '+' : '') + ' SKUs) · session-only · does not guarantee deployment capacity.';
	}
}

/** Human-readable status summary for live Azure AKS version discovery. */
export function aksVersionsStatusNotice(payload: HostAzureAksVersionsPayload): string {
	switch (payload.status) {
		case 'cliMissing':
			return 'Azure CLI (az) was not found on this machine. Enter a Kubernetes version manually or install Azure CLI.';
		case 'notSignedIn':
			return 'Not signed in to Azure CLI. Sign in via CloudForge Cloud Accounts or run `az login`, then refresh.';
		case 'noAccess':
			return 'Your signed-in Azure account could not list AKS versions for ' + payload.location + '. Check subscription access.';
		case 'timedOut':
			return 'Timed out while querying Azure AKS versions for ' + payload.location + '. Try refreshing again.';
		case 'failed':
			return payload.detail || ('Unable to load Azure AKS versions for ' + payload.location + '. Manual entry remains available.');
		default:
			return 'Live AKS versions for ' + payload.location + ' (' + payload.versions.length + (payload.truncated ? '+' : '') + ' versions) · session-only · regional availability may change.';
	}
}

/** Non-blocking warning when the selected AKS version is marked preview in live regional offerings. */
export function aksVersionPreviewWarning(payload: HostAzureAksVersionsPayload | undefined, selectedVersion: string | undefined): string | undefined {
	if (!payload || payload.status !== 'ok' || !selectedVersion?.trim()) { return undefined; }
	const match = payload.versions.find(v => v.version === selectedVersion.trim());
	if (match?.isPreview) {
		return 'Kubernetes ' + match.version + ' is a preview release in ' + payload.location + ' and is not recommended for production clusters.';
	}
	return undefined;
}

/** Human-readable status summary for live Azure Managed Disk SKU discovery. */
export function diskSkusStatusNotice(payload: HostAzureDiskSkusPayload): string {
	switch (payload.status) {
		case 'cliMissing':
			return 'Azure CLI (az) was not found on this machine. Enter storage_account_type manually or install Azure CLI.';
		case 'notSignedIn':
			return 'Not signed in to Azure CLI. Sign in via CloudForge Cloud Accounts or run `az login`, then refresh.';
		case 'noAccess':
			return 'Your signed-in Azure account could not list disk SKUs for ' + payload.location + '. Check subscription access.';
		case 'timedOut':
			return 'Timed out while querying Azure disk SKUs for ' + payload.location + '. Try refreshing again.';
		case 'failed':
			return payload.detail || ('Unable to load Azure disk SKUs for ' + payload.location + '. Manual entry remains available.');
		default:
			return 'Live disk SKUs for ' + payload.location + ' (' + payload.skus.length + (payload.truncated ? '+' : '') + ' SKUs) · session-only · does not guarantee deployment capacity.';
	}
}

/** Non-blocking warning when the selected managed disk SKU is reported restricted in live offerings. */
export function diskSkuRestrictionWarning(payload: HostAzureDiskSkusPayload | undefined, selectedSku: string | undefined): string | undefined {
	if (!payload || payload.status !== 'ok' || !selectedSku?.trim()) { return undefined; }
	const match = payload.skus.find(sku => sku.name.toLowerCase() === selectedSku.trim().toLowerCase());
	if (!match?.restricted) { return undefined; }
	const reason = match.restrictionReason ? ' (' + match.restrictionReason + ')' : '';
	return match.name + ' is reported restricted in ' + payload.location + reason + '. Choose another disk SKU or check subscription availability.';
}

/** Human-readable status summary for live Azure popular VM image discovery. */
export function vmImagesStatusNotice(payload: HostAzureVmImagesPayload): string {
	switch (payload.status) {
		case 'cliMissing':
			return 'Azure CLI (az) was not found on this machine. Configure source_image_reference manually or install Azure CLI.';
		case 'notSignedIn':
			return 'Not signed in to Azure CLI. Sign in via CloudForge Cloud Accounts or run `az login`, then refresh.';
		case 'noAccess':
			return 'Your signed-in Azure account could not list VM images for ' + payload.location + '.';
		case 'timedOut':
			return 'Timed out while querying Azure VM images for ' + payload.location + '.';
		case 'failed':
			return payload.detail || ('Unable to load Azure VM images for ' + payload.location + '.');
		default:
			return 'Live VM images for ' + payload.location + ' (' + payload.images.length + (payload.truncated ? '+' : '') + ' images) · session-only · clicking an image updates source_image_reference.';
	}
}

/** Updates an existing `source_image_reference` block or appends one populated from `image`. */
export function applyVmImageToBlocks(blocks: readonly ResourceBlock[], image: HostAzureVmImageInfo, newBlockId: string): ResourceBlock[] {
	const nextValues = {
		publisher: image.publisher,
		offer: image.offer,
		sku: image.sku,
		version: image.version || 'latest',
	};
	const existingIndex = blocks.findIndex(block => block.type === 'source_image_reference');
	if (existingIndex >= 0) {
		return blocks.map((block, index) => index === existingIndex ? { ...block, values: { ...block.values, ...nextValues } } : block);
	}
	return [...blocks, { id: newBlockId, type: 'source_image_reference', values: nextValues, blocks: [] }];
}
