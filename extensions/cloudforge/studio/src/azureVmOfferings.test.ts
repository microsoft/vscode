/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HostAzureVmSizesPayload, HostAzureVmSkuInfo } from './webviewBridge.ts';
import {
	aksVersionPreviewWarning,
	aksVersionsStatusNotice,
	applyVmImageToBlocks,
	availableZonesForSku,
	azureVmSkuFieldName,
	diskSkuRestrictionWarning,
	diskSkusStatusNotice,
	filterAzureVmSkus,
	formatSkuSpecs,
	isAzureVmType,
	normalizeAzureLocation,
	vmImagesStatusNotice,
	vmSizesStatusNotice,
	vmSkuRestrictionWarning,
	shouldAutoLoadVmSizes,
} from './azureVmOfferings.ts';

const sampleSkus: HostAzureVmSkuInfo[] = [
	{ name: 'Standard_B2s', family: 'standardBSFamily', tier: 'Standard', vCpus: 2, memoryGb: 4, zones: ['1', '2', '3'], restricted: false },
	{ name: 'Standard_D2s_v5', family: 'standardDSv5Family', tier: 'Standard', vCpus: 2, memoryGb: 8, zones: ['1', '2', '3'], restricted: false, restrictedZones: ['3'], restrictionReason: 'NotAvailableForSubscription' },
	{ name: 'Standard_NC6s_v3', family: 'standardNCSv3Family', tier: 'Standard', vCpus: 6, memoryGb: 112, zones: ['1'], restricted: true, restrictionReason: 'NotAvailableForSubscription' },
];

const okPayload: HostAzureVmSizesPayload = {
	status: 'ok',
	location: 'uksouth',
	refreshedAt: '2026-12-06T23:10:00Z',
	skus: sampleSkus,
	truncated: false,
};

test('VM sizes load once per location unless the refresh button asks again', () => {
	const requested = new Set<string>();
	assert.equal(shouldAutoLoadVmSizes('australiaeast', requested, false), true);
	requested.add('australiaeast');
	assert.equal(shouldAutoLoadVmSizes('australiaeast', requested, false), false, 'a cleared cache must not fetch again');
	assert.equal(shouldAutoLoadVmSizes('australiaeast', requested, true), false);
	assert.equal(shouldAutoLoadVmSizes('', requested, false), false);
	assert.equal(shouldAutoLoadVmSizes('uksouth', requested, false), true);
});

test('normalizeAzureLocation, isAzureVmType, and formatSkuSpecs work cleanly', () => {
	assert.equal(normalizeAzureLocation('UK South'), 'uksouth');
	assert.equal(normalizeAzureLocation('eastus2'), 'eastus2');
	assert.equal(isAzureVmType('azurerm_linux_virtual_machine'), true);
	assert.equal(isAzureVmType('azurerm_windows_virtual_machine'), true);
	assert.equal(isAzureVmType('azurerm_linux_virtual_machine_scale_set'), true);
	assert.equal(isAzureVmType('azurerm_windows_virtual_machine_scale_set'), true);
	assert.equal(isAzureVmType('aws_instance'), false);
	assert.equal(azureVmSkuFieldName('azurerm_linux_virtual_machine'), 'size');
	assert.equal(azureVmSkuFieldName('azurerm_windows_virtual_machine'), 'size');
	assert.equal(azureVmSkuFieldName('azurerm_linux_virtual_machine_scale_set'), 'sku');
	assert.equal(azureVmSkuFieldName('azurerm_windows_virtual_machine_scale_set'), 'sku');
	assert.equal(azureVmSkuFieldName('aws_instance'), undefined);
	assert.equal(formatSkuSpecs(sampleSkus[0]), '2 vCPU · 4 GB · Zones 1,2,3');
	assert.equal(formatSkuSpecs(sampleSkus[1]), '2 vCPU · 8 GB · Zones 1,2');
	assert.deepEqual(availableZonesForSku(sampleSkus[1]), ['1', '2']);
});

test('filterAzureVmSkus filters by query and restriction flag', () => {
	assert.deepEqual(filterAzureVmSkus(sampleSkus, 'd2s').map(s => s.name), ['Standard_D2s_v5']);
	assert.deepEqual(filterAzureVmSkus(sampleSkus, '', false).map(s => s.name), ['Standard_B2s', 'Standard_D2s_v5']);
});

test('vmSkuRestrictionWarning warns on location or zone restriction without blocking, and vmSizesStatusNotice is honest', () => {
	assert.equal(vmSkuRestrictionWarning(okPayload, 'Standard_B2s', '1'), undefined);
	assert.match(vmSkuRestrictionWarning(okPayload, 'Standard_NC6s_v3') ?? '', /restricted in uksouth.*NotAvailableForSubscription/);
	assert.match(vmSkuRestrictionWarning(okPayload, 'Standard_D2s_v5', '3') ?? '', /restricted in zone 3.*Available zones: 1, 2/);
	assert.equal(vmSkuRestrictionWarning(okPayload, 'Standard_D2s_v5', '2'), undefined);

	assert.match(vmSizesStatusNotice(okPayload), /session-only.*does not guarantee deployment capacity/);
	assert.match(vmSizesStatusNotice({ ...okPayload, status: 'notSignedIn', skus: [] }), /Not signed in/);
	assert.match(vmSizesStatusNotice({ ...okPayload, status: 'cliMissing', skus: [] }), /Azure CLI/);
});

test('aksVersionsStatusNotice and aksVersionPreviewWarning report AKS version status honestly', () => {
	const aksPayload = {
		status: 'ok' as const,
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:20:00Z',
		truncated: false,
		versions: [
			{ version: '1.32.0', isDefault: false, isPreview: true, isLts: false },
			{ version: '1.31.2', isDefault: true, isPreview: false, isLts: false },
		],
	};
	assert.match(aksVersionsStatusNotice(aksPayload), /Live AKS versions for uksouth \(2 versions\) · session-only/);
	assert.match(aksVersionPreviewWarning(aksPayload, '1.32.0') ?? '', /preview release in uksouth/);
	assert.equal(aksVersionPreviewWarning(aksPayload, '1.31.2'), undefined);
});

test('disk SKU warnings and applyVmImageToBlocks work cleanly for Azure disks and VM images', () => {
	const diskPayload = {
		status: 'ok' as const,
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:35:00Z',
		truncated: false,
		skus: [
			{ name: 'Premium_LRS', tier: 'Premium', zones: ['1', '2', '3'], restricted: false },
			{ name: 'UltraSSD_LRS', tier: 'Ultra', zones: ['1'], restricted: true, restrictionReason: 'NotAvailableForSubscription' },
		],
	};
	assert.match(diskSkusStatusNotice(diskPayload), /Live disk SKUs for uksouth \(2 SKUs\) · session-only/);
	assert.equal(diskSkuRestrictionWarning(diskPayload, 'Premium_LRS'), undefined);
	assert.match(diskSkuRestrictionWarning(diskPayload, 'UltraSSD_LRS') ?? '', /restricted in uksouth/);

	const image = { alias: 'Ubuntu2204', publisher: 'Canonical', offer: '0001-com-ubuntu-server-jammy', sku: '22_04-lts-gen2', version: 'latest' };
	assert.match(vmImagesStatusNotice({ status: 'ok', location: 'uksouth', refreshedAt: '2026-12-06T23:35:00Z', truncated: false, images: [image] }), /Live VM images for uksouth/);
	const added = applyVmImageToBlocks([], image, 'img-1');
	assert.equal(added.length, 1);
	assert.equal(added[0].type, 'source_image_reference');
	assert.equal(added[0].values.publisher, 'Canonical');
	const updated = applyVmImageToBlocks(added, { ...image, sku: '24_04-lts-gen2' }, 'img-2');
	assert.equal(updated.length, 1);
	assert.equal(updated[0].values.sku, '24_04-lts-gen2');
});

test('regional changes flag unlisted sizes and zones without rejecting expressions or claiming capacity', () => {
	const regional = { ...okPayload, location: 'eastus2', truncated: true };
	assert.match(vmSkuRestrictionWarning(regional, 'Standard_D99') ?? '', /eastus2.*partial result/);
	assert.match(vmSkuRestrictionWarning(regional, 'Standard_B2s', '4') ?? '', /not listed in zone 4/);
	assert.equal(vmSkuRestrictionWarning(regional, 'var.size'), undefined);
	assert.equal(vmSkuRestrictionWarning(regional, 'Standard_B2s', 'var.zone'), undefined);
});
