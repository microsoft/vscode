/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Pure progressive-disclosure tier classifier for the resource form (Q12 / Editable Forms E1/E3).
// Buckets a field into Essential → Recommended → Advanced → Technical strictly from the metadata
// the catalog/live schema already provides. It never invents a security recommendation and never
// marks a configured field as hidden: the caller renders every tier that has fields, so a
// configured value always appears exactly once. Zero React/DOM imports; tested directly in Node.

export type FormTier = 'essential' | 'recommended' | 'advanced' | 'technical';

/** The metadata this classifier reads. A subset of `AttrDef`, kept loose so live + catalog both fit. */
export interface FieldTierMeta {
	readonly required?: boolean;
	readonly readOnly?: boolean;
	readonly riskGuidance?: string;
	readonly sensitivity?: 'low' | 'medium' | 'high';
	readonly access?: 'required' | 'optional' | 'computedOnly' | 'readOnly';
}

/**
 * Classify a field into a disclosure tier.
 *   technical   — read-only / computed (provider outputs, Terraform relationships, metadata)
 *   essential   — required inputs
 *   recommended — optional inputs the catalog flags with risk guidance or medium/high sensitivity
 *   advanced    — every other optional specialist setting
 */
export function classifyFieldTier(meta: FieldTierMeta | undefined): FormTier {
	if (!meta) {
		return 'advanced';
	}
	if (meta.readOnly === true || meta.access === 'computedOnly' || meta.access === 'readOnly') {
		return 'technical';
	}
	if (meta.required === true || meta.access === 'required') {
		return 'essential';
	}
	if (meta.riskGuidance || meta.sensitivity === 'high' || meta.sensitivity === 'medium') {
		return 'recommended';
	}
	return 'advanced';
}

/** The display order of tiers in the form. */
export const FORM_TIER_ORDER: readonly FormTier[] = ['essential', 'recommended', 'advanced', 'technical'];

export const FORM_TIER_LABEL: Readonly<Record<FormTier, string>> = {
	essential: 'Essential Parameters',
	recommended: 'Recommended Configuration',
	advanced: 'Advanced Configuration',
	technical: 'Technical Inspection',
};

/** Whether a section starts open: essential always; others when they contain errors, or configured values. */
export function sectionOpenState(tier: FormTier, state: { readonly hasErrors: boolean; readonly hasConfigured: boolean }): boolean {
	if (tier === 'essential' || state.hasErrors) { return true; }
	return tier === 'technical' ? false : state.hasConfigured;
}

/** Required-field completion over the fields a form actually shows. A variable or resource reference counts as filled: Terraform reads that value at plan time. */
export function requiredProgress(fields: readonly { readonly required?: boolean; readonly value: string; readonly satisfied?: boolean }[]): { readonly done: number; readonly total: number } {
	let done = 0;
	let total = 0;
	for (const field of fields) {
		if (!field.required) { continue; }
		total++;
		if (field.satisfied || field.value.trim()) { done++; }
	}
	return { done, total };
}

/** A field belongs in Connections when the catalog says it may reference another resource. */
export function isConnectionField(meta: { readonly refTypes?: readonly string[] } | undefined): boolean {
	return !!meta?.refTypes?.length;
}

/** Group already-ordered entries into tiers, preserving their relative order within each tier. */
export function groupFieldsByTier<T>(entries: readonly { readonly tier: FormTier; readonly value: T }[]): Readonly<Record<FormTier, readonly T[]>> {
	const out: Record<FormTier, T[]> = { essential: [], recommended: [], advanced: [], technical: [] };
	for (const entry of entries) {
		out[entry.tier].push(entry.value);
	}
	return out;
}