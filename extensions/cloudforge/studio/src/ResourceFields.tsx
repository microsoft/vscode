import { IdentityInspector } from './IdentityInspector.tsx';
import { ExistingCloudResourcePicker, type ExistingCloudProps } from './ExistingCloudResourcePicker.tsx';
import { existingCloudKind } from './existingCloud.ts';
import { quickStartValue } from './quickStartDefaults.ts';
import { AccessGrants } from './AccessGrants.tsx';
import { schemaKey } from './liveSchema.ts';
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { FieldIssueMarker } from './FieldIssueMarker.tsx';
import { listedRegion, regionPatch } from './regionMatch.ts';
import { Code2, ExternalLink, Trash2 } from 'lucide-react';
import { LiveOfferingPicker, type LiveOfferingPickerProps, type OfferingColumn, type OfferingRow } from './LiveOfferingPicker.tsx';
import { vmPriceOs, vmPricesNotice, vmSkuPrice } from './vmPrices.ts';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type Dispatch } from 'react';
import type { Action, Architecture, Resource, ResourceBlock } from './model.ts';
import { resourceDefinition } from './fixture.ts';
import { ResourceIconPicker } from './ResourceIconPicker.tsx';
import { additionalBlocks, editableFields, fieldIssue, requiredBlockCount, type BlockDefinition } from './formDefinition.ts';
import { SchemaField } from './SchemaField.tsx';
import { PolicyDocumentField } from './PolicyDocumentField.tsx';
import { policyKind, type Json } from './policyDocuments.ts';
import { MetaArguments } from './MetaArguments.tsx';
import { ResourceOutputs } from './ResourceOutputs.tsx';
import { ResourceLinks } from './ResourceLinks.tsx';
import type { AssociationOption } from './resourceLinks.ts';
import { bindingKey, canBindField, eligibleReferenceTargets, hasRefBinding, fieldDefinition, fieldTargetPath, regionAttribute, resourceRefBindingIssue, variableBindingIssue, type FieldTarget, type ListEntry } from './fieldBindings.ts';
import { namePatch } from './resourceNaming.ts';
import { separateChildResources } from './childResources.ts';
import { addressHint, addressRanges, AZURE_SUBNET_DELEGATIONS, blockHints, buildDelegationBlock, formatUtilizationLabel, inlineSubnetsToConvert, ipv4Range, ipv6Range, networkAddressPlan, nextFreeRange, planMultiAzSubnets, usableHostCount, type InlineSubnetConversion } from './networkAddressing.ts';
import { inlineAwsSgRulesToConvert, inlineNsgRulesToConvert, inlineRoutesToConvert, nextNsgRulePriority, type InlineAwsSgRuleConversion, type InlineNsgRuleConversion, type InlineRouteConversion } from './providerFormRules.ts';

export type AddChildResourceOptions = {
	cidr?: string;
	name?: string;
	variableId?: string;
	availabilityZone?: string;
};
import { availableContainerReference, inheritedReference, inheritedReferences, isResourceContainer, resourcePlacement, terraformIdentifier } from './resourceHierarchy.ts';
import { formCoverageGaps, type HostFormSchema, type LiveSchemaMap } from './liveSchema.ts';
import type { HostAwsAvailabilityZonesPayload, HostAwsEksVersionsPayload, HostAwsInstanceTypesPayload, HostAwsRdsOfferingsPayload, HostAwsVpcsPayload, HostAzureAksVersionsPayload, HostAzureDiskSkusPayload, HostAzurePostgresSkusPayload, HostAzureResourceGroupsPayload, HostAzureStorageSkusPayload, HostAzureVmImagesPayload, HostAzureVmPricesPayload, HostAzureVmSizesPayload, HostCloudRegionsPayload, HostGcpGkeVersionsPayload, HostGcpMachineTypesPayload, HostGcpNetworksPayload, HostGcpSqlTiersPayload, HostGcpZonesPayload, HostModuleInspection } from './webviewBridge.ts';
import { aksVersionPreviewWarning, aksVersionsStatusNotice, applyVmImageToBlocks, availableZonesForSku, azureVmSkuFieldName, diskSkuRestrictionWarning, diskSkusStatusNotice, isAzureVmType, normalizeAzureLocation, shouldAutoLoadVmSizes, vmImagesStatusNotice, vmSizesStatusNotice, vmSkuRestrictionWarning } from './azureVmOfferings.ts';
import { awsEksVersionSupportWarning, awsEksVersionsStatusNotice, awsInstanceTypesStatusNotice, isAwsEc2InstanceTypeResource, normalizeAwsRegion } from './awsOfferings.ts';
import { gcpGkeRapidWarning, gcpGkeVersionsStatusNotice, gcpMachineTypesStatusNotice, isGcpComputeInstanceResource, normalizeGcpLocation } from './gcpOfferings.ts';
import { applyGcpSqlTierToBlocks, awsRdsCacheKey, awsRdsStatusNotice, azurePostgresStatusNotice, formatGcpSqlTierSpecs, gcpSqlTiersStatusNotice, normalizeAwsRdsEngine } from './dbOfferings.ts';
import { AWS_AZ_RESOURCE_TYPES, GCP_ZONE_RESOURCE_TYPES, awsAzsStatusNotice, azureStorageSkusStatusNotice, filterAzureStorageSkus, gcpZonesStatusNotice } from './storageZonesOfferings.ts';
import { awsVpcsNotice, azureResourceGroupsNotice, gcpNetworksNotice } from './inventoryOfferings.ts';
import { resolveProviderRegions } from './serviceAdapter.ts';
import { fieldImpact } from './fieldImpact.ts';
import { catalogRevision, getDef, indexedVersion, providerIndexLoaded, subscribeCatalog } from './cloudlab-core/catalog/index.ts';
import { providerFormEvidence } from './providerCatalogue.ts';
import { fieldLabel } from './fieldLabel.ts';
import { classifyFieldTier, groupFieldsByTier, isConnectionField, requiredProgress, sectionOpenState, type FormTier } from './formTiers.ts';
import { additionalTerraformItems, dynamicBlockConfigured, extraFieldValue, terraformValueText, withExtraFieldValue, withoutExtraFieldValue } from './additionalTerraform.ts';
import { isSensitiveExpression, isSensitiveProperty, type VariableDefinition } from './variables.ts';

// Visibility only: leave optional capacity unset until the user supplies a value.
const primaryParameters: Readonly<Record<string, readonly string[]>> = {
	azurerm_linux_virtual_machine_scale_set: ['instances'],
	azurerm_windows_virtual_machine_scale_set: ['instances'],
	// Optional in the provider schema (a subnet can use an IPAM pool instead), but what almost everyone sets.
	azurerm_subnet: ['address_prefixes'],
	azurerm_virtual_network: ['address_space'],
	aws_subnet: ['cidr_block'],
	aws_vpc: ['cidr_block'],
	google_compute_subnetwork: ['ip_cidr_range'],
};

export interface ResourceModuleInspectionProps {
	readonly loading: boolean;
	readonly inspection: HostModuleInspection | null;
	readonly error?: string;
	readonly onInspect: () => void;
}

export interface AzureVmOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureVmSizesPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
	/** Public list prices per region; optional so offline Studio keeps working without them. */
	readonly pricesByLocation?: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureVmPricesPayload | null }>>;
	readonly onLoadPrices?: (location: string, refresh?: boolean) => void;
}

export interface AzureAksOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureAksVersionsPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AzureDiskOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureDiskSkusPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AzureVmImageOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureVmImagesPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AwsInstanceTypeOfferingsProps {
	readonly byRegion: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAwsInstanceTypesPayload | null }>>;
	readonly onLoad: (region: string, refresh?: boolean) => void;
}

export interface AwsEksOfferingsProps {
	readonly byRegion: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAwsEksVersionsPayload | null }>>;
	readonly onLoad: (region: string, refresh?: boolean) => void;
}

export interface GcpMachineTypeOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostGcpMachineTypesPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface GcpGkeOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostGcpGkeVersionsPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AzurePostgresOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzurePostgresSkusPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AwsRdsOfferingsProps {
	readonly byKey: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAwsRdsOfferingsPayload | null }>>;
	readonly onLoad: (region: string, engine: string, refresh?: boolean) => void;
}

export interface GcpSqlOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostGcpSqlTiersPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AzureStorageOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAzureStorageSkusPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface AwsAzOfferingsProps {
	readonly byRegion: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAwsAvailabilityZonesPayload | null }>>;
	readonly onLoad: (region: string, refresh?: boolean) => void;
}

export interface GcpZoneOfferingsProps {
	readonly byLocation: Readonly<Record<string, { readonly loading: boolean; readonly data: HostGcpZonesPayload | null }>>;
	readonly onLoad: (location: string, refresh?: boolean) => void;
}

export interface LiveInventoryOfferingsProps {
	readonly azureResourceGroups: { readonly loading: boolean; readonly data: HostAzureResourceGroupsPayload | null };
	readonly onLoadAzureResourceGroups: (refresh?: boolean) => void;
	readonly awsVpcsByRegion: Readonly<Record<string, { readonly loading: boolean; readonly data: HostAwsVpcsPayload | null }>>;
	readonly onLoadAwsVpcs: (region: string, refresh?: boolean) => void;
	readonly gcpNetworks: { readonly loading: boolean; readonly data: HostGcpNetworksPayload | null };
	readonly onLoadGcpNetworks: (refresh?: boolean) => void;
}

function isComputedField(schema: HostFormSchema | undefined, path: string, resource: Resource): boolean {
	if (!schema) {
		let fields = getDef(resourceDefinition(resource).type)?.attributes, attribute;
		for (const segment of path.split('.').filter(part => !/^\d+$/.test(part))) { attribute = fields?.find(field => field.name === segment); fields = attribute?.children; }
		return attribute?.readOnly === true;
	}
	return [...schema?.attributes ?? [], ...schema?.blocks.flatMap(block => block.attributes) ?? []].some(attribute => attribute.path === path && attribute.access === 'computedOnly');
}

function ProviderOutput({ name, value }: { name: string; value: string }) {
	return <div className="schema-field"><label>{name.replaceAll('_', ' ')}<input aria-label={name + ' provider output'} readOnly value={value}/></label><p className="field-help">Provider output · read only</p></div>;
}

/** An empty field with a quick-start value offers "Use <value>" (fields bound to a variable or reference never do). */
function quickStartHint(resource: Resource, typeName: string, path: string, target: FieldTarget, value: string): { text: string; suggestion: string } | undefined {
	if (value.trim() || resource.blockKind === 'data' || extraFieldValue(resource, target) !== undefined) { return undefined; }
	const key = bindingKey(target);
	if (resource.fieldBindings?.[key] || hasRefBinding(resource.resourceRefs?.[key])) { return undefined; }
	const quick = quickStartValue(typeName, path);
	return quick ? { text: 'Suggested for a test deployment.', suggestion: quick.value } : undefined;
}

/** A variable, resource reference, or Terraform expression is the field's value. The literal box is not. */
function settingBound(resource: Resource, name: string): boolean {
	const target: FieldTarget = { kind: 'setting', name };
	const key = bindingKey(target);
	return !!resource.fieldBindings?.[key] || hasRefBinding(resource.resourceRefs?.[key]) || extraFieldValue(resource, target) !== undefined;
}

/** The empty fields of one block that have quick-start values, as [name, value]. */
function quickStartFills(resource: Resource, block: ResourceBlock, fields: readonly string[]): [string, string][] {
	const typeName = resourceDefinition(resource).type;
	return fields.flatMap(name => { const target: FieldTarget = { kind: 'block', blockId: block.id, name }; const quick = quickStartHint(resource, typeName, fieldTargetPath(resource, target).join('.'), target, block.values[name] ?? ''); return quick ? [[name, quick.suggestion] as [string, string]] : []; });
}

function fieldState(resource:Resource,architecture:Architecture|undefined,target:FieldTarget,dispatch:Dispatch<Action>,onManageVariables?:()=>void,onRevealResource?:(id:string)=>void,liveSchemas?:LiveSchemaMap,onConfigureTerraform?:(query?:string)=>void) {
	const path = fieldTargetPath(resource,target);
	const blockId = target.kind === 'block' ? target.blockId : undefined;
	const available = architecture&&availableContainerReference(architecture,resource,path);
	const definition = fieldDefinition(resource, target, liveSchemas);
	const key = bindingKey(target);
	const canBind = !!architecture && canBindField(resource, target);
	const extra = extraFieldValue(resource,target);
	return {path:path.join('.'),impact:fieldImpact(resource,path,liveSchemas?.[schemaKey(resourceDefinition(resource).type, resource.blockKind)]),...(canBind?{variables:architecture.variables??[],onManageVariables,binding:resource.fieldBindings?.[key],onBind:(variableId?:string,path?:string[])=>dispatch({type:'bindVariable',id:resource.id,target,variableId,path}),onCreateSensitiveVariable:(name:string)=>{const existing=(architecture.variables??[]).find(variable=>variable.name===name);const variable:VariableDefinition=existing?{...existing,sensitive:true,defaultValue:undefined,value:undefined}:{id:crypto.randomUUID(),name,type:'string',description:'Sensitive value for '+(resource.label||resource.name)+' '+path.join('.')+'. Set it in a .tfvars file or TF_VAR_'+name+'; it is never stored in the .tf files.',sensitive:true};dispatch({type:'saveVariable',variable});dispatch({type:'bindVariable',id:resource.id,target,variableId:variable.id});},list:definition?.type==='list'?{binding:resource.resourceRefs?.[key],candidates:definition.refTypes?.length?eligibleReferenceTargets(architecture,resource,definition,liveSchemas):[],issue:resourceRefBindingIssue(resource.resourceRefs?.[key],architecture,resource,definition),onChange:(items:ListEntry[]|null)=>dispatch({type:'setListEntries',id:resource.id,target,items})}:undefined,resourceReference:definition?.refTypes?.length?{binding:resource.resourceRefs?.[key],candidates:eligibleReferenceTargets(architecture,resource,definition,liveSchemas),architecture,resource,onSelect:(refs?:{resourceId:string;attribute:string}[])=>dispatch({type:'bindResourceRef',id:resource.id,target,refs}),onReveal:onRevealResource}:undefined}:{}),
		...(extra!==undefined?{terraform:{expression:terraformValueText(extra),onConfigure:onConfigureTerraform?()=>onConfigureTerraform(path.at(-1)):undefined,
			onUnlink:()=>{const next=withoutExtraFieldValue(resource,target);if(next!==undefined){dispatch({type:'update',id:resource.id,patch:{terraformExtras:next??undefined}});}},
			architecture,onRevealResource,onManageVariables,
			onChange:(expression:string)=>{const terraformExtras=withExtraFieldValue(resource,target,expression);if(terraformExtras){dispatch({type:'update',id:resource.id,patch:{terraformExtras}});}},
			onSaveVariable:(variable:VariableDefinition)=>dispatch({type:'saveVariable',variable})}}:{}),
		inheritance:available?{available,reference:architecture&&inheritedReference(architecture,resource,path,blockId),onInherit:(enabled:boolean)=>dispatch({type:'useInheritance',id:resource.id,target,enabled}),onReveal:onRevealResource}:undefined};
}

/** Ordinary fields first, then policies: the rule or document, its parameters, then metadata. */
const policyOrder = (type: string, name: string) => { const kind = policyKind(type, name); return !kind ? 0 : kind.dialect === 'azure-policy-metadata' ? 3 : /parameters$/.test(kind.dialect) ? 2 : 1; };

