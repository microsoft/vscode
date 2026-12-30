/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFieldTier, groupFieldsByTier, isConnectionField, requiredProgress, sectionOpenState, FORM_TIER_ORDER, FORM_TIER_LABEL } from './formTiers.ts';

test('classifyFieldTier: read-only/computed → technical', () => {
	assert.equal(classifyFieldTier({ readOnly: true }), 'technical');
	assert.equal(classifyFieldTier({ access: 'computedOnly' }), 'technical');
	assert.equal(classifyFieldTier({ access: 'readOnly' }), 'technical');
	// technical wins even when required is also set (a required computed output is still read-only)
	assert.equal(classifyFieldTier({ readOnly: true, required: true }), 'technical');
});

test('classifyFieldTier: required → essential', () => {
	assert.equal(classifyFieldTier({ required: true }), 'essential');
	assert.equal(classifyFieldTier({ access: 'required' }), 'essential');
});

test('classifyFieldTier: risk/sensitivity → recommended', () => {
	assert.equal(classifyFieldTier({ riskGuidance: 'Publicly reachable.' }), 'recommended');
	assert.equal(classifyFieldTier({ sensitivity: 'high' }), 'recommended');
	assert.equal(classifyFieldTier({ sensitivity: 'medium' }), 'recommended');
});

test('classifyFieldTier: plain optional → advanced; unknown → advanced', () => {
	assert.equal(classifyFieldTier({ sensitivity: 'low' }), 'advanced');
	assert.equal(classifyFieldTier({}), 'advanced');
	assert.equal(classifyFieldTier(undefined), 'advanced');
});

test('groupFieldsByTier preserves order within a tier and never drops a field', () => {
	const grouped = groupFieldsByTier([
		{ tier: 'essential' as const, value: 'a' },
		{ tier: 'advanced' as const, value: 'b' },
		{ tier: 'essential' as const, value: 'c' },
		{ tier: 'recommended' as const, value: 'd' },
		{ tier: 'technical' as const, value: 'e' },
	]);
	assert.deepEqual(grouped.essential, ['a', 'c']);
	assert.deepEqual(grouped.recommended, ['d']);
	assert.deepEqual(grouped.advanced, ['b']);
	assert.deepEqual(grouped.technical, ['e']);
	const total = FORM_TIER_ORDER.reduce((n, tier) => n + grouped[tier].length, 0);
	assert.equal(total, 5, 'no field is dropped');
});

test('sectionOpenState: essential and error sections open; configured optional sections open; empty technical stays closed', () => {
	assert.equal(sectionOpenState('essential', { hasErrors: false, hasConfigured: false }), true);
	assert.equal(sectionOpenState('advanced', { hasErrors: true, hasConfigured: false }), true);
	assert.equal(sectionOpenState('recommended', { hasErrors: false, hasConfigured: true }), true);
	assert.equal(sectionOpenState('advanced', { hasErrors: false, hasConfigured: true }), true);
	assert.equal(sectionOpenState('advanced', { hasErrors: false, hasConfigured: false }), false);
	assert.equal(sectionOpenState('technical', { hasErrors: false, hasConfigured: true }), false);
	assert.equal(sectionOpenState('technical', { hasErrors: true, hasConfigured: false }), true);
});

test('requiredProgress counts only required fields with values', () => {
	assert.deepEqual(requiredProgress([
		{ required: true, value: 'x' }, { required: true, value: ' ' }, { value: 'y' }, { required: true, value: '' },
	]), { done: 1, total: 3 });
	assert.deepEqual(requiredProgress([]), { done: 0, total: 0 });
});

test('requiredProgress counts a variable or reference binding as filled', () => {
	assert.deepEqual(requiredProgress([
		{ required: true, value: '', satisfied: true },
		{ required: true, value: 'Standard_B2s_v2' },
		{ required: true, value: '' },
	]), { done: 2, total: 3 });
});

test('isConnectionField follows refTypes', () => {
	assert.equal(isConnectionField({ refTypes: ['azurerm_subnet'] }), true);
	assert.equal(isConnectionField({ refTypes: [] }), false);
	assert.equal(isConnectionField({}), false);
	assert.equal(isConnectionField(undefined), false);
});

test('every tier has a non-empty display label', () => {
	for (const tier of FORM_TIER_ORDER) {
		assert.ok(FORM_TIER_LABEL[tier].length > 0, tier);
	}
});
test('Terraform form leaves visual placement to the selected canvas resource', async () => {
	const { readFile } = await import('node:fs/promises');
	const fields = await readFile(new URL('./ResourceFields.tsx', import.meta.url), 'utf8');
	const controls = await readFile(new URL('./SelectionControls.tsx', import.meta.url), 'utf8');
	assert.ok(controls.includes('Move to container'));
	assert.equal(fields.includes('Visual resource container'), false);
	assert.ok(fields.indexOf('Connections &amp; references') < fields.indexOf('Inheritance container'));
});
