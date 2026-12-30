/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWebviewMessage, vmSizeListStillCurrent } from '../src/canvas/protocol.ts';
import { parseLiveRegions, parseAwsAvailabilityZonesPayload, parseAwsEksVersionsPayload, parseAwsInstanceTypesPayload, parseAwsRdsOfferingsPayload, parseAzureAksVersionsPayload, parseAzureDiskSkusPayload, parseAzurePostgresSkusPayload, parseAzureStorageSkusPayload, parseAzureVmImagesPayload, parseAzureVmSizesPayload, parseGcpGkeVersionsPayload, parseGcpMachineTypesPayload, parseGcpSqlTiersPayload, parseGcpZonesPayload } from '../src/canvas/serviceAdapters.ts';

test('a VM size list stays current when the architecture files change and is dropped when the account cache is cleared', () => {
	const requested = { workspaceId: 'w', architectureId: 'a', generation: 1 };
	assert.equal(vmSizeListStillCurrent(requested, { workspaceId: 'w', architectureId: 'a', generation: 1 }), true);
	assert.equal(vmSizeListStillCurrent(requested, { workspaceId: 'w', architectureId: 'a', generation: 2 }), false);
	assert.equal(vmSizeListStillCurrent(requested, { workspaceId: 'other', architectureId: 'a', generation: 1 }), false);
});

test('requestAzureVmSizes validates location strictly and rejects shell/batch metacharacters', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureVmSizes', location: 'UKSouth' }), {
		type: 'requestAzureVmSizes',
		location: 'uksouth',
	});
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureVmSizes', location: 'eastus2', refresh: true }), {
		type: 'requestAzureVmSizes',
		location: 'eastus2',
		refresh: true,
	});
	assert.equal(parseWebviewMessage({ type: 'requestAzureVmSizes', location: 'eastus&whoami' }), undefined);
	assert.equal(parseWebviewMessage({ type: 'requestAzureVmSizes', location: '../etc' }), undefined);
	assert.equal(parseWebviewMessage({ type: 'requestAzureVmSizes', location: 'a' }), undefined);
});

test('parseAzureVmSizesPayload parses live SKUs, restrictions, and caps safely', () => {
	const parsed = parseAzureVmSizesPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:10:00Z',
		truncated: false,
		skus: [
			{
				name: 'Standard_D2s_v5',
				family: 'standardDSv5Family',
				tier: 'Standard',
				vCpus: 2,
				memoryGb: 8,
				zones: ['1', '2', '3'],
				restricted: false,
				restrictedZones: ['3'],
				restrictionReason: 'NotAvailableForSubscription',
			},
			{ bad: true },
		],
	}, 'uksouth');
	assert.ok(parsed);
	assert.equal(parsed.status, 'ok');
	assert.equal(parsed.skus.length, 1);
	assert.equal(parsed.truncated, true, 'discarded entries make the result partial');
	assert.equal(parseAzureVmSizesPayload(parsed, 'eastus2'), undefined, 'never cache another region under this request');
	assert.equal(parsed.skus[0].name, 'Standard_D2s_v5');
	assert.deepEqual(parsed.skus[0].zones, ['1', '2', '3']);
	assert.deepEqual(parsed.skus[0].restrictedZones, ['3']);
	assert.equal(parseAzureVmSizesPayload({ status: 'unknown', skus: [] }, 'uksouth'), undefined);
});

test('requestAzureAksVersions and parseAzureAksVersionsPayload validate and normalize AKS versions', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureAksVersions', location: 'UK South'.replace(/\s/g, '') }), {
		type: 'requestAzureAksVersions',
		location: 'uksouth',
	});
	assert.equal(parseWebviewMessage({ type: 'requestAzureAksVersions', location: 'eastus|calc' }), undefined);
	const parsed = parseAzureAksVersionsPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:20:00Z',
		truncated: false,
		versions: [
			{ version: '1.31.2', isDefault: true, isPreview: false, isLts: false },
			{ version: '1.30.5', isDefault: false, isPreview: false, isLts: true },
			{ bad: true },
		],
	}, 'uksouth');
	assert.ok(parsed);
	assert.equal(parsed.versions.length, 2);
	assert.equal(parsed.versions[0].version, '1.31.2');
	assert.equal(parsed.versions[0].isDefault, true);
	assert.equal(parsed.versions[1].isLts, true);
});

test('requestAzureDiskSkus/requestAzureVmImages and their adapters parse disk SKUs and popular images cleanly', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureDiskSkus', location: 'uksouth' }), { type: 'requestAzureDiskSkus', location: 'uksouth' });
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureVmImages', location: 'eastus', refresh: true }), { type: 'requestAzureVmImages', location: 'eastus', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestAzureDiskSkus', location: 'bad;cmd' }), undefined);

	const disks = parseAzureDiskSkusPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:35:00Z',
		truncated: false,
		skus: [{ name: 'Premium_LRS', tier: 'Premium', zones: ['1', '2', '3'], restricted: false }, { bad: true }],
	}, 'uksouth');
	assert.ok(disks);
	assert.equal(disks.skus.length, 1);
	assert.equal(disks.skus[0].name, 'Premium_LRS');

	const images = parseAzureVmImagesPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-06T23:35:00Z',
		truncated: false,
		images: [{ alias: 'Ubuntu2204', publisher: 'Canonical', offer: '0001-com-ubuntu-server-jammy', sku: '22_04-lts-gen2', version: 'latest' }],
	}, 'uksouth');
	assert.ok(images);
	assert.equal(images.images.length, 1);
	assert.equal(images.images[0].alias, 'Ubuntu2204');
});

test('requestAwsInstanceTypes and requestAwsEksVersions validate region strictly and parse payloads', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAwsInstanceTypes', region: 'US-East-1' }), { type: 'requestAwsInstanceTypes', region: 'us-east-1' });
	assert.deepEqual(parseWebviewMessage({ type: 'requestAwsEksVersions', region: 'eu-west-2', refresh: true }), { type: 'requestAwsEksVersions', region: 'eu-west-2', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestAwsInstanceTypes', region: 'us-east-1; whoami' }), undefined);
	assert.equal(parseWebviewMessage({ type: 'requestAwsEksVersions', region: 'eastus' }), undefined);

	const ec2 = parseAwsInstanceTypesPayload({
		status: 'ok',
		region: 'us-east-1',
		refreshedAt: '2026-12-07T11:35:00Z',
		truncated: false,
		instanceTypes: [{ name: 't3.micro', family: 't3', zones: ['us-east-1a', 'us-east-1b'] }, { bad: true }],
	}, 'us-east-1');
	assert.ok(ec2);
	assert.equal(ec2.instanceTypes.length, 1);
	assert.equal(ec2.instanceTypes[0].name, 't3.micro');
	assert.deepEqual(ec2.instanceTypes[0].zones, ['us-east-1a', 'us-east-1b']);

	const eks = parseAwsEksVersionsPayload({
		status: 'ok',
		region: 'us-east-1',
		refreshedAt: '2026-12-07T11:35:00Z',
		truncated: false,
		versions: [{ version: '1.32', status: 'STANDARD_SUPPORT', isDefault: true, defaultPlatformVersion: 'eks.1' }],
	}, 'us-east-1');
	assert.ok(eks);
	assert.equal(eks.versions.length, 1);
	assert.equal(eks.versions[0].version, '1.32');
	assert.equal(eks.versions[0].isDefault, true);
});

test('requestGcpMachineTypes and requestGcpGkeVersions validate location strictly and parse payloads', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestGcpMachineTypes', location: 'US-Central1-A' }), { type: 'requestGcpMachineTypes', location: 'us-central1-a' });
	assert.deepEqual(parseWebviewMessage({ type: 'requestGcpGkeVersions', location: 'europe-west2', refresh: true }), { type: 'requestGcpGkeVersions', location: 'europe-west2', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestGcpMachineTypes', location: 'us-central1; whoami' }), undefined);
	assert.equal(parseWebviewMessage({ type: 'requestGcpGkeVersions', location: 'uscentral1' }), undefined);

	const mt = parseGcpMachineTypesPayload({
		status: 'ok',
		location: 'us-central1-a',
		refreshedAt: '2026-12-07T11:45:00Z',
		truncated: false,
		machineTypes: [{ name: 'n2-standard-4', guestCpus: 4, memoryMb: 16384, isSharedCpu: false }, { bad: true }],
	}, 'us-central1-a');
	assert.ok(mt);
	assert.equal(mt.machineTypes.length, 1);
	assert.equal(mt.machineTypes[0].name, 'n2-standard-4');
	assert.equal(mt.machineTypes[0].guestCpus, 4);

	const gke = parseGcpGkeVersionsPayload({
		status: 'ok',
		location: 'us-central1',
		refreshedAt: '2026-12-07T11:45:00Z',
		truncated: false,
		versions: [{ version: '1.31.4-gke.100', isDefault: true, channel: 'REGULAR' }],
	}, 'us-central1');
	assert.ok(gke);
	assert.equal(gke.versions.length, 1);
	assert.equal(gke.versions[0].version, '1.31.4-gke.100');
	assert.equal(gke.versions[0].channel, 'REGULAR');
});

test('V4 managed database offering messages validate strictly and parse payloads', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzurePostgresSkus', location: 'UKSouth' }), { type: 'requestAzurePostgresSkus', location: 'uksouth' });
	assert.equal(parseWebviewMessage({ type: 'requestAzurePostgresSkus', location: 'uksouth|calc' }), undefined);

	assert.deepEqual(parseWebviewMessage({ type: 'requestAwsRdsOfferings', region: 'US-East-1', engine: 'Postgres', refresh: true }), { type: 'requestAwsRdsOfferings', region: 'us-east-1', engine: 'postgres', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestAwsRdsOfferings', region: 'us-east-1', engine: 'postgres; whoami' }), undefined);

	assert.deepEqual(parseWebviewMessage({ type: 'requestGcpSqlTiers', location: 'US-Central1' }), { type: 'requestGcpSqlTiers', location: 'us-central1' });
	assert.equal(parseWebviewMessage({ type: 'requestGcpSqlTiers', location: 'uscentral1' }), undefined);

	const pg = parseAzurePostgresSkusPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-08T09:00:00Z',
		truncated: false,
		skus: [{ skuName: 'GP_Standard_D2ds_v4', tier: 'GeneralPurpose', vCores: 2, memoryGb: 8, zones: ['1', '2'], zoneRedundantHa: true }],
		versions: ['16', '15'],
	}, 'uksouth');
	assert.ok(pg);
	assert.equal(pg.skus[0].skuName, 'GP_Standard_D2ds_v4');
	assert.equal(pg.skus[0].zoneRedundantHa, true);
	assert.deepEqual(pg.versions, ['16', '15']);

	const rds = parseAwsRdsOfferingsPayload({
		status: 'ok',
		region: 'us-east-1',
		engine: 'postgres',
		refreshedAt: '2026-12-08T09:00:00Z',
		truncated: false,
		instanceClasses: [{ name: 'db.t4g.medium', multiAz: true }],
		versions: ['16.3', '15.7'],
	}, 'us-east-1', 'postgres');
	assert.ok(rds);
	assert.equal(rds.instanceClasses[0].name, 'db.t4g.medium');
	assert.equal(rds.instanceClasses[0].multiAz, true);
	assert.deepEqual(rds.versions, ['16.3', '15.7']);

	const sql = parseGcpSqlTiersPayload({
		status: 'ok',
		location: 'us-central1',
		refreshedAt: '2026-12-08T09:00:00Z',
		truncated: false,
		tiers: [{ name: 'db-custom-2-7680', ramBytes: 8053063680, diskQuotaBytes: 1099511627776 }],
	}, 'us-central1');
	assert.ok(sql);
	assert.equal(sql.tiers[0].name, 'db-custom-2-7680');
	assert.equal(sql.tiers[0].ramBytes, 8053063680);
});

test('V5 storage SKU and availability zone messages validate strictly and parse payloads', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureStorageSkus', location: 'UKSouth' }), { type: 'requestAzureStorageSkus', location: 'uksouth' });
	assert.equal(parseWebviewMessage({ type: 'requestAzureStorageSkus', location: 'uksouth|calc' }), undefined);

	assert.deepEqual(parseWebviewMessage({ type: 'requestAwsAvailabilityZones', region: 'US-East-1', refresh: true }), { type: 'requestAwsAvailabilityZones', region: 'us-east-1', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestAwsAvailabilityZones', region: 'useast1' }), undefined);

	assert.deepEqual(parseWebviewMessage({ type: 'requestGcpZones', location: 'US-Central1' }), { type: 'requestGcpZones', location: 'us-central1' });
	assert.equal(parseWebviewMessage({ type: 'requestGcpZones', location: 'uscentral1' }), undefined);

	const storage = parseAzureStorageSkusPayload({
		status: 'ok',
		location: 'uksouth',
		refreshedAt: '2026-12-08T09:40:00Z',
		truncated: false,
		skus: [{ name: 'Standard_ZRS', tier: 'Standard', kind: 'StorageV2', replication: 'ZRS', zones: ['1', '2', '3'], restricted: false }],
	}, 'uksouth');
	assert.ok(storage);
	assert.equal(storage.skus[0].replication, 'ZRS');

	const azs = parseAwsAvailabilityZonesPayload({
		status: 'ok',
		region: 'us-east-1',
		refreshedAt: '2026-12-08T09:40:00Z',
		truncated: false,
		zones: [{ zoneName: 'us-east-1a', zoneId: 'use1-az1', zoneType: 'availability-zone', state: 'available' }],
	}, 'us-east-1');
	assert.ok(azs);
	assert.equal(azs.zones[0].zoneName, 'us-east-1a');

	const gcpZones = parseGcpZonesPayload({
		status: 'ok',
		location: 'us-central1',
		refreshedAt: '2026-12-08T09:40:00Z',
		truncated: false,
		zones: [{ name: 'us-central1-a', status: 'UP' }],
	}, 'us-central1');
	assert.ok(gcpZones);
	assert.equal(gcpZones.zones[0].name, 'us-central1-a');
});

test('Studio live inventory bridge messages validate strictly', () => {
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureResourceGroups', refresh: true }), { type: 'requestAzureResourceGroups', refresh: true });
	assert.deepEqual(parseWebviewMessage({ type: 'requestAwsVpcs', region: 'US-East-1' }), { type: 'requestAwsVpcs', region: 'us-east-1' });
	assert.equal(parseWebviewMessage({ type: 'requestAwsVpcs', region: 'us-east-1;whoami' }), undefined);
	assert.deepEqual(parseWebviewMessage({ type: 'requestGcpNetworks' }), { type: 'requestGcpNetworks' });
});

test('live regions accept only a known provider and do not pass account data into Studio', () => {
	const request = { type: 'requestLiveRegions', provider: 'azure' };
	assert.deepEqual(parseWebviewMessage(request), request);
	assert.equal(parseWebviewMessage({ ...request, subscriptionId: 'other' }), undefined);
	assert.equal(parseWebviewMessage({ ...request, provider: 'other' }), undefined);
	const region = { name: 'westus2', displayName: 'West US 2', tenantId: 'private', availabilityZones: ['secret'] };
	const reply = { status: 'ok', provider: 'azure', refreshedAt: '2026-12-14', regions: [region] };
	assert.deepEqual(parseLiveRegions(reply, 'azure')?.regions, [{ name: 'westus2', displayName: 'West US 2', availabilityZones: [] }]);
	assert.equal(parseLiveRegions(reply, 'aws'), undefined);
	assert.equal(parseLiveRegions({ ...reply, status: 'failed' }, 'azure'), undefined);
	assert.equal(parseLiveRegions({ ...reply, regions: [{ ...region, displayName: 'wrong' }] }, 'azure'), undefined);
	assert.deepEqual(parseLiveRegions({ ...reply, regions: [] }, 'azure')?.regions, []);
});

test('Studio can open the subscription picker but cannot supply an account or a scope', () => {
	const request = { type: 'runHostAction', action: 'chooseAzureSubscription' };
	assert.deepEqual(parseWebviewMessage(request), request);
	for (const key of ['subscriptionId', 'tenantId', 'command', 'workspaceId', 'varFile']) {
		assert.equal(parseWebviewMessage({ ...request, [key]: 'unexpected' }), undefined);
	}
});

test('existing Azure resource listing: only allow-listed types, payload rows validated', async () => {
	const { parseAzureExistingResourcesPayload } = await import('../src/canvas/existingCloudResources.ts');
	assert.deepEqual(parseWebviewMessage({ type: 'requestAzureExistingResources', resourceType: 'microsoft.compute/DISKS', refresh: true }), { type: 'requestAzureExistingResources', resourceType: 'Microsoft.Compute/disks', refresh: true });
	assert.equal(parseWebviewMessage({ type: 'requestAzureExistingResources', resourceType: 'Microsoft.Compute/virtualMachines' }), undefined);
	assert.equal(parseWebviewMessage({ type: 'requestAzureExistingResources', resourceType: 'Microsoft.Compute/disks & whoami' }), undefined);
	const payload = parseAzureExistingResourcesPayload({ status: 'ok', resourceType: 'Microsoft.Compute/disks', refreshedAt: '2026-12-21T15:00:00Z', truncated: false, resources: [
		{ id: '/subscriptions/1/resourceGroups/rg/providers/Microsoft.Compute/disks/os1', name: 'os1', resourceGroup: 'rg', location: 'UKSouth', sku: 'StandardSSD_LRS' },
		{ id: 'bad', name: 'x', resourceGroup: 'rg', location: 'uksouth' },
		{ id: '/subscriptions/1/resourceGroups/rg/providers/Microsoft.Compute/disks/os2', name: 'os2\u0007', resourceGroup: 'rg', location: 'uksouth' },
	] }, 'Microsoft.Compute/disks');
	assert.ok(payload);
	assert.equal(payload.resources.length, 1);
	assert.equal(payload.resources[0].location, 'uksouth');
	assert.equal(parseAzureExistingResourcesPayload({ status: 'weird', resources: [] }, 'Microsoft.Compute/disks'), undefined);
});