export function ResourceFields({ onAddChildResource, onConvertInlineSubnets, onConvertInlineNsgRules, onConvertInlineRoutes, onConvertInlineAwsSgRules, resource, dispatch, architecture, compactMetadata = false, onManageVariables, onRevealResource, liveSchemas, cloudRegions, azureVmOfferings, azureAksOfferings, azureDiskOfferings, azureVmImageOfferings, awsInstanceTypeOfferings, awsEksOfferings, gcpMachineTypeOfferings, gcpGkeOfferings, azurePostgresOfferings, awsRdsOfferings, gcpSqlOfferings, azureStorageOfferings, awsAzOfferings, gcpZoneOfferings, liveInventoryOfferings, existingCloud, moduleInspection, hasSource, onOpenSource, onConfigureTerraform, onCreateAssociation, onVisualizePolicy, providerConfigs }: { onAddChildResource?: (type: string, parentId: string, options?: AddChildResourceOptions) => void; onConvertInlineSubnets?: (parentId: string, conversions: InlineSubnetConversion[]) => void; onConvertInlineNsgRules?: (nsgId: string, conversions: InlineNsgRuleConversion[]) => void; onConvertInlineRoutes?: (routeTableId: string, conversions: InlineRouteConversion[]) => void; onConvertInlineAwsSgRules?: (sgId: string, conversions: InlineAwsSgRuleConversion[]) => void; providerConfigs?: readonly string[]; onVisualizePolicy?: (resourceId: string, attribute: string, title: string, value: Json) => void; onCreateAssociation?: (resource: Resource, option: AssociationOption, target?: Resource) => void; resource: Resource; dispatch: Dispatch<Action>; architecture?: Architecture; compactMetadata?: boolean; onManageVariables?: () => void; onRevealResource?:(id:string)=>void; liveSchemas?: LiveSchemaMap; cloudRegions?: Readonly<Partial<Record<'azure' | 'aws' | 'google', HostCloudRegionsPayload>>>; azureVmOfferings?: AzureVmOfferingsProps; azureAksOfferings?: AzureAksOfferingsProps; azureDiskOfferings?: AzureDiskOfferingsProps; azureVmImageOfferings?: AzureVmImageOfferingsProps; awsInstanceTypeOfferings?: AwsInstanceTypeOfferingsProps; awsEksOfferings?: AwsEksOfferingsProps; gcpMachineTypeOfferings?: GcpMachineTypeOfferingsProps; gcpGkeOfferings?: GcpGkeOfferingsProps; azurePostgresOfferings?: AzurePostgresOfferingsProps; awsRdsOfferings?: AwsRdsOfferingsProps; gcpSqlOfferings?: GcpSqlOfferingsProps; azureStorageOfferings?: AzureStorageOfferingsProps; awsAzOfferings?: AwsAzOfferingsProps; gcpZoneOfferings?: GcpZoneOfferingsProps; liveInventoryOfferings?: LiveInventoryOfferingsProps; existingCloud?: ExistingCloudProps; moduleInspection?: ResourceModuleInspectionProps; hasSource?: boolean; onOpenSource?: () => void; onConfigureTerraform?: (query?:string)=>void }) {
	const typeName = resourceDefinition(resource).type;
	const liveSchema = liveSchemas?.[schemaKey(typeName, resource.blockKind)];
	const properties = editableFields(resource, liveSchemas);
	const documented = getDef(typeName);
	const formEvidence = providerFormEvidence(typeName);
	const additional = additionalTerraformItems(resource).filter(item => !policyKind(typeName, item.path));
	const coverageGaps = liveSchema ? formCoverageGaps(liveSchema) : [];
	const regionField = regionAttribute(resource);
	const currentRegion = (regionField && resource.settings[regionField]) || resource.region;
	const regionOptions = resolveProviderRegions(resource.provider, cloudRegions);
	useSyncExternalStore(subscribeCatalog, catalogRevision);
	const catalogueLoaded = providerIndexLoaded(resource.provider === 'azure' ? 'azurerm' : resource.provider === 'gcp' ? 'google' : 'aws');
	const vmSkuField = azureVmSkuFieldName(typeName);
	const vmLocation = isAzureVmType(typeName) ? normalizeAzureLocation(currentRegion) : '';
	const vmOfferingState = vmLocation && azureVmOfferings ? azureVmOfferings.byLocation[vmLocation] : undefined;
	const vmOfferingPayload = vmOfferingState?.data ?? undefined;
	const selectedVmSize = (vmSkuField ? (resource.settings[vmSkuField] ?? resource.settings.Size ?? '') : '').trim();
	const selectedVmZone = (resource.settings.zone ?? resource.settings.Zone ?? '').trim();
	const matchedVmSku = vmOfferingPayload?.status === 'ok' && selectedVmSize
		? vmOfferingPayload.skus.find(sku => sku.name.toLowerCase() === selectedVmSize.toLowerCase())
		: undefined;
	const liveVmZones = availableZonesForSku(matchedVmSku);
	const vmRestrictionWarning = vmSkuRestrictionWarning(vmOfferingPayload, selectedVmSize, selectedVmZone);
	const vmPriceState = vmLocation && azureVmOfferings?.pricesByLocation ? azureVmOfferings.pricesByLocation[vmLocation] : undefined;
	const vmPrices = vmPriceState?.data ?? null;
	const vmOs = vmPriceOs(typeName);
	const loadVmPrices = azureVmOfferings?.onLoadPrices;
	// List prices are public and need no sign-in, so fetch them once per region as soon as a VM is shown.
	const loadVmSizes = vmSkuField ? azureVmOfferings?.onLoad : undefined;
	const requestedVmSizes = useRef(new Set<string>());
	const sizeBound = !!vmSkuField && settingBound(resource, vmSkuField);
	// Load each region once, and not while size is a variable or reference. The refresh button is the only repeat.
	useEffect(() => {
		if (sizeBound || !loadVmSizes) { return; }
		if (shouldAutoLoadVmSizes(vmLocation, requestedVmSizes.current, !!vmOfferingState)) {
			requestedVmSizes.current.add(vmLocation);
			loadVmSizes(vmLocation, false);
		}
	}, [sizeBound, vmLocation, loadVmSizes, vmOfferingState]);
	useEffect(() => {
		if (vmLocation && loadVmPrices && !vmPriceState) {
			loadVmPrices(vmLocation);
		}
	}, [vmLocation, loadVmPrices, vmPriceState]);
	function binding(target: FieldTarget) {
		return fieldState(resource,architecture,target,dispatch,onManageVariables,onRevealResource,liveSchemas,onConfigureTerraform);
	}

 function field(name:string,value:string) {
  const policy=policyKind(typeName,name);
  if (policy) { return <PolicyDocumentField key={name} resource={resource} attribute={name} kind={policy} architecture={architecture} dispatch={dispatch} onConfigureTerraform={onConfigureTerraform} onVisualize={onVisualizePolicy?(title,json,attribute)=>onVisualizePolicy(resource.id,attribute,title,json):undefined}/>; }
  const baseDefinition=fieldDefinition(resource,{kind:'setting',name},liveSchemas);
  const path = fieldTargetPath(resource,{kind:'setting',name}).join('.');
  const definition = path === 'zone' && liveVmZones.length > 0 && baseDefinition ? { ...baseDefinition, options: liveVmZones } : baseDefinition;
  if (isComputedField(liveSchema, path, resource)) { return <ProviderOutput key={name} name={name} value={value}/>; }
  const sensitiveField = isSensitiveProperty(definition?.name ?? name, definition?.sensitive) || isSensitiveProperty(name, definition?.sensitive);
  const unset=()=>{const settings={...resource.settings};delete settings[name];dispatch({type:'update',id:resource.id,patch:{settings}});};
  const update=(value:string)=>{if(sensitiveField&&value.trim()&&!isSensitiveExpression(value)){return;}if(!value.trim()&&definition?.type!=='string'){unset();return;}dispatch({type:'update',id:resource.id,patch:{settings:{...resource.settings,[name]:value}}});};
  let display = value;
  if (!resource.catalogue && definition?.type === 'list') { try { JSON.parse(value); } catch { display = JSON.stringify([value]); } }
  if (!resource.catalogue && definition?.type === 'bool' && ['Enabled','Disabled'].includes(value)) { display = value === 'Enabled' ? 'true' : 'false'; }
  const address = addressHint(architecture, resource, path);
  const quick = quickStartHint(resource, typeName, path, {kind:'setting',name}, display);
  const hint = address ? { ...address, onUse: (cidr: string) => update(definition?.type === 'list' || resource.catalogue ? JSON.stringify([cidr]) : cidr) } : quick ? { ...quick, onUse: update } : undefined;
  const fieldNode = <SchemaField key={name} name={name} value={display} definition={definition} onChange={update} onUnset={unset} hint={hint} compactHint={!primaryParameters[typeName]?.includes(path) && classifyFieldTier(baseDefinition) !== 'essential'} {...binding({kind:'setting',name})} />;
  const staleRegionWarning = (() => {
   const val = display.trim();
   if (!val || /\$\{|^(var|local|data|module)\./i.test(val)) { return undefined; }
   if (path === 'availability_zone' && typeName.startsWith('aws_')) {
    const awsRegion = normalizeAwsRegion(currentRegion);
    if (awsRegion && !val.toLowerCase().startsWith(awsRegion)) {
     return `Availability zone "${val}" does not match region "${awsRegion}". Choose a zone in ${awsRegion} or update the resource region.`;
    }
   }
   if (path === 'zone' && typeName.startsWith('google_')) {
    const gcpLoc = normalizeGcpLocation(currentRegion);
    const gcpRegion = gcpLoc.replace(/-[a-z]$/, '');
    if (gcpRegion && !val.toLowerCase().startsWith(gcpRegion + '-')) {
     return `Zone "${val}" does not match region "${gcpRegion}". Choose a zone in ${gcpRegion} or update the resource region.`;
    }
   }
   return undefined;
  })();
  const live = (props: Omit<LiveOfferingPickerProps, 'value' | 'onSelect'> & { warning?: string }) => {
   const { warning, ...picker } = props;
   return <div key={name} className="vm-size-field-wrap">
    {fieldNode}
    <LiveOfferingPicker {...picker} value={display} onSelect={update}>
     {warning && <p className="live-sku-warning" role="status">{warning}</p>}
    </LiveOfferingPicker>
   </div>;
  };
  const ok = <T,>(payload: { status: string } | undefined | null, list: (payload: never) => readonly T[]): readonly T[] => payload?.status === 'ok' ? list(payload as never) : [];
  const problemOf = (payload: { status: string } | undefined | null, notice: (payload: never) => string | undefined) => payload && payload.status !== 'ok' ? notice(payload as never) : undefined;
  if (vmSkuField && path === vmSkuField && isAzureVmType(typeName) && azureVmOfferings && vmLocation) {
   if (settingBound(resource, name)) { return fieldNode; }
   const priced = !!vmPrices && (vmPrices.status === 'ok' || vmPrices.status === 'partial');
   const columns: OfferingColumn[] = [{ key: 'name', label: 'Size' }, { key: 'family', label: 'Family', hideInSummary: true }, { key: 'cpu', label: 'vCPU', numeric: true }, { key: 'memory', label: 'Memory', numeric: true }, { key: 'zones', label: 'Zones', hideInSummary: true }, ...(priced ? [{ key: 'price', label: 'Price / month', numeric: true }] : [])];
   const rows = ok(vmOfferingPayload, (payload: HostAzureVmSizesPayload) => payload.skus).map((sku): OfferingRow => {
    const price = priced ? vmSkuPrice(vmPrices, sku.name, vmOs) : undefined;
    const zones = availableZonesForSku(sku);
    return { value: sku.name, restricted: sku.restricted, title: sku.restrictionReason, cells: { name: sku.name, family: sku.family, cpu: sku.vCpus ? sku.vCpus + ' vCPU' : undefined, memory: sku.memoryGb ? (Number.isInteger(sku.memoryGb) ? sku.memoryGb : sku.memoryGb.toFixed(1)) + ' GB' : undefined, zones: zones.length ? zones.join(', ') : '', price: price?.label }, sort: { cpu: sku.vCpus, memory: sku.memoryGb, price: price ? Number(price.monthly) : undefined } };
   });
   const priceProblem = vmPrices && (vmPrices.status === 'unavailable' || vmPrices.status === 'disabled') ? vmPricesNotice(vmPrices, vmOs) : undefined;
   return <div key={name} className="vm-size-field-wrap">
    {fieldNode}
    <LiveOfferingPicker noun="VM size" location={vmLocation} loading={!!vmOfferingState?.loading} loaded={!!vmOfferingPayload} problem={problemOf(vmOfferingPayload, vmSizesStatusNotice)} rows={rows} columns={columns} value={display} onSelect={update} onLoad={refresh => azureVmOfferings.onLoad(vmLocation, refresh)} notice={vmPricesNotice(vmPrices, vmOs)}>
     {priceProblem && <p className="field-help">{priceProblem}{vmPrices?.status === 'unavailable' && loadVmPrices && <> <button type="button" className="quiet-button" disabled={!!vmPriceState?.loading} onClick={() => loadVmPrices(vmLocation, true)}>Retry prices</button></>}</p>}
     {vmRestrictionWarning && <p className="live-sku-warning" role="status">{vmRestrictionWarning}</p>}
    </LiveOfferingPicker>
   </div>;
  }
  if (path === 'kubernetes_version' && typeName === 'azurerm_kubernetes_cluster' && azureAksOfferings) {
   const aksLocation = normalizeAzureLocation(resource.region);
   const aksState = aksLocation ? azureAksOfferings.byLocation[aksLocation] : undefined;
   const aksPayload = aksState?.data ?? undefined;
   if (aksLocation) {
    return live({ noun: 'Kubernetes version', location: aksLocation, loading: !!aksState?.loading, loaded: !!aksPayload, problem: problemOf(aksPayload, aksVersionsStatusNotice), loadLabel: 'Load live AKS versions (' + aksLocation + ')', onLoad: refresh => azureAksOfferings.onLoad(aksLocation, refresh), warning: aksVersionPreviewWarning(aksPayload, display),
     columns: [{ key: 'version', label: 'Version' }, { key: 'support', label: 'Support' }],
     rows: ok(aksPayload, (payload: HostAzureAksVersionsPayload) => payload.versions).map(item => ({ value: item.version, badges: item.isPreview ? ['Preview'] : [], cells: { version: item.version, support: [item.isDefault ? 'Default' : '', item.isLts ? 'LTS' : ''].filter(Boolean).join(', ') } })) });
   }
  }
  if (path === 'storage_account_type' && typeName === 'azurerm_managed_disk' && azureDiskOfferings) {
   const diskLocation = normalizeAzureLocation(resource.region);
   const diskState = diskLocation ? azureDiskOfferings.byLocation[diskLocation] : undefined;
   const diskPayload = diskState?.data ?? undefined;
   if (diskLocation) {
    return live({ noun: 'Disk SKU', location: diskLocation, loading: !!diskState?.loading, loaded: !!diskPayload, problem: problemOf(diskPayload, diskSkusStatusNotice), loadLabel: 'Load live disk SKUs (' + diskLocation + ')', onLoad: refresh => azureDiskOfferings.onLoad(diskLocation, refresh), warning: diskSkuRestrictionWarning(diskPayload, display),
     columns: [{ key: 'name', label: 'SKU' }, { key: 'tier', label: 'Tier' }, { key: 'zones', label: 'Zones' }],
     rows: ok(diskPayload, (payload: HostAzureDiskSkusPayload) => payload.skus).map(sku => ({ value: sku.name, restricted: sku.restricted, title: sku.restrictionReason, cells: { name: sku.name, tier: sku.tier, zones: sku.zones.join(', ') } })) });
   }
  }
  if (path === 'instance_type' && isAwsEc2InstanceTypeResource(typeName) && awsInstanceTypeOfferings) {
   const awsRegion = normalizeAwsRegion(resource.region);
   const ec2State = awsRegion ? awsInstanceTypeOfferings.byRegion[awsRegion] : undefined;
   const ec2Payload = ec2State?.data ?? undefined;
   if (awsRegion) {
    return live({ noun: 'Instance type', location: awsRegion, loading: !!ec2State?.loading, loaded: !!ec2Payload, problem: problemOf(ec2Payload, awsInstanceTypesStatusNotice), loadLabel: 'Load live instance types (' + awsRegion + ')', onLoad: refresh => awsInstanceTypeOfferings.onLoad(awsRegion, refresh),
     columns: [{ key: 'name', label: 'Instance type' }, { key: 'family', label: 'Family' }, { key: 'zones', label: 'Availability zones', numeric: true }],
     rows: ok(ec2Payload, (payload: HostAwsInstanceTypesPayload) => payload.instanceTypes).map(item => ({ value: item.name, cells: { name: item.name, family: item.family, zones: item.zones.length ? item.zones.length + ' AZ' + (item.zones.length === 1 ? '' : 's') : undefined } })) });
   }
  }
  if (path === 'version' && typeName === 'aws_eks_cluster' && awsEksOfferings) {
   const awsRegion = normalizeAwsRegion(resource.region);
   const eksState = awsRegion ? awsEksOfferings.byRegion[awsRegion] : undefined;
   const eksPayload = eksState?.data ?? undefined;
   if (awsRegion) {
    return live({ noun: 'Kubernetes version', location: awsRegion, loading: !!eksState?.loading, loaded: !!eksPayload, problem: problemOf(eksPayload, awsEksVersionsStatusNotice), loadLabel: 'Load live EKS versions (' + awsRegion + ')', onLoad: refresh => awsEksOfferings.onLoad(awsRegion, refresh), warning: awsEksVersionSupportWarning(eksPayload, display),
     columns: [{ key: 'version', label: 'Version' }, { key: 'status', label: 'Support' }, { key: 'platform', label: 'Platform version', hideInSummary: true }],
     rows: ok(eksPayload, (payload: HostAwsEksVersionsPayload) => payload.versions).map(v => ({ value: v.version, badges: [v.isDefault ? 'Default' : '', v.status === 'EXTENDED_SUPPORT' ? 'Extended' : ''].filter(Boolean), cells: { version: v.version, status: v.status?.replaceAll('_', ' ').toLowerCase(), platform: v.defaultPlatformVersion } })) });
   }
  }
  if (path === 'machine_type' && isGcpComputeInstanceResource(typeName) && gcpMachineTypeOfferings) {
   const gcpLoc = normalizeGcpLocation(resource.settings.zone || resource.region);
   const mtState = gcpLoc ? gcpMachineTypeOfferings.byLocation[gcpLoc] : undefined;
   const mtPayload = mtState?.data ?? undefined;
   if (gcpLoc) {
    return live({ noun: 'Machine type', location: gcpLoc, loading: !!mtState?.loading, loaded: !!mtPayload, problem: problemOf(mtPayload, gcpMachineTypesStatusNotice), loadLabel: 'Load live machine types (' + gcpLoc + ')', onLoad: refresh => gcpMachineTypeOfferings.onLoad(gcpLoc, refresh),
     columns: [{ key: 'name', label: 'Machine type' }, { key: 'cpu', label: 'vCPU', numeric: true }, { key: 'memory', label: 'Memory', numeric: true }, { key: 'description', label: 'Description', hideInSummary: true }],
     rows: ok(mtPayload, (payload: HostGcpMachineTypesPayload) => payload.machineTypes).map(item => ({ value: item.name, badges: item.isSharedCpu ? ['Shared core'] : [], cells: { name: item.name, cpu: item.guestCpus ? item.guestCpus + ' vCPU' : undefined, memory: item.memoryMb ? +(item.memoryMb / 1024).toFixed(2) + ' GB' : undefined, description: item.description }, sort: { cpu: item.guestCpus, memory: item.memoryMb } })) });
   }
  }
  if (path === 'min_master_version' && typeName === 'google_container_cluster' && gcpGkeOfferings) {
   const gcpLoc = normalizeGcpLocation(resource.settings.location || resource.region);
   const gkeState = gcpLoc ? gcpGkeOfferings.byLocation[gcpLoc] : undefined;
   const gkePayload = gkeState?.data ?? undefined;
   if (gcpLoc) {
    return live({ noun: 'GKE version', location: gcpLoc, loading: !!gkeState?.loading, loaded: !!gkePayload, problem: problemOf(gkePayload, gcpGkeVersionsStatusNotice), loadLabel: 'Load live GKE versions (' + gcpLoc + ')', onLoad: refresh => gcpGkeOfferings.onLoad(gcpLoc, refresh), warning: gcpGkeRapidWarning(gkePayload, display),
     columns: [{ key: 'version', label: 'Version' }, { key: 'channel', label: 'Channel' }],
     rows: ok(gkePayload, (payload: HostGcpGkeVersionsPayload) => payload.versions).map(v => ({ value: v.version, badges: v.isDefault ? ['Default'] : [], cells: { version: v.version, channel: v.channel } })) });
   }
  }
  if ((path === 'sku_name' || path === 'version') && typeName === 'azurerm_postgresql_flexible_server' && azurePostgresOfferings) {
   const pgLoc = normalizeAzureLocation(resource.region);
   const pgState = pgLoc ? azurePostgresOfferings.byLocation[pgLoc] : undefined;
   const pgPayload = pgState?.data ?? undefined;
   if (pgLoc) {
    const common = { location: pgLoc, loading: !!pgState?.loading, loaded: !!pgPayload, problem: problemOf(pgPayload, azurePostgresStatusNotice), loadLabel: 'Load live PostgreSQL SKUs (' + pgLoc + ')', onLoad: (refresh: boolean) => azurePostgresOfferings.onLoad(pgLoc, refresh) };
    return path === 'sku_name'
     ? live({ ...common, noun: 'PostgreSQL SKU', columns: [{ key: 'name', label: 'SKU' }, { key: 'tier', label: 'Tier' }, { key: 'cores', label: 'vCores', numeric: true }, { key: 'memory', label: 'Memory', numeric: true }, { key: 'zones', label: 'Zones', hideInSummary: true }, { key: 'ha', label: 'Zone-redundant HA', hideInSummary: true }],
      rows: ok(pgPayload, (payload: HostAzurePostgresSkusPayload) => payload.skus).map(sku => ({ value: sku.skuName, cells: { name: sku.skuName, tier: sku.tier, cores: sku.vCores ? sku.vCores + ' vCores' : undefined, memory: sku.memoryGb ? sku.memoryGb + ' GB' : undefined, zones: sku.zones.join(', '), ha: sku.zoneRedundantHa ? 'Yes' : 'No' }, sort: { cores: sku.vCores, memory: sku.memoryGb } })) })
     : live({ ...common, noun: 'PostgreSQL version', columns: [{ key: 'version', label: 'Version', numeric: true }],
      rows: ok(pgPayload, (payload: HostAzurePostgresSkusPayload) => payload.versions).map(v => ({ value: v, cells: { version: v } })) });
   }
  }
  if ((path === 'instance_class' || path === 'engine_version') && typeName === 'aws_db_instance' && awsRdsOfferings) {
   const rdsRegion = normalizeAwsRegion(resource.region);
   const rdsEngine = normalizeAwsRdsEngine(resource.settings.engine);
   const rdsState = rdsRegion ? awsRdsOfferings.byKey[awsRdsCacheKey(rdsRegion, rdsEngine)] : undefined;
   const rdsPayload = rdsState?.data ?? undefined;
   if (rdsRegion) {
    const common = { location: rdsRegion, loading: !!rdsState?.loading, loaded: !!rdsPayload, problem: problemOf(rdsPayload, awsRdsStatusNotice), loadLabel: `Load live RDS ${rdsEngine} (${rdsRegion})`, onLoad: (refresh: boolean) => awsRdsOfferings.onLoad(rdsRegion, rdsEngine, refresh) };
    return path === 'instance_class'
     ? live({ ...common, noun: 'Instance class', columns: [{ key: 'name', label: 'Instance class' }, { key: 'multiAz', label: 'Multi-AZ' }],
      rows: ok(rdsPayload, (payload: HostAwsRdsOfferingsPayload) => payload.instanceClasses).map(cls => ({ value: cls.name, cells: { name: cls.name, multiAz: cls.multiAz ? 'Yes' : 'No' } })) })
     : live({ ...common, noun: rdsEngine + ' version', columns: [{ key: 'version', label: 'Version', numeric: true }],
      rows: ok(rdsPayload, (payload: HostAwsRdsOfferingsPayload) => payload.versions).map(v => ({ value: v, cells: { version: v } })) });
   }
  }
  if (path === 'tier' && typeName === 'google_sql_database_instance' && gcpSqlOfferings) {
   const sqlLoc = normalizeGcpLocation(resource.settings.region || resource.region);
   const sqlState = sqlLoc ? gcpSqlOfferings.byLocation[sqlLoc] : undefined;
   const sqlPayload = sqlState?.data ?? undefined;
   if (sqlLoc) {
    return live({ noun: 'Cloud SQL tier', location: sqlLoc, loading: !!sqlState?.loading, loaded: !!sqlPayload, problem: problemOf(sqlPayload, gcpSqlTiersStatusNotice), loadLabel: 'Load live Cloud SQL tiers (' + sqlLoc + ')', onLoad: refresh => gcpSqlOfferings.onLoad(sqlLoc, refresh),
     columns: [{ key: 'name', label: 'Tier' }, { key: 'memory', label: 'Memory', numeric: true }, { key: 'disk', label: 'Disk quota', numeric: true, hideInSummary: true }],
     rows: ok(sqlPayload, (payload: HostGcpSqlTiersPayload) => payload.tiers).map(tier => ({ value: tier.name, cells: { name: tier.name, memory: tier.ramBytes ? +(tier.ramBytes / 1024 ** 3).toFixed(2) + ' GB' : undefined, disk: tier.diskQuotaBytes ? +(tier.diskQuotaBytes / 1024 ** 3).toFixed(0) + ' GB' : undefined }, sort: { memory: tier.ramBytes, disk: tier.diskQuotaBytes } })) });
   }
  }
  if ((path === 'account_replication_type' || path === 'account_tier') && typeName === 'azurerm_storage_account' && azureStorageOfferings) {
   const stLoc = normalizeAzureLocation(resource.region);
   const stState = stLoc ? azureStorageOfferings.byLocation[stLoc] : undefined;
   const stPayload = stState?.data ?? undefined;
   if (stLoc) {
    const replication = path === 'account_replication_type';
    const skus = stPayload?.status === 'ok' ? filterAzureStorageSkus(stPayload.skus, replication ? resource.settings.account_tier : undefined, resource.settings.account_kind, '') : [];
    const byValue = new Map<string, OfferingRow>();
    for (const sku of skus) {
     const value = replication ? sku.replication : sku.tier;
     const previous = byValue.get(value);
     const kinds = new Set([...(String(previous?.cells.kinds ?? '').split(', ').filter(Boolean)), sku.kind]);
     byValue.set(value, { value, restricted: (previous?.restricted ?? true) && sku.restricted, title: sku.restrictionReason, cells: { value, sku: previous?.cells.sku ?? sku.name, kinds: [...kinds].join(', '), zones: previous?.cells.zones || sku.zones.join(', ') } });
    }
    return live({ noun: replication ? 'Replication' : 'Performance tier', location: stLoc, loading: !!stState?.loading, loaded: !!stPayload, problem: problemOf(stPayload, azureStorageSkusStatusNotice), loadLabel: 'Load live Storage SKUs (' + stLoc + ')', onLoad: refresh => azureStorageOfferings.onLoad(stLoc, refresh),
     columns: [{ key: 'value', label: replication ? 'Replication' : 'Tier' }, { key: 'sku', label: 'SKU' }, { key: 'kinds', label: 'Account kinds', hideInSummary: true }, { key: 'zones', label: 'Zones', hideInSummary: true }],
     rows: [...byValue.values()] });
   }
  }
  if (path === 'availability_zone' && AWS_AZ_RESOURCE_TYPES.has(typeName) && awsAzOfferings) {
   const azRegion = normalizeAwsRegion(resource.region);
   const azState = azRegion ? awsAzOfferings.byRegion[azRegion] : undefined;
   const azPayload = azState?.data ?? undefined;
   if (azRegion) {
    return live({ noun: 'Availability zone', location: azRegion, loading: !!azState?.loading, loaded: !!azPayload, problem: problemOf(azPayload, awsAzsStatusNotice), loadLabel: 'Load live AZs (' + azRegion + ')', onLoad: refresh => awsAzOfferings.onLoad(azRegion, refresh), warning: staleRegionWarning,
     columns: [{ key: 'name', label: 'Zone' }, { key: 'id', label: 'Zone ID' }],
     rows: ok(azPayload, (payload: HostAwsAvailabilityZonesPayload) => payload.zones).map(z => ({ value: z.zoneName, cells: { name: z.zoneName, id: z.zoneId } })) });
   }
  }
  if (path === 'zone' && GCP_ZONE_RESOURCE_TYPES.has(typeName) && gcpZoneOfferings) {
   const gzLoc = normalizeGcpLocation(resource.region);
   const gzState = gzLoc ? gcpZoneOfferings.byLocation[gzLoc] : undefined;
   const gzPayload = gzState?.data ?? undefined;
   if (gzLoc) {
    return live({ noun: 'Zone', location: gzLoc, loading: !!gzState?.loading, loaded: !!gzPayload, problem: problemOf(gzPayload, gcpZonesStatusNotice), loadLabel: 'Load live GCP zones (' + gzLoc + ')', onLoad: refresh => gcpZoneOfferings.onLoad(gzLoc, refresh), warning: staleRegionWarning,
     columns: [{ key: 'name', label: 'Zone' }, { key: 'status', label: 'Status' }],
     rows: ok(gzPayload, (payload: HostGcpZonesPayload) => payload.zones).map(z => ({ value: z.name, cells: { name: z.name, status: z.status } })) });
   }
  }
  if (path === 'resource_group_name' && typeName.startsWith('azurerm_') && liveInventoryOfferings) {
   const rgState = liveInventoryOfferings.azureResourceGroups;
   const rgPayload = rgState.data ?? undefined;
   return live({ noun: 'Resource group', loading: rgState.loading, loaded: !!rgPayload, problem: problemOf(rgPayload, azureResourceGroupsNotice), loadLabel: 'Use existing Azure Resource Group', onLoad: refresh => liveInventoryOfferings.onLoadAzureResourceGroups(refresh),
    columns: [{ key: 'name', label: 'Resource group' }, { key: 'location', label: 'Location' }, { key: 'state', label: 'State', hideInSummary: true }],
    rows: ok(rgPayload, (payload: HostAzureResourceGroupsPayload) => payload.groups).map(g => ({ value: g.name, cells: { name: g.name, location: g.location, state: g.state } })) });
  }
  if (path === 'vpc_id' && typeName.startsWith('aws_') && liveInventoryOfferings) {
   const vpcRegion = normalizeAwsRegion(resource.region);
   const vpcState = vpcRegion ? liveInventoryOfferings.awsVpcsByRegion[vpcRegion] : undefined;
   const vpcPayload = vpcState?.data ?? undefined;
   if (vpcRegion) {
    return live({ noun: 'VPC', location: vpcRegion, loading: !!vpcState?.loading, loaded: !!vpcPayload, problem: problemOf(vpcPayload, awsVpcsNotice), loadLabel: 'Use existing AWS VPC (' + vpcRegion + ')', onLoad: refresh => liveInventoryOfferings.onLoadAwsVpcs(vpcRegion, refresh),
     columns: [{ key: 'id', label: 'VPC ID' }, { key: 'name', label: 'Name' }, { key: 'cidr', label: 'CIDR' }, { key: 'state', label: 'State', hideInSummary: true }],
     rows: ok(vpcPayload, (payload: HostAwsVpcsPayload) => payload.vpcs).map(v => ({ value: v.vpcId, badges: v.isDefault ? ['Default'] : [], cells: { id: v.vpcId, name: v.name, cidr: v.cidrBlock, state: v.state } })) });
   }
  }
  if (path === 'network' && typeName.startsWith('google_') && liveInventoryOfferings) {
   const netState = liveInventoryOfferings.gcpNetworks;
   const netPayload = netState.data ?? undefined;
   return live({ noun: 'Network', loading: netState.loading, loaded: !!netPayload, problem: problemOf(netPayload, gcpNetworksNotice), loadLabel: 'Use existing GCP Network', onLoad: refresh => liveInventoryOfferings.onLoadGcpNetworks(refresh),
    columns: [{ key: 'name', label: 'Network' }, { key: 'routing', label: 'Routing mode' }, { key: 'subnets', label: 'Subnets' }],
    rows: ok(netPayload, (payload: HostGcpNetworksPayload) => payload.networks).map(n => ({ value: n.name, cells: { name: n.name, routing: n.routingMode, subnets: n.autoCreateSubnetworks ? 'Auto' : 'Custom' } })) });
  }
  if (staleRegionWarning) {
   return <div key={name} className="vm-size-field-wrap">
    {fieldNode}
    <p className="live-sku-warning" role="status">{staleRegionWarning}</p>
   </div>;
  }
  if (existingCloud && existingCloudKind(resource, definition)) {
   return <div key={name} className="vm-size-field-wrap">
    {fieldNode}
    <ExistingCloudResourcePicker resource={resource} architecture={architecture} target={{kind:'setting',name}} definition={definition} existing={existingCloud}/>
   </div>;
  }
  return fieldNode;
 }

	const poolFields = resource.kind === 'cluster' ? ['Node count', 'VM size'] : [];
	const settings = Object.entries(resource.settings);
	const paths = new Set(settings.map(([name])=>fieldTargetPath(resource,{kind:'setting',name}).join('.')));
	for (const property of properties) {
		if (['name', 'location', 'region'].includes(property.name) || paths.has(property.name)) { continue; }
		const configured = !property.readOnly && extraFieldValue(resource, { kind: 'setting', name: property.name }) !== undefined;
		if (property.required || primaryParameters[typeName]?.includes(property.name) || configured) {
			settings.push([property.name, '']);
			paths.add(property.name);
		}
	}
	for (const property of properties) { if (!property.readOnly && policyKind(typeName,property.name) && !paths.has(property.name)) { settings.push([property.name,'']); paths.add(property.name); } }
	for (const reference of architecture?inheritedReferences(architecture,resource):[]) { if (reference.path.length===1&&!['name','location','region'].includes(reference.path[0])&&!paths.has(reference.path[0])) { settings.push([reference.path[0],'']); paths.add(reference.path[0]); } }
	return (
		<div className="resource-fields">
			{architecture && <IdentityInspector key={'identity-' + resource.id} resource={resource} architecture={architecture} dispatch={dispatch} schemas={liveSchemas}/>}
			{architecture && <AccessGrants key={'access-' + resource.id} resource={resource} architecture={architecture} dispatch={dispatch}/>}
			<div className="resource-primary-name">
				<SchemaField name="Name" value={resource.name} definition={{name:'name',type:'string',description:'The name shown in your cloud account. Terraform uses a separate label to link resources in code.'}} onChange={value => dispatch({ type:'update', id:resource.id, patch:namePatch(resource,value,architecture,!!hasSource) })} {...binding({kind:'name'})}/>
			</div>
			{(() => {
				const ordered = settings.filter(([name]) => !poolFields.includes(name)).sort(([a], [b]) => policyOrder(typeName, a) - policyOrder(typeName, b));
				const tierOf = (name: string): FormTier => primaryParameters[typeName]?.includes(fieldTargetPath(resource, { kind: 'setting', name }).join('.')) ? 'essential' : classifyFieldTier(fieldDefinition(resource, { kind: 'setting', name }, liveSchemas));
				const defOf = (name: string) => fieldDefinition(resource, { kind: 'setting', name }, liveSchemas);
				const connections = ordered.filter(([name]) => isConnectionField(defOf(name)));
				const grouped = groupFieldsByTier(ordered.filter(([name]) => !isConnectionField(defOf(name))).map(([name, value]) => ({ tier: tierOf(name), value: { name, value } })));
				const pool = settings.filter(([name]) => poolFields.includes(name));
				const hasAny = ordered.length > 0 || pool.length > 0;
				const progress = requiredProgress(ordered.map(([name, value]) => ({ required: defOf(name)?.required, value, satisfied: settingBound(resource, name) })));
				const sectionState = (entries: readonly (readonly [string, string])[]) => ({ hasErrors: entries.some(([name, value]) => !settingBound(resource, name) && fieldIssue(value, defOf(name)) != null), hasConfigured: entries.some(([name, value]) => value.trim().length > 0 || settingBound(resource, name)) });
				const requiredBlocks = additionalBlocks(resource, liveSchemas).filter(definition => definition.required && !resource.blocks.some(block => block.type === definition.type));
				const scrollToBlocks = () => document.querySelector('.nested-blocks')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
				return <>
				<details className="form-section" open>
					<summary>Basics{progress.total > 0 && <button type="button" className={'required-progress' + (progress.done === progress.total ? ' is-complete' : '')} aria-label={progress.done === progress.total ? 'All required fields are filled' : 'Go to the next required field (' + progress.done + ' of ' + progress.total + ' filled)'} disabled={progress.done === progress.total} onClick={event => {
							event.preventDefault();
							const control = Array.from(event.currentTarget.closest('.resource-fields')!.querySelectorAll<HTMLInputElement>('[aria-required="true"]')).find(input => !input.value.trim());
							if (control) {
								for (let parent = control.parentElement; parent; parent = parent.parentElement) {
									if (parent instanceof HTMLDetailsElement) { parent.open = true; }
								}
								control.focus();
							}
						}}><span className="required-progress-track" aria-hidden="true"><span style={{ width: Math.round(progress.done / progress.total * 100) + '%' }}/></span>{progress.done === progress.total ? 'Required done' : 'Required ' + progress.done + '/' + progress.total}</button>}</summary>
					<div className="form-section-body">
						{(regionField || (resource.provider === 'gcp' && GCP_ZONE_RESOURCE_TYPES.has(typeName)))&&<SchemaField name={'Region'} value={listedRegion(currentRegion, regionOptions)} definition={{name:'region',type:'string',description:'Cloud region for this resource.',options:regionOptions}} onChange={value => {
							dispatch({ type: 'update', id: resource.id, patch: regionPatch(resource.settings, regionField, value) });
							const next = normalizeAzureLocation(value);
							if (!sizeBound && vmOfferingState && azureVmOfferings && next && next !== vmLocation && !azureVmOfferings.byLocation[next]) {
								requestedVmSizes.current.add(next);
								azureVmOfferings.onLoad(next);
							}
						}} {...(regionField ? binding({kind:'region'}) : {})}/>}
						{!hasAny && resource.kind !== 'module' && <p className="field-help" role="status">{catalogueLoaded ? 'You can edit other arguments in the Terraform tab. Studio keeps them when you save.' : 'Loading provider fields…'}</p>}
						{grouped.essential.map(({ name, value }) => field(name, value))}
						{pool.length > 0 && <details className="nested-block" open>
							<summary>Default Node Pool<span>{pool.length} fields</span></summary>
							<div className="nested-block-body">{pool.map(([name, value]) => field(name, value))}</div>
						</details>}
						{requiredBlocks.map(definition => <div key={definition.type} className="required-block-callout" role="note">
							<span className="required-block-dot" aria-hidden="true"/>
							<span className="required-block-text"><strong>{fieldLabel(definition.type)}</strong> is required before Terraform can plan this resource.</span>
							<button type="button" className="required-block-action" onClick={scrollToBlocks}>Add {fieldLabel(definition.type)}</button>
						</div>)}
					</div>
				</details>
				{(architecture || connections.length > 0) && <details className="form-section" open={!!resource.parentId || sectionOpenState('recommended', sectionState(connections))}>
					<summary>Connections &amp; references<span className="schema-type">{connections.length}</span></summary>
					<div className="form-section-body">
					{architecture&&<><label>Inheritance container<select aria-label="Parent infrastructure container" value={resource.parentId??''} onChange={event=>dispatch({type:'placeResource',id:resource.id,parentId:event.target.value||undefined,mode:'visual'})}><option value="">Canvas · no inheritance</option>{architecture.resources.filter(item=>item.id!==resource.id&&isResourceContainer(item)).map(parent=>{const placement=resourcePlacement(architecture,resource,parent.id);return <option key={parent.id} value={parent.id} disabled={!placement.ok||placement.parentId!==parent.id}>{parent.name} · {resourceDefinition(parent).label}{!placement.ok?' — incompatible':''}</option>;})}</select></label><p className="field-help">Inherited settings come from this parent. References below control attachments.</p></>}
						{connections.map(([name, value]) => field(name, value))}</div>
				</details>}
				{grouped.recommended.length > 0 && <details className="form-section" open={sectionOpenState('recommended', sectionState(grouped.recommended.map(entry => [entry.name, entry.value] as const)))}>
					<summary>Recommended Configuration<span className="schema-type">{grouped.recommended.length}</span></summary>
					<div className="form-section-body">{grouped.recommended.map(({ name, value }) => field(name, value))}</div>
				</details>}
				{grouped.advanced.length > 0 && <details className="form-section" open={sectionOpenState('advanced', sectionState(grouped.advanced.map(entry => [entry.name, entry.value] as const)))}>
					<summary>Advanced Configuration<span className="schema-type">{grouped.advanced.length}</span></summary>
					<div className="form-section-body">{grouped.advanced.map(({ name, value }) => field(name, value))}</div>
				</details>}
				</>;
			})()}
			{resource.kind === 'module' && moduleInspection && (
				<details className="form-section module-inspection-section" open>
					<summary>Child module interface<span className="schema-type">{moduleInspection.inspection ? moduleInspection.inspection.status : 'Rust Stage 7'}</span></summary>
					<div className="form-section-body">
						<div className="module-inspect-actions">
							<button type="button" className="quiet-button" disabled={moduleInspection.loading} onClick={moduleInspection.onInspect}>
								{moduleInspection.loading ? 'Inspecting module…' : moduleInspection.inspection ? 'Refresh module inspection' : 'Inspect child module'}
							</button>
						</div>
						{moduleInspection.error && <p className="field-help module-inspect-error">{moduleInspection.error}</p>}
						{moduleInspection.inspection && (
							<div className="module-inspect-details">
								<p className="field-help"><code>{moduleInspection.inspection.sourceKind}</code> · <code>{moduleInspection.inspection.source}</code></p>
								{moduleInspection.inspection.variables.length > 0 && (
									<div className="module-inspect-group">
										<strong>Inputs ({moduleInspection.inspection.variables.length})</strong>
										<ul>
											{moduleInspection.inspection.variables.map(item => (
												<li key={item.name}>
													<code>{item.name}</code>
													{item.typeExpr && <small>{item.typeExpr}</small>}
													{item.required && <em>required</em>}
													{item.sensitive && <em>sensitive</em>}
												</li>
											))}
										</ul>
									</div>
								)}
								{moduleInspection.inspection.outputs.length > 0 && (
									<div className="module-inspect-group">
										<strong>Outputs ({moduleInspection.inspection.outputs.length})</strong>
										<ul>
											{moduleInspection.inspection.outputs.map(item => (
												<li key={item.name}>
													<code>{item.name}</code>
													{item.sensitive && <em>sensitive</em>}
												</li>
											))}
										</ul>
									</div>
								)}
								{moduleInspection.inspection.childModules.length > 0 && (
									<div className="module-inspect-group">
										<strong>Nested child modules ({moduleInspection.inspection.childModules.length})</strong>
										<ul>
											{moduleInspection.inspection.childModules.map(child => (
												<li key={child.name}><code>{child.name}</code><small>{child.source}</small></li>
											))}
										</ul>
									</div>
								)}
							</div>
						)}
					</div>
				</details>
			)}
			<NestedBlocks existingCloud={existingCloud} onAddChildResource={onAddChildResource} onConvertInlineSubnets={onConvertInlineSubnets} onConvertInlineNsgRules={onConvertInlineNsgRules} onConvertInlineRoutes={onConvertInlineRoutes} onConvertInlineAwsSgRules={onConvertInlineAwsSgRules} azureVmImageOfferings={azureVmImageOfferings} gcpSqlOfferings={gcpSqlOfferings} blocks={resource.blocks} definitions={additionalBlocks(resource, liveSchemas)} scope="resource" resource={resource} architecture={architecture} dispatch={dispatch} onManageVariables={onManageVariables} onRevealResource={onRevealResource} liveSchemas={liveSchemas} onConfigureTerraform={onConfigureTerraform}
				onChange={blocks => dispatch({ type: 'update', id: resource.id, patch: { blocks } })} />
			{architecture && resource.kind !== 'module' && <ResourceLinks key={'links-' + resource.id} resource={resource} architecture={architecture} onReveal={onRevealResource} onCreateAssociation={onCreateAssociation} />}
			{architecture && <ResourceOutputs key={'outputs-' + resource.id} resource={resource} architecture={architecture} dispatch={dispatch} liveSchemas={liveSchemas} moduleOutputs={moduleInspection?.inspection?.outputs} />}
			<MetaArguments key={resource.id} resource={resource} architecture={architecture} dispatch={dispatch} providerConfigs={providerConfigs} onConfigureTerraform={onConfigureTerraform} fieldNames={[...new Set([...properties.map(field => field.name), ...resource.blocks.map(block => block.type)])].filter(name => !['name', 'id'].includes(name))} />
			{(resource.catalogue || liveSchema) && <details className="form-section advanced-properties"><summary>Advanced properties<span className="schema-type">{liveSchema ? liveSchema.providerSource + ' ' + liveSchema.providerVersion : 'Optional additions'}</span></summary><div className="form-section-body"><p className="field-help">{liveSchema ? 'Add optional arguments from the imported Rust provider schema. Check its version against your architecture lock file. Required arguments stay in Main Parameters.' : 'Add optional arguments from the bundled catalogue. Required arguments stay in Main Parameters.'}</p><label className="add-provider-property">Add property<select aria-label="Add provider property" value="" onChange={event=>{const field=properties.find(field=>field.name===event.target.value);if(field) {dispatch({type:'update',id:resource.id,patch:{settings:{...resource.settings,[field.name]:field.default===undefined?'':typeof field.default==='string'?field.default:JSON.stringify(field.default)}}});}}}><option value="">Choose an optional property…</option>{properties.filter(field=>!field.required&&!['name','location','region'].includes(field.name)&&!paths.has(field.name)).map(field=><option key={field.name} value={field.name} title={field.description}>{fieldLabel(field.name)} ({field.name})</option>)}</select></label></div></details>}
   <p className="form-coverage">{liveSchema ? (liveSchema.selection?.lockedVersionVerified ? "Architecture lock matched · " : "Imported schema · ") + liveSchema.providerSource + " " + liveSchema.providerVersion : formEvidence?.schemaCapture ? "Captured provider schema · " + formEvidence.schemaCapture.provider + " " + formEvidence.schemaCapture.version + ". Compare this version with your architecture lock. Local shape checks do not replace provider validation." : "Schema details unavailable for this resource."}</p>
			{onConfigureTerraform && <details className="form-section additional-configuration" open={additional.length > 0}>
				<summary>Additional configuration{additional.length > 0 && <span className="schema-type">Configured in Terraform</span>}</summary>
				<div className="form-section-body">
					<p className="field-help">Use the resource Terraform editor for expressions and dynamic blocks. Apply updates this form and uses the same Undo history.</p>
					{additional.map((item, index) => <div className="additional-config-item" key={item.path + ':' + index}>
						<strong>{item.path}</strong>
						<p className="field-help">{item.description}</p>
						{item.preview && <details><summary>Show HCL</summary><pre><code>{item.preview}</code></pre></details>}
						<button type="button" className="code-action" onClick={() => onConfigureTerraform(item.query)}><Code2 size={14} aria-hidden="true" />Configure in Terraform</button>
					</div>)}
					{additional.length === 0 && <button type="button" className="code-action" onClick={() => onConfigureTerraform()}><Code2 size={14} aria-hidden="true" />Configure in Terraform</button>}
					<p className="field-help">Save opens the guarded file review. Provider validation is shown when available.</p>
					{formEvidence?.url && <a href={liveSchema?.docsUrl || formEvidence.url} target="_blank" rel="noreferrer">Provider documentation for this resource</a>}
					{formEvidence?.exampleHcl && <details className="provider-example"><summary>Provider documentation example</summary><p className="field-help">Captured from the recorded provider documentation and parsed locally. This example has not been executed or adapted to your resource; its compatibility with the selected schema has not been established.</p><pre>{formEvidence.exampleHcl}</pre></details>}
				</div>
			</details>}
			<details className="form-section">
				<summary>Terraform &amp; source<span className="schema-type">{resourceDefinition(resource).type}</span></summary>
				<div className="form-section-body">
					<label>Project Terraform file
						<div className="source-file-row">
							<input readOnly value={(resource.sourceFile ?? 'main.tf') + (resource.sourceLine ? ':' + resource.sourceLine : '')} />
							{hasSource && onOpenSource && <button type="button" className="quiet-button source-file-open" title={'Open ' + (resource.sourceFile ?? 'main.tf') + ' in Code OSS editor'} onClick={onOpenSource}>Open</button>}
						</div>
					</label>
					<details className="form-section form-subsection-advanced">
						<summary>Terraform label in code</summary>
						<div className="form-section-body">
							<TerraformIdentifierField resource={resource} architecture={architecture} dispatch={dispatch} sourceBacked={!!hasSource} onOpenSource={onOpenSource} />
						</div>
					</details>
					<details className="field-change-guide"><summary>Before changing existing infrastructure</summary><p>Provider rules and the current state determine whether a change updates, restarts or replaces a resource. Review a Terraform plan before applying. The diagram does not evaluate replacement impact.</p><a href="https://developer.hashicorp.com/terraform/cli/commands/plan" target="_blank" rel="noreferrer">Understand Terraform plans</a></details>
				</div>
			</details>
   {!liveSchema && formEvidence && <details className="form-coverage form-coverage-gaps"><summary>{formEvidence.unmappedArgumentNames.length || !formEvidence.argumentSectionRecognized ? 'Documentation differences from captured schema' : 'Documentation source and version'}</summary><p>{formEvidence.matchesDeclaredVersionTag ? 'Documentation matches the declared catalogue version.' : 'Documentation version applicability is unverified. Import the matching provider schema before relying on these fields.'}</p>{formEvidence.url && <a href={formEvidence.url} target="_blank" rel="noreferrer">Open recorded provider documentation</a>}{formEvidence.unmappedArgumentNames.length > 0 && <ul>{formEvidence.unmappedArgumentNames.map(name => <li key={name}><code>{name}</code> · absent from this captured provider schema</li>)}</ul>}</details>}
   {liveSchema?.coverage && (coverageGaps.length === 0
    ? <p className="form-coverage">No reported editable paths need a code-only editor · {liveSchema.coverage.paths} schema paths{liveSchema.coverage.readOnly ? ', ' + liveSchema.coverage.readOnly + ' read-only outputs' : ''}.</p>
    : <details className="form-coverage form-coverage-gaps"><summary>Schema details unavailable for {coverageGaps.length} {coverageGaps.length === 1 ? 'path' : 'paths'}</summary><p>Import the matching provider schema to establish the field types and nesting. These paths are not verified as code-only configuration.</p><ul>{coverageGaps.map(gap => <li key={gap.path}><code>{gap.path}</code> {gap.reason}</li>)}</ul></details>)}
			<details className="form-section">
				<summary>Presentation</summary>
				<div className="form-section-body">
					<ResourceIconPicker resource={resource} dispatch={dispatch}/>
					<label>Canvas label (optional)<input value={resource.label ?? ''} placeholder={resource.name} onChange={event => dispatch({ type: 'update', id: resource.id, patch: { label: event.target.value } })} /></label>
					{!isResourceContainer(resource)&&<label>Icon size<input aria-label="Resource icon size" type="number" min={24} max={160} step={4} disabled={resource.canvasLocked} value={resource.iconSize ?? 48} onChange={event => { const iconSize = Number(event.target.value); if (iconSize >= 24 && iconSize <= 160) { dispatch({ type: 'resizeResource', id: resource.id, position: resource.positions.visual, iconSize }); } }}/></label>}
				</div>
			</details>
		</div>
	);
}

function NestedBlocks({ blocks, definitions, scope, onChange, resource, architecture, dispatch, onManageVariables, onRevealResource, liveSchemas, onConfigureTerraform, parentBlockId, onAddChildResource, onConvertInlineSubnets, onConvertInlineNsgRules, onConvertInlineRoutes, onConvertInlineAwsSgRules, azureVmImageOfferings, gcpSqlOfferings, existingCloud }: {
	existingCloud?: ExistingCloudProps;
	onAddChildResource?: (type: string, parentId: string, options?: AddChildResourceOptions) => void;
	onConvertInlineSubnets?: (parentId: string, conversions: InlineSubnetConversion[]) => void;
	onConvertInlineNsgRules?: (nsgId: string, conversions: InlineNsgRuleConversion[]) => void;
	onConvertInlineRoutes?: (routeTableId: string, conversions: InlineRouteConversion[]) => void;
	onConvertInlineAwsSgRules?: (sgId: string, conversions: InlineAwsSgRuleConversion[]) => void;
	azureVmImageOfferings?: AzureVmImageOfferingsProps;
	gcpSqlOfferings?: GcpSqlOfferingsProps;
	blocks: ResourceBlock[];
	definitions: BlockDefinition[];
	scope: string;
	onChange: (blocks: ResourceBlock[]) => void;
	resource: Resource;
	architecture?: Architecture;
	dispatch: Dispatch<Action>;
	onManageVariables?: () => void;
	onRevealResource?: (id:string)=>void;
	liveSchemas?: LiveSchemaMap;
	parentBlockId?: string;
	onConfigureTerraform?: (query?:string)=>void;
}) {
	const [blockFilter, setBlockFilter] = useState('');
	const [plannerPrefix, setPlannerPrefix] = useState<number>(24);
	const [manualOpen, setManualOpen] = useState(false);
	const [manualName, setManualName] = useState('');
	const [manualMode, setManualMode] = useState<'cidr' | 'variable'>('cidr');
	const [manualCidr, setManualCidr] = useState('');
	const [manualVariableId, setManualVariableId] = useState('');
	const [attachSubnetId, setAttachSubnetId] = useState('');
	const [delegationService, setDelegationService] = useState<string>(AZURE_SUBNET_DELEGATIONS[0].serviceName);
	// Child resources (azurerm_subnet / aws_subnet / google_compute_subnetwork inside a network) are managed from an expandable section.
	const separate = parentBlockId ? undefined : separateChildResources(resource, architecture);
	const available = definitions.filter(definition => blocks.filter(block => block.type === definition.type).length < definition.max && definition.type !== separate?.blockType);
	const inlineCount = separate?.blockType ? blocks.filter(block => block.type === separate.blockType).length : 0;
	const addressPlan = separate && architecture ? networkAddressPlan(architecture, resource, plannerPrefix) : undefined;
	const inlineConversions = separate && inlineCount > 0 ? inlineSubnetsToConvert(resource) : [];
	const isAzureNsg = !parentBlockId && resourceDefinition(resource).type === 'azurerm_network_security_group';
	const inlineNsgRules = isAzureNsg ? inlineNsgRulesToConvert(resource) : [];
	const nextInboundPriority = isAzureNsg && architecture ? nextNsgRulePriority(architecture, resource, 'Inbound') : undefined;
	const nextOutboundPriority = isAzureNsg && architecture ? nextNsgRulePriority(architecture, resource, 'Outbound') : undefined;
	const inlineRoutes = !parentBlockId ? inlineRoutesToConvert(resource) : [];
	const inlineAwsSgRules = !parentBlockId ? inlineAwsSgRulesToConvert(resource) : [];
	const isAzureSubnet = !parentBlockId && resourceDefinition(resource).type === 'azurerm_subnet';
	const hasDelegation = isAzureSubnet && blocks.some(block => block.type === 'delegation');
	const isAzureVm = !parentBlockId && isAzureVmType(resourceDefinition(resource).type);
	const vmImageLocation = isAzureVm ? normalizeAzureLocation(resource.settings.location || resource.region) : '';
	const vmImageState = vmImageLocation && azureVmImageOfferings ? azureVmImageOfferings.byLocation[vmImageLocation] : undefined;
	const vmImagePayload = vmImageState?.data ?? undefined;
	const isGcpSql = !parentBlockId && resourceDefinition(resource).type === 'google_sql_database_instance';
	const gcpSqlLocation = isGcpSql ? normalizeGcpLocation(resource.settings.region || resource.region) : '';
	const gcpSqlState = gcpSqlLocation && gcpSqlOfferings ? gcpSqlOfferings.byLocation[gcpSqlLocation] : undefined;
	const gcpSqlPayload = gcpSqlState?.data ?? undefined;
	const multiAz2 = separate && architecture ? planMultiAzSubnets(architecture, resource, 2, plannerPrefix) : [];
	const multiAz3 = separate && architecture ? planMultiAzSubnets(architecture, resource, 3, plannerPrefix) : [];
	const variables = architecture?.variables ?? [];
	const manualCidrTrimmed = manualCidr.trim();
	const manualV4 = manualCidrTrimmed ? ipv4Range(manualCidrTrimmed) : undefined;
	const manualV6 = manualCidrTrimmed && !manualV4 ? ipv6Range(manualCidrTrimmed) : undefined;
	const manualCidrValid = !manualCidrTrimmed || (!!manualV4 && manualV4.aligned) || (!!manualV6 && manualV6.aligned);
	const selectedVariableId = manualVariableId || variables[0]?.id || '';
	const selectedAttachId = attachSubnetId || separate?.attachable[0]?.id || '';
	return (
		<div className="nested-blocks">
			{isAzureVm && azureVmImageOfferings && vmImageLocation && <details className="form-section separate-child-section">
				<summary>VM image presets<span className="schema-type">{vmImagePayload?.status === 'ok' ? vmImagePayload.images.length + ' live' : 'Optional'}</span></summary>
				<div className="form-section-body">
					<div className="live-sku-bar">
						<button type="button" className="quiet-button" disabled={!!vmImageState?.loading} onClick={() => azureVmImageOfferings.onLoad(vmImageLocation, !!vmImagePayload)}>
							{vmImageState?.loading ? 'Loading VM images…' : vmImagePayload ? 'Refresh VM images (' + vmImageLocation + ')' : 'Load live VM images (' + vmImageLocation + ')'}
						</button>
					</div>
					{vmImagePayload && <p className="field-help">{vmImagesStatusNotice(vmImagePayload)}</p>}
					{vmImagePayload?.status === 'ok' && vmImagePayload.images.length > 0 && (
						<ul className="live-sku-list" aria-label={'Azure VM images in ' + vmImageLocation}>
							{vmImagePayload.images.map(image => (
								<li key={image.publisher + ':' + image.offer + ':' + image.sku}>
									<button type="button" className="live-sku-item" onClick={() => onChange(applyVmImageToBlocks(blocks, image, crypto.randomUUID()))}>
										<span className="live-sku-name">{image.alias || image.sku}</span>
										<span className="live-sku-specs">{image.publisher} · {image.offer}</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			</details>}
			{isGcpSql && gcpSqlOfferings && gcpSqlLocation && <details className="form-section separate-child-section">
				<summary>Cloud SQL tier presets<span className="schema-type">{gcpSqlPayload?.status === 'ok' ? gcpSqlPayload.tiers.length + ' live' : 'Optional'}</span></summary>
				<div className="form-section-body">
					<div className="live-sku-bar">
						<button type="button" className="quiet-button" disabled={!!gcpSqlState?.loading} onClick={() => gcpSqlOfferings.onLoad(gcpSqlLocation, !!gcpSqlPayload)}>
							{gcpSqlState?.loading ? 'Loading Cloud SQL tiers…' : gcpSqlPayload ? 'Refresh Cloud SQL tiers (' + gcpSqlLocation + ')' : 'Load live Cloud SQL tiers (' + gcpSqlLocation + ')'}
						</button>
					</div>
					{gcpSqlPayload && <p className="field-help">{gcpSqlTiersStatusNotice(gcpSqlPayload)}</p>}
					{gcpSqlPayload?.status === 'ok' && gcpSqlPayload.tiers.length > 0 && (
						<ul className="live-sku-list" aria-label={'GCP Cloud SQL tiers in ' + gcpSqlLocation}>
							{gcpSqlPayload.tiers.slice(0, 60).map(tier => (
								<li key={tier.name}>
									<button type="button" className="live-sku-item" onClick={() => onChange(applyGcpSqlTierToBlocks(blocks, tier.name, crypto.randomUUID()))}>
										<span className="live-sku-name">{tier.name}</span>
										{formatGcpSqlTierSpecs(tier) && <span className="live-sku-specs">{formatGcpSqlTierSpecs(tier)}</span>}
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			</details>}
			{isAzureSubnet && !hasDelegation && <details className="form-section separate-child-section">
				<summary>Service delegation<span className="schema-type">Optional</span></summary>
				<div className="form-section-body">
					<p className="field-help">Delegate this subnet to an Azure PaaS service. Azure allows at most one delegation per subnet.</p>
					<div className="subnet-manual-row">
						<select aria-label="Azure service delegation preset" value={delegationService} onChange={event => setDelegationService(event.target.value)}>
							{AZURE_SUBNET_DELEGATIONS.map(rule => (
								<option key={rule.serviceName} value={rule.serviceName}>{rule.label} (min /{rule.minPrefix})</option>
							))}
						</select>
						<button type="button" className="code-action" onClick={() => { const rule = AZURE_SUBNET_DELEGATIONS.find(r => r.serviceName === delegationService); if (rule) { onChange([...blocks, buildDelegationBlock(rule, crypto.randomUUID())]); } }}>Add</button>
					</div>
				</div>
			</details>}
			{onConvertInlineAwsSgRules && inlineAwsSgRules.length > 0 && <details className="form-section separate-child-section" open>
				<summary>Security group rules<span className="schema-type">{inlineAwsSgRules.length} inline</span></summary>
				<div className="form-section-body">
					<p className="field-help">This AWS security group defines {inlineAwsSgRules.length} inline ingress/egress block{inlineAwsSgRules.length === 1 ? '' : 's'}. Convert them to separate <code>aws_vpc_security_group_*_rule</code> resources to avoid Terraform overwrite conflicts.</p>
					<div className="separate-child-actions">
						<button type="button" className="code-action" onClick={() => onConvertInlineAwsSgRules(resource.id, inlineAwsSgRules)}>Convert {inlineAwsSgRules.length} inline rule{inlineAwsSgRules.length === 1 ? '' : 's'} to separate resources</button>
					</div>
				</div>
			</details>}
			{isAzureNsg && (nextInboundPriority !== undefined || inlineNsgRules.length > 0) && <details className="form-section separate-child-section" open>
				<summary>Security rules<span className="schema-type">{inlineNsgRules.length ? inlineNsgRules.length + ' inline' : 'Priority helper'}</span></summary>
				<div className="form-section-body">
					{(nextInboundPriority !== undefined || nextOutboundPriority !== undefined) && (
						<p className="field-help">Next free priority: {nextInboundPriority !== undefined ? 'Inbound ' + nextInboundPriority : ''}{nextInboundPriority !== undefined && nextOutboundPriority !== undefined ? ' · ' : ''}{nextOutboundPriority !== undefined ? 'Outbound ' + nextOutboundPriority : ''}. Use either inline rules or separate <code>azurerm_network_security_rule</code> resources, not both.</p>
					)}
					{onConvertInlineNsgRules && inlineNsgRules.length > 0 && (
						<div className="separate-child-actions">
							<button type="button" className="code-action" onClick={() => onConvertInlineNsgRules(resource.id, inlineNsgRules)}>Convert {inlineNsgRules.length} inline rule{inlineNsgRules.length === 1 ? '' : 's'} to separate resources</button>
						</div>
					)}
				</div>
			</details>}
			{onConvertInlineRoutes && inlineRoutes.length > 0 && <details className="form-section separate-child-section" open>
				<summary>Routes<span className="schema-type">{inlineRoutes.length} inline</span></summary>
				<div className="form-section-body">
					<p className="field-help">This route table defines {inlineRoutes.length} inline route block{inlineRoutes.length === 1 ? '' : 's'}. Convert them to separate <code>{inlineRoutes[0].targetType}</code> resources so rules can be managed independently without overwriting each other.</p>
					<div className="separate-child-actions">
						<button type="button" className="code-action" onClick={() => onConvertInlineRoutes(resource.id, inlineRoutes)}>Convert {inlineRoutes.length} inline route{inlineRoutes.length === 1 ? '' : 's'} to separate resources</button>
					</div>
				</div>
			</details>}
			{separate && <details className="form-section separate-child-section" open>
				<summary>
					{separate.label}s
					<span className="schema-type">{separate.children.length} {separate.children.length === 1 ? separate.label.toLowerCase() : separate.label.toLowerCase() + 's'}{inlineCount > 0 ? ' · ' + inlineCount + ' inline' : ''}</span>
				</summary>
				<div className="form-section-body">
					{separate.children.length === 0 && inlineCount === 0 && (
						<p className="field-help">Add {separate.label.toLowerCase()}s as separate <code>{separate.childType}</code> resources inside this network, each with its own range or variable binding.</p>
					)}
					{inlineCount > 0 && (
						<p className="field-help">This network has {inlineCount} inline {separate.blockType} block{inlineCount === 1 ? '' : 's'}. Convert or remove inline blocks before adding separate <code>{separate.childType}</code> resources so Terraform does not overwrite them.</p>
					)}
					{separate.children.length > 0 && (
						<ul className="separate-child-list" aria-label={separate.label + 's in this network'}>
							{separate.children.map(child => {
								const items = addressRanges(child, architecture).filter(item => item.value);
								const rangeBinding = child.fieldBindings?.[bindingKey({ kind: 'setting', name: separate.rangeField })];
								const boundVar = rangeBinding ? variables.find(v => v.id === rangeBinding.variableId) : undefined;
								const rangeLabel = items.length
									? items.map(item => item.range ? item.value + ' · ' + usableHostCount(item.range.prefix, child.provider) + ' usable' : item.value).join(', ')
									: boundVar ? 'var.' + boundVar.name : 'no range';
								return (
									<li key={child.id} className="separate-child-row">
										<button type="button" className="separate-child-link" title={resourceDefinition(child).type + '.' + terraformIdentifier(child)} onClick={() => onRevealResource?.(child.id)}>{child.name || terraformIdentifier(child)}</button>
										<span className="separate-child-cidr">{rangeLabel}</span>
									</li>
								);
							})}
						</ul>
					)}
					{addressPlan && addressPlan.spaces.length > 0 && (
						<div className="address-planner">
							<div className="address-planner-header">
								<span className="address-planner-title">Address planner</span>
								<div className="address-planner-sizes" role="group" aria-label="New subnet size">
									{[24, 26, 27, 28].map(size => (
										<button key={size} type="button" className={'address-planner-size' + (plannerPrefix === size ? ' is-active' : '')} aria-pressed={plannerPrefix === size} onClick={() => setPlannerPrefix(size)}>/{size}</button>
									))}
								</div>
							</div>
							{addressPlan.spaces.map(space => (
								<div key={space.cidr} className="address-planner-space">
									<div className="address-planner-space-meta">
										<code>{space.cidr}</code>
										<span className="faint">{formatUtilizationLabel(space.usedAddresses, space.utilizationPercent)}</span>
									</div>
									<div className="address-planner-bar" role="group" aria-label={'Address usage for ' + space.cidr}>
										{space.segments.map((seg, index) => (
											seg.kind === 'used' && seg.resourceId
												? <button key={space.cidr + ':' + index} type="button" className="address-planner-seg is-used" style={{ flexGrow: Math.max(0.03, seg.fraction) }} title={(seg.resourceName ?? 'Subnet') + ' · ' + seg.label + ' (' + seg.usableHosts + ' usable)'} aria-label={'Reveal subnet ' + (seg.resourceName ?? '') + ' ' + seg.label} onClick={() => onRevealResource?.(seg.resourceId!)} />
												: <span key={space.cidr + ':' + index} className="address-planner-seg is-free" style={{ flexGrow: Math.max(0.03, seg.fraction) }} title={'Free · ' + seg.label + ' (' + seg.usableHosts + ' usable)'} />
										))}
									</div>
								</div>
							))}
							{onAddChildResource && inlineCount === 0 && addressPlan.freeBlocks.length > 0 && (
								<div className="address-planner-chips" role="group" aria-label={'Free /' + plannerPrefix + ' blocks'}>
									{addressPlan.freeBlocks.map(block => (
										<button key={block.cidr} type="button" className="address-planner-chip" title={'Create ' + separate.label.toLowerCase() + ' with ' + block.cidr + ' (' + block.usableHosts + ' usable addresses)'} onClick={() => onAddChildResource(separate.childType, resource.id, { cidr: block.cidr })}>
											+ {block.cidr} <span className="faint">({block.usableHosts})</span>
										</button>
									))}
								</div>
							)}
						</div>
					)}
					<div className="separate-child-actions">
						{onAddChildResource && inlineCount === 0 && (
							<>
								<button type="button" className="code-action" onClick={() => onAddChildResource(separate.childType, resource.id)}>+ Add {separate.label.toLowerCase()}</button>
								{multiAz2.length === 2 && <button type="button" className="quiet-button" title={'Create 2 /' + plannerPrefix + ' subnets across zones'} onClick={() => { for (const item of multiAz2) { onAddChildResource(separate.childType, resource.id, { cidr: item.cidr, name: item.name, availabilityZone: item.availabilityZone }); } }}>+ 2 zones</button>}
								{multiAz3.length === 3 && <button type="button" className="quiet-button" title={'Create 3 /' + plannerPrefix + ' subnets across zones'} onClick={() => { for (const item of multiAz3) { onAddChildResource(separate.childType, resource.id, { cidr: item.cidr, name: item.name, availabilityZone: item.availabilityZone }); } }}>+ 3 zones</button>}
								<button type="button" className="quiet-button" aria-expanded={manualOpen} onClick={() => setManualOpen(open => !open)}>{manualOpen ? 'Close custom' : 'Custom / Variable…'}</button>
							</>
						)}
						{onConvertInlineSubnets && inlineConversions.length > 0 && <button type="button" className="code-action" onClick={() => onConvertInlineSubnets(resource.id, inlineConversions)}>Convert {inlineConversions.length} inline {separate.blockType}{inlineConversions.length === 1 ? '' : 's'} to separate resources</button>}
						{separate.children.length > 0 && inlineCount > 0 && <button type="button" className="code-action" onClick={() => onChange(blocks.filter(block => block.type !== separate.blockType))}>Remove {inlineCount} inline {separate.blockType} block{inlineCount === 1 ? '' : 's'}</button>}
					</div>
					{manualOpen && onAddChildResource && inlineCount === 0 && (
						<div className="subnet-manual-form">
							<div className="subnet-manual-row">
								<input type="text" aria-label="Custom subnet name" placeholder="Name (optional, e.g. app-subnet)" value={manualName} onChange={event => setManualName(event.target.value)} />
							</div>
							<div className="subnet-manual-mode" role="group" aria-label="Subnet range source">
								<button type="button" className={'address-planner-size' + (manualMode === 'cidr' ? ' is-active' : '')} aria-pressed={manualMode === 'cidr'} onClick={() => setManualMode('cidr')}>Manual CIDR</button>
								<button type="button" className={'address-planner-size' + (manualMode === 'variable' ? ' is-active' : '')} aria-pressed={manualMode === 'variable'} onClick={() => setManualMode('variable')}>Use variable</button>
							</div>
							{manualMode === 'cidr' ? (
								<div className="subnet-manual-row">
									<input type="text" aria-label="Custom subnet CIDR" placeholder={nextFreeRange(architecture!, resource, plannerPrefix) ?? '10.0.10.0/24'} value={manualCidr} onChange={event => setManualCidr(event.target.value)} />
									<button type="button" className="code-action" disabled={!manualCidrTrimmed || !manualCidrValid} onClick={() => { onAddChildResource(separate.childType, resource.id, { cidr: manualCidrTrimmed, name: manualName.trim() || undefined }); setManualName(''); setManualCidr(''); setManualOpen(false); }}>Create</button>
								</div>
							) : (
								<div className="subnet-manual-row">
									{variables.length > 0 ? (
										<>
											<select aria-label="Variable for subnet range" value={selectedVariableId} onChange={event => setManualVariableId(event.target.value)}>
												{variables.map(v => <option key={v.id} value={v.id}>var.{v.name}</option>)}
											</select>
											<button type="button" className="code-action" disabled={!selectedVariableId} onClick={() => { onAddChildResource(separate.childType, resource.id, { name: manualName.trim() || undefined, variableId: selectedVariableId }); setManualName(''); setManualOpen(false); }}>Create</button>
										</>
									) : (
										<span className="field-help">No variables yet.{onManageVariables && <> <button type="button" className="quiet-button" onClick={onManageVariables}>Manage variables</button></>}</span>
									)}
								</div>
							)}
							{manualMode === 'cidr' && manualCidrTrimmed && (
								<p className="field-help">{manualV4 && manualV4.aligned ? usableHostCount(manualV4.prefix, resource.provider) + ' usable IPv4 addresses.' : manualV6 && manualV6.aligned ? 'Valid IPv6 /' + manualV6.prefix + ' range.' : 'Enter an aligned IPv4 or IPv6 CIDR (for example 10.0.10.0/24).'}</p>
							)}
						</div>
					)}
					{separate.attachable.length > 0 && inlineCount === 0 && (
						<div className="subnet-attach-row">
							<select aria-label={'Attach existing ' + separate.label.toLowerCase()} value={selectedAttachId} onChange={event => setAttachSubnetId(event.target.value)}>
								{separate.attachable.map(item => <option key={item.id} value={item.id}>{item.name || terraformIdentifier(item)}</option>)}
							</select>
							<button type="button" className="quiet-button" disabled={!selectedAttachId} onClick={() => { if (selectedAttachId) { dispatch({ type: 'placeResource', id: selectedAttachId, parentId: resource.id, mode: 'visual' }); setAttachSubnetId(''); } }}>Attach existing</button>
						</div>
					)}
				</div>
			</details>}
			{blocks.map(block => {
			const definition = definitions.find(item => item.type === block.type);
				const label = definition?.label ?? block.type.replaceAll('_', ' ');
				const fields = [...new Set([...(definition?.attributes ?? []).map(field => field.name), ...Object.keys(block.values)])];
				const missing = fields.filter(name => { if(extraFieldValue(resource,{kind:'block',blockId:block.id,name})!==undefined){return false;} if(architecture&&inheritedReference(architecture,resource,fieldTargetPath(resource,{kind:'block',blockId:block.id,name}))){return false;} const key = bindingKey({kind:'block',blockId:block.id,name}); const attribute = definition?.attributes?.find(field => field.name === name); const refBind = resource.resourceRefs?.[key]; if (refBind?.refs.length || refBind?.items?.length) { return !!resourceRefBindingIssue(refBind, architecture, resource, attribute); } const binding = resource.fieldBindings?.[key]; return binding ? variableBindingIssue(binding,architecture?.variables??[],attribute) : fieldIssue(block.values[name] ?? '', attribute); }).length;
				function update(next: ResourceBlock) {
					onChange(blocks.map(item => item.id === block.id ? next : item));
				}
				// The provider requires this many: removing the last required one would make the Terraform invalid.
				const required = !!definition && blocks.filter(item => item.type === block.type).length <= requiredBlockCount(definition);
				const removeTitle = required ? label + ' is required by the provider' : 'Remove ' + label;
				return <details key={block.id} className="nested-block" data-block-type={block.type} open>
					<summary><button type="button" className="block-remove-icon" aria-label={'Remove ' + label} title={removeTitle} disabled={required} onClick={event => { event.preventDefault(); event.stopPropagation(); onChange(blocks.filter(item => item.id !== block.id)); }}><Trash2 size={13} aria-hidden="true"/></button>{label}<FieldIssueMarker path={fieldTargetPath(resource, { kind: 'block', blockId: block.id, name: '' }).slice(0, -1).join('.')}/>{definition?.helpUrl && <a href={definition.helpUrl} target="_blank" rel="noopener noreferrer" aria-label={'Provider documentation for ' + label} title="Provider documentation" onClick={event => event.stopPropagation()}><ExternalLink size={12}/></a>}{block.values.name && <em className="nested-block-name">{block.values.name}</em>}<span>{blocks.filter(item => item.type === block.type).length > 1 ? '#' + (blocks.filter(item => item.type === block.type).indexOf(block) + 1) + ' · ' : ''}{missing ? missing + ' to review' : fields.length + ' fields'}</span></summary>
					<div className="nested-block-body">
						{blockHints[block.type] ? <p className="field-help block-hint">{blockHints[block.type]}</p> : definition?.description && <p className="field-help">{definition.description}</p>}
						{!definition && <p className="field-help">Schema unavailable. Existing values are preserved; review against your provider version.</p>}
						{(() => { const fills = quickStartFills(resource, block, fields); return fills.length > 1 ? <p className="field-help quick-start-fill">{fills.length} fields have suggested test values. <button type="button" className="quiet-button" onClick={() => update({ ...block, values: { ...block.values, ...Object.fromEntries(fills) } })}>Use suggested values</button></p> : null; })()}
						{fields.map(name => {
							const blockAttr = definition?.attributes?.find(field => field.name === name);
							const blockSensitive = isSensitiveProperty(blockAttr?.name ?? name, blockAttr?.sensitive) || isSensitiveProperty(name, blockAttr?.sensitive);
							return isComputedField(liveSchemas?.[schemaKey(resourceDefinition(resource).type, resource.blockKind)], fieldTargetPath(resource, { kind: 'block', blockId: block.id, name }).join('.'), resource)
								? <ProviderOutput key={name} name={name} value={block.values[name] ?? ''}/>
								: <Fragment key={name}><SchemaField name={name} value={block.values[name] ?? ''} definition={blockAttr} hint={(() => { const quick = quickStartHint(resource, resourceDefinition(resource).type, fieldTargetPath(resource, { kind: 'block', blockId: block.id, name }).join('.'), { kind: 'block', blockId: block.id, name }, block.values[name] ?? ''); return quick ? { ...quick, onUse: (value: string) => update({ ...block, values: { ...block.values, [name]: value } }) } : undefined; })()} onChange={value => { if (blockSensitive && value.trim() && !isSensitiveExpression(value)) { return; } update({ ...block, values: { ...block.values, [name]: value } }); }} onUnset={()=>{const values={...block.values};delete values[name];update({...block,values});}} {...fieldState(resource,architecture,{kind:'block',blockId:block.id,name},dispatch,onManageVariables,onRevealResource,liveSchemas,onConfigureTerraform)}/><ExistingCloudResourcePicker resource={resource} architecture={architecture} target={{ kind: 'block', blockId: block.id, name }} definition={fieldDefinition(resource, { kind: 'block', blockId: block.id, name }, liveSchemas)} existing={existingCloud}/></Fragment>;
						})}
						<NestedBlocks existingCloud={existingCloud} blocks={block.blocks} definitions={definition?.children ?? []} scope={label} parentBlockId={block.id}
								resource={resource} architecture={architecture} dispatch={dispatch} onManageVariables={onManageVariables} onRevealResource={onRevealResource} liveSchemas={liveSchemas} onConfigureTerraform={onConfigureTerraform} onChange={children => update({ ...block, blocks: children })} />
						<button type="button" className="remove-block code-action" disabled={required} title={removeTitle} onClick={() => onChange(blocks.filter(item => item.id !== block.id))}><Trash2 size={13} aria-hidden="true"/>{required ? label + ' is required' : 'Remove ' + label}</button>
					</div>
				</details>;
			})}
			{definitions.filter(definition => definition.required && !blocks.some(block => block.type === definition.type) && !dynamicBlockConfigured(resource,definition.type,parentBlockId)).map(definition => <p className="required-block-notice" tabIndex={-1} data-block-type={definition.type} key={definition.type}>Required block: {definition.label}. Add it below to configure its fields.</p>)}
			{available.length > 0 && <details className="add-blocks">
				<summary>Add blocks<small>{available.length}</small><span>＋</span></summary>
				{available.length > 8 && <input className="add-block-filter" type="search" aria-label={'Filter blocks for ' + scope} placeholder="Filter blocks" value={blockFilter} onChange={event => setBlockFilter(event.target.value)} />}
				<div className="add-block-options">{[...available].sort((a, b) => Number(!!b.required) - Number(!!a.required)).filter(definition => definition.label.toLowerCase().includes(blockFilter.trim().toLowerCase())).map(definition => (
					<button key={definition.type} className={definition.required ? 'is-required' : undefined} aria-label={'Add ' + definition.label + ' to ' + scope} title={definition.type} onClick={() => onChange([...blocks, {
						id: crypto.randomUUID(), type: definition.type, values: { ...definition.fields }, blocks: []
					}])}><span aria-hidden="true">＋</span><strong>{fieldLabel(definition.label.replaceAll(' ', '_'))}</strong><small title={blockHints[definition.type]}>{definition.required ? 'Required' : blockHints[definition.type] ? 'Rarely needed' : definition.max === 1 ? 'Single' : 'Repeatable'}</small></button>
				))}</div>
			</details>}
		</div>
	);
}

/** The local name in `resource "TYPE" "NAME"`: other resources refer to it as TYPE.NAME, and Terraform state is keyed by it. */
function TerraformIdentifierField({ resource, architecture, dispatch, sourceBacked, onOpenSource }: { resource: Resource; architecture?: Architecture; dispatch: Dispatch<Action>; sourceBacked: boolean; onOpenSource?: () => void }) {
	const current = terraformIdentifier(resource);
	const [draft, setDraft] = useState<string | undefined>(undefined);
	const value = draft ?? current;
	const type = resourceDefinition(resource).type;
	const issue = draft === undefined || draft === current ? undefined
		: !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(draft) ? 'Start with a letter or underscore; use letters, numbers, _ and - only.'
		: architecture?.resources.some(item => item.id !== resource.id && resourceDefinition(item).type === type && terraformIdentifier(item) === draft) ? 'Another ' + type + ' already uses this identifier.' : undefined;
	const commit = () => { if (!sourceBacked && draft !== undefined && draft !== current && !issue) { dispatch({ type: 'update', id: resource.id, patch: { terraformName: draft } }); } setDraft(undefined); };
	// Renaming a saved block needs a moved block to keep the deployed resource. Until that is a full,
	// reviewed feature the canvas does not write one: the identifier of a saved resource is fixed here.
	const help = sourceBacked
		? 'Other resources refer to ' + type + '.' + current + '. Renaming a saved label can make Terraform plan a replacement. Use a moved block in code to keep its state.'
		: 'Other resources will refer to ' + type + '.' + current + '. This label follows the cloud name until you edit it or save the resource.';
	return <div className="terraform-identifier-field">
		<label>Block label<input aria-describedby={resource.id + '-tfid-help'} aria-invalid={!!issue} value={value} spellCheck={false} readOnly={sourceBacked}
			onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { commit(); } if (event.key === 'Escape') { setDraft(undefined); } }} /></label>
		<p id={resource.id + '-tfid-help'} className={issue ? 'schema-field-error' : 'field-help'}>{issue ?? help}{sourceBacked && onOpenSource && !issue && <> <button type="button" className="quiet-button" onClick={onOpenSource}>Open code</button></>}</p>
	</div>;
}

