/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AgentHostActiveAgentTitleGenerationConfigKey, AgentHostAgentOrchestrationLimitsConfigKey, AgentHostAutoAttachPullRequestsConfigKey, AgentHostByokModelsEnabledConfigKey, AgentHostCanvasesEnabledConfigKey, AgentHostCanvasPackageDirectoriesConfigKey, AgentHostDeferredTitleGenerationConfigKey, AgentHostGitHubMcpServerEnabledConfigKey, AgentHostMarkdownPlanRichLinksEnabledConfigKey, AgentHostMcpSamplingAllowedServersConfigKey, AgentHostMcpSkillsServerApprovalsConfigKey, AgentHostTitleGenerationConfigKey, createSchema, migrateLegacyAutopilotConfig, platformRootSchema, platformSessionSchema, schemaProperty, type AutoApproveLevel, type IPermissionsValue, type SessionMode } from '../../common/agentHostSchema.js';
import { omitTransientSessionConfigValues, SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { IShellInitScript } from '../../common/shellInitScript.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';

/**
 * Invokes `fn` and returns the thrown {@link ProtocolError}. Avoids
 * passing an arrow-function validator to `assert.throws` — the unit-test
 * assert shim does `actual instanceof expected` with that validator, and
 * arrow functions have no `prototype` property, which WebKit rejects.
 */
function captureProtocolError(fn: () => void): ProtocolError {
	try {
		fn();
	} catch (err) {
		assert.ok(err instanceof ProtocolError, `expected ProtocolError, got: ${err}`);
		return err;
	}
	assert.fail('expected fn to throw, but it did not');
}

suite('agentHostSchema', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a chat may set its approvals, mode, tool permissions and sandbox; workspace settings stay with the session', () => {
		const properties = platformSessionSchema.toProtocol().properties;
		assert.deepStrictEqual(Object.keys(properties).filter(key => properties[key].chatMutable).sort(), [
			SessionConfigKey.AutoApprove,
			SessionConfigKey.Mode,
			SessionConfigKey.Permissions,
			SessionConfigKey.SandboxEnabled,
		].sort());
	});

	test('automatic title generation root settings default to utility naming', () => {
		const properties = platformRootSchema.toProtocol().properties;
		assert.deepStrictEqual({
			strategy: {
				type: properties[AgentHostTitleGenerationConfigKey].type,
				enum: properties[AgentHostTitleGenerationConfigKey].enum,
				default: properties[AgentHostTitleGenerationConfigKey].default,
				rejectsUnselectableStrategy: !platformRootSchema.validate(AgentHostTitleGenerationConfigKey, 'deferred'),
			},
			legacyActiveAgent: {
				type: properties[AgentHostActiveAgentTitleGenerationConfigKey].type,
				default: properties[AgentHostActiveAgentTitleGenerationConfigKey].default,
			},
			legacyDeferred: {
				type: properties[AgentHostDeferredTitleGenerationConfigKey].type,
				default: properties[AgentHostDeferredTitleGenerationConfigKey].default,
			},
		}, {
			strategy: { type: 'string', enum: ['utility', 'activeAgent', 'agentReview'], default: 'utility', rejectsUnselectableStrategy: true },
			legacyActiveAgent: { type: 'boolean', default: false },
			legacyDeferred: { type: 'boolean', default: false },
		});
	});

	test('Markdown plan rich links are an additive boolean root setting', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostMarkdownPlanRichLinksEnabledConfigKey];
		assert.strictEqual(property.type, 'boolean');
		assert.strictEqual(property.default, false);
	});

	test('agent orchestration limits are on by default and can be turned off', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostAgentOrchestrationLimitsConfigKey];
		assert.deepStrictEqual({ type: property.type, enum: property.enum, default: property.default }, { type: 'string', enum: ['on', 'off'], default: 'on' });
	});

	test('GitHub MCP is an additive enabled-by-default root setting', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostGitHubMcpServerEnabledConfigKey];
		assert.strictEqual(property.type, 'boolean');
		assert.strictEqual(property.default, true);
	});

	test('MCP sampling approval is a host-owned list of server identities, disabled by default', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostMcpSamplingAllowedServersConfigKey];
		assert.deepStrictEqual({
			type: property.type,
			default: property.default,
			acceptsNames: platformRootSchema.validate(AgentHostMcpSamplingAllowedServersConfigKey, ['test-server', 'other-server']),
			acceptsEmpty: platformRootSchema.validate(AgentHostMcpSamplingAllowedServersConfigKey, []),
			rejectsInvalid: ['test-server', { server: true }, [true], [1]].map(value => !platformRootSchema.validate(AgentHostMcpSamplingAllowedServersConfigKey, value)),
		}, { type: 'array', default: [], acceptsNames: true, acceptsEmpty: true, rejectsInvalid: [true, true, true, true] });
	});

	test('MCP skills approvals are host-owned allow or deny decisions keyed by server identity', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostMcpSkillsServerApprovalsConfigKey];
		assert.deepStrictEqual({
			type: property.type,
			default: property.default,
			decisions: property.additionalProperties?.enum,
			accepts: [{}, { 'test-server': 'allow', 'other-server': 'deny' }, { constructor: 'allow', toString: 'deny' }].map(value => platformRootSchema.validate(AgentHostMcpSkillsServerApprovalsConfigKey, value)),
			rejects: [[], null, 'allow', { server: true }, { server: 'always' }, { constructor: true }].map(value => !platformRootSchema.validate(AgentHostMcpSkillsServerApprovalsConfigKey, value)),
			sessionProperty: platformSessionSchema.toProtocol().properties[AgentHostMcpSkillsServerApprovalsConfigKey],
		}, { type: 'object', default: {}, decisions: ['allow', 'deny'], accepts: [true, true, true], rejects: [true, true, true, true, true, true], sessionProperty: undefined });
	});

	test('automatic pull request attachment is an additive enabled-by-default root setting', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostAutoAttachPullRequestsConfigKey];
		assert.strictEqual(property.type, 'boolean');
		assert.strictEqual(property.default, true);
	});

	test('BYOK models are enabled by default', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostByokModelsEnabledConfigKey];
		assert.deepStrictEqual({ type: property.type, default: property.default }, { type: 'boolean', default: true });
	});

	test('Canvases are an additive disabled-by-default root setting', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostCanvasesEnabledConfigKey];
		assert.deepStrictEqual({ type: property.type, default: property.default }, { type: 'boolean', default: false });
	});

	test('Canvas package directories are an additive root setting that is empty by default', () => {
		const property = platformRootSchema.toProtocol().properties[AgentHostCanvasPackageDirectoriesConfigKey];
		assert.deepStrictEqual({ type: property.type, default: property.default }, { type: 'array', default: [] });
	});

	// ---- schemaProperty / individual validators ---------------------------

	suite('schemaProperty', () => {

		test('validates primitive types', () => {
			const str = schemaProperty<string>({ type: 'string', title: 's' });
			assert.strictEqual(str.validate('hello'), true);
			assert.strictEqual(str.validate(42), false);
			assert.strictEqual(str.validate(undefined), false);
			assert.strictEqual(str.validate(null), false);

			const num = schemaProperty<number>({ type: 'number', title: 'n' });
			assert.strictEqual(num.validate(42), true);
			assert.strictEqual(num.validate('42'), false);

			const bool = schemaProperty<boolean>({ type: 'boolean', title: 'b' });
			assert.strictEqual(bool.validate(true), true);
			assert.strictEqual(bool.validate(0), false);
		});

		test('enforces enum values', () => {
			const prop = schemaProperty<'a' | 'b'>({
				type: 'string',
				title: 'letters',
				enum: ['a', 'b'],
			});
			assert.strictEqual(prop.validate('a'), true);
			assert.strictEqual(prop.validate('b'), true);
			assert.strictEqual(prop.validate('c'), false);
			assert.strictEqual(prop.validate(42), false);
		});

		test('enumDynamic bypasses enum check but keeps type check', () => {
			const prop = schemaProperty<string>({
				type: 'string',
				title: 'dyn',
				enum: ['seed'],
				enumDynamic: true,
			});
			assert.strictEqual(prop.validate('seed'), true);
			assert.strictEqual(prop.validate('anything-else'), true);
			assert.strictEqual(prop.validate(42), false);
		});

		test('validates nested objects and required keys', () => {
			const prop = schemaProperty<{ name: string; age?: number }>({
				type: 'object',
				title: 'person',
				properties: {
					name: { type: 'string', title: 'name' },
					age: { type: 'number', title: 'age' },
				},
				required: ['name'],
			});
			assert.strictEqual(prop.validate({ name: 'alice' }), true);
			assert.strictEqual(prop.validate({ name: 'alice', age: 30 }), true);
			assert.strictEqual(prop.validate({ age: 30 }), false);
			assert.strictEqual(prop.validate({ name: 42 }), false);
			assert.strictEqual(prop.validate([]), false);
			assert.strictEqual(prop.validate(null), false);
		});

		test('validates additional properties alongside explicitly declared properties', () => {
			const prop = schemaProperty<{ count: number } & Record<string, string | number>>({
				type: 'object', title: 'map',
				properties: { count: { type: 'number', title: 'count' } },
				required: ['count'],
				additionalProperties: { type: 'string', title: 'value', enum: ['allow', 'deny'] },
			});
			assert.deepStrictEqual([
				prop.validate({ count: 1, server: 'allow' }),
				prop.validate({ count: 1, server: 'deny' }),
				prop.validate({ count: 'allow' }),
				prop.validate({ server: 'allow' }),
				prop.validate({ count: 1, server: true }),
				prop.validate({ count: 1, server: 'unknown' }),
			], [true, true, false, false, false, false]);
		});

		test('validates arrays with item schema', () => {
			const prop = schemaProperty<string[]>({
				type: 'array',
				title: 'names',
				items: { type: 'string', title: 'name' },
			});
			assert.strictEqual(prop.validate(['a', 'b']), true);
			assert.strictEqual(prop.validate([]), true);
			assert.strictEqual(prop.validate(['a', 42]), false);
			assert.strictEqual(prop.validate('a'), false);
		});

		test('assertValid throws ProtocolError with offending path for primitive mismatch', () => {
			const prop = schemaProperty<string>({ type: 'string', title: 's' });
			const err = captureProtocolError(() => prop.assertValid(42, 'myKey'));
			assert.strictEqual(err.code, JsonRpcErrorCodes.InvalidParams);
			assert.ok(err.message.includes('myKey'), err.message);
			assert.ok(err.message.includes('string'), err.message);
		});

		test('assertValid path annotates array index and nested property', () => {
			const prop = schemaProperty<{ allow: string[] }>({
				type: 'object',
				title: 'perms',
				properties: {
					allow: {
						type: 'array',
						title: 'allow',
						items: { type: 'string', title: 'name' },
					},
				},
			});
			const err = captureProtocolError(() => prop.assertValid({ allow: ['ok', 42] }, 'permissions'));
			assert.ok(err.message.includes('permissions.allow[1]'), err.message);
			assert.ok(err.message.includes('string'), err.message);
		});

		test('assertValid path reports missing required property', () => {
			const prop = schemaProperty<{ name: string }>({
				type: 'object',
				title: 'person',
				properties: { name: { type: 'string', title: 'name' } },
				required: ['name'],
			});
			const err = captureProtocolError(() => prop.assertValid({}, 'person'));
			assert.ok(err.message.includes('person.name'), err.message);
			assert.ok(err.message.toLowerCase().includes('required'), err.message);
		});

		test('assertValid reports enum violation with the allowed set', () => {
			const prop = schemaProperty<'a' | 'b'>({
				type: 'string',
				title: 'letters',
				enum: ['a', 'b'],
			});
			const err = captureProtocolError(() => prop.assertValid('c', 'choice'));
			assert.ok(err.message.includes('choice'), err.message);
			assert.ok(err.message.includes('"a"'), err.message);
			assert.ok(err.message.includes('"b"'), err.message);
		});
	});

	// ---- createSchema ------------------------------------------------------

	suite('createSchema', () => {

		const fixture = () => createSchema({
			name: schemaProperty<string>({ type: 'string', title: 'name' }),
			count: schemaProperty<number>({ type: 'number', title: 'count' }),
			level: schemaProperty<'low' | 'high'>({
				type: 'string',
				title: 'level',
				enum: ['low', 'high'],
			}),
		});

		test('toProtocol emits a JSON-Schema-compatible object', () => {
			const schema = fixture();
			const protocol = schema.toProtocol();
			assert.strictEqual(protocol.type, 'object');
			assert.deepStrictEqual(Object.keys(protocol.properties), ['name', 'count', 'level']);
			assert.strictEqual(protocol.properties.name.type, 'string');
			assert.deepStrictEqual(protocol.properties.level.enum, ['low', 'high']);
		});

		test('validate returns false for unknown keys', () => {
			const schema = fixture();
			assert.strictEqual(schema.validate('name', 'ok'), true);
			assert.strictEqual(schema.validate('name', 42), false);
			assert.strictEqual(schema.validate('unknown' as 'name', 'ok'), false);
		});

		test('assertValid throws for unknown keys', () => {
			const schema = fixture();
			const err = captureProtocolError(() => schema.assertValid('unknown' as 'name', 'x'));
			assert.ok(err.message.includes('unknown'), err.message);
		});

		test('values returns a shallow copy and passes through unknown keys', () => {
			const schema = fixture();
			const input = { name: 'alice', count: 3, extra: 'forward-compat' };
			const out = schema.values(input);
			assert.notStrictEqual(out, input);
			assert.deepStrictEqual(out, input);
		});

		test('values skips undefined entries without throwing', () => {
			const schema = fixture();
			const out = schema.values({ name: 'alice' });
			assert.deepStrictEqual(out, { name: 'alice' });
		});

		test('values throws a path-annotated ProtocolError on invalid entry', () => {
			const schema = fixture();
			const err = captureProtocolError(() => schema.values({ name: 42 as unknown as string }));
			assert.strictEqual(err.code, JsonRpcErrorCodes.InvalidParams);
			assert.ok(err.message.includes('name'), err.message);
		});

		test('definition is preserved for spread-based composition', () => {
			const base = createSchema({
				a: schemaProperty<string>({ type: 'string', title: 'a' }),
			});
			const extended = createSchema({
				...base.definition,
				b: schemaProperty<number>({ type: 'number', title: 'b' }),
			});
			assert.deepStrictEqual(Object.keys(extended.toProtocol().properties), ['a', 'b']);
			assert.strictEqual(extended.validate('a', 'hi'), true);
			assert.strictEqual(extended.validate('b', 3), true);
		});
	});

	// ---- validateOrDefault -------------------------------------------------

	suite('validateOrDefault', () => {

		const fixture = () => createSchema({
			name: schemaProperty<string>({ type: 'string', title: 'name' }),
			count: schemaProperty<number>({ type: 'number', title: 'count' }),
		});

		test('substitutes defaults for missing or invalid values', () => {
			const schema = fixture();
			const defaults = { name: 'default', count: 0 };
			const result = schema.validateOrDefault({ name: 42, count: 5 }, defaults);
			assert.deepStrictEqual(result, { name: 'default', count: 5 });
		});

		test('passes through all-valid values', () => {
			const schema = fixture();
			const result = schema.validateOrDefault({ name: 'alice', count: 3 }, { name: 'd', count: 0 });
			assert.deepStrictEqual(result, { name: 'alice', count: 3 });
		});

		test('uses defaults when input is undefined', () => {
			const schema = fixture();
			const result = schema.validateOrDefault(undefined, { name: 'd', count: 7 });
			assert.deepStrictEqual(result, { name: 'd', count: 7 });
		});

		test('ignores keys not in defaults', () => {
			const schema = fixture();
			// @ts-expect-error: test that extra keys not in the defaults are ignored, even if they pass validation.
			const result = schema.validateOrDefault({ name: 'a', count: 1, ignored: true }, { name: 'd', count: 0 });
			assert.deepStrictEqual(result, { name: 'a', count: 1 });
		});

		test('omits schema keys that are missing from both values and defaults', () => {
			// Regression coverage for the partial-defaults contract that
			// underpins host-level inheritance: if the caller doesn't supply
			// a default and no incoming value is valid, the key is left out
			// entirely so higher-scope defaults can fill in.
			const schema = fixture();
			const result = schema.validateOrDefault({ count: 9 }, { count: 0 });
			assert.deepStrictEqual(result, { count: 9 });
			assert.ok(!result.hasOwnProperty('name'), '`name` should be absent when neither values nor defaults supply it');
		});

		test('omits schema keys when value is invalid and no default is supplied', () => {
			const schema = fixture();
			// @ts-expect-error: test that invalid values are dropped even when the caller doesn't provide a default.
			const result = schema.validateOrDefault({ name: 42, count: 3 }, { count: 0 });
			// `name` has no default and the incoming value is invalid → dropped.
			assert.deepStrictEqual(result, { count: 3 });
		});
	});

	// ---- platformSessionSchema sanity --------------------------------------

	suite('platformSessionSchema', () => {

		test('validates the autoApprove levels', () => {
			const levels: AutoApproveLevel[] = ['default', 'assisted', 'autoApprove'];
			for (const level of levels) {
				assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.AutoApprove, level), true, level);
			}
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.AutoApprove, 'autopilot'), false);
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.AutoApprove, 'bogus'), false);
		});

		test('exposes approval choices in picker order with current copy', () => {
			const property = platformSessionSchema.toProtocol().properties[SessionConfigKey.AutoApprove];
			assert.deepStrictEqual({
				enum: property.enum,
				enumLabels: property.enumLabels,
				enumDescriptions: property.enumDescriptions,
			}, {
				enum: ['default', 'assisted', 'autoApprove'],
				enumLabels: ['Manual permissions', 'Assisted permissions', 'Allow all'],
				enumDescriptions: [
					'Asks when approval settings don\'t apply',
					'Evaluates risk before running tools',
					'Runs tool calls without asking',
				],
			});
		});

		test('validates permissions shape including optional ask rules', () => {
			const ok: IPermissionsValue = { allow: ['Shell(npm run *)'], deny: [], ask: ['Shell(/git push/)'] };
			assert.deepStrictEqual([
				platformSessionSchema.validate(SessionConfigKey.Permissions, ok),
				platformRootSchema.validate(SessionConfigKey.Permissions, ok),
				platformSessionSchema.validate(SessionConfigKey.Permissions, { allow: [42], deny: [] }),
				platformSessionSchema.validate(SessionConfigKey.Permissions, { allow: [] }),
				platformSessionSchema.validate(SessionConfigKey.Permissions, { allow: [], deny: [], ask: [42] }),
				platformSessionSchema.validate(SessionConfigKey.Permissions, { allow: [], deny: [], ask: 'Shell' }),
				platformSessionSchema.toProtocol().properties[SessionConfigKey.Permissions].default,
			], [true, true, false, true, false, false, { allow: [], deny: [] }]);
		});

		test('validates the agent modes', () => {
			const modes: SessionMode[] = ['interactive', 'plan', 'autopilot'];
			for (const mode of modes) {
				assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.Mode, mode), true, mode);
			}
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.Mode, 'shell'), false);
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.Mode, 42), false);
		});

		test('validates the shellInitScripts shape', () => {
			assert.deepStrictEqual([
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, []),
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, [{ shell: 'bash', script: 'x' }]),
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, [{ shell: 'zsh', script: 'x' }]),
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, [{ shell: 'bash' }]),
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, [{ shell: 'bash', script: 1 }]),
				platformSessionSchema.validate(SessionConfigKey.ShellInitScripts, 'nope'),
			], [true, true, false, false, false, false]);
		});

		test('validates sensitive edit locations as read-only mutable session config', () => {
			const property = platformSessionSchema.toProtocol().properties[SessionConfigKey.SensitiveEditLocations];
			assert.deepStrictEqual({
				results: [
					platformSessionSchema.validate(SessionConfigKey.SensitiveEditLocations, []),
					platformSessionSchema.validate(SessionConfigKey.SensitiveEditLocations, [{ path: 'custom-hooks', isDirectory: true }]),
					platformSessionSchema.validate(SessionConfigKey.SensitiveEditLocations, [{ path: 'custom-hooks' }]),
					platformSessionSchema.validate(SessionConfigKey.SensitiveEditLocations, [{ path: 42, isDirectory: true }]),
					platformSessionSchema.validate(SessionConfigKey.SensitiveEditLocations, 'custom-hooks'),
				],
				readOnly: property.readOnly,
				sessionMutable: property.sessionMutable,
			}, {
				results: [true, true, false, false, false],
				readOnly: true,
				sessionMutable: true,
			});
		});

		test('omits client-derived values from persisted session config', () => {
			assert.deepStrictEqual(omitTransientSessionConfigValues({
				[SessionConfigKey.Mode]: 'interactive',
				[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'x' }],
				[SessionConfigKey.SensitiveEditLocations]: [{ path: 'custom-hooks', isDirectory: true }],
			}), {
				[SessionConfigKey.Mode]: 'interactive',
			});
		});

		test('is marked read-only so it stays out of the session settings file', () => {
			const property = platformSessionSchema.toProtocol().properties[SessionConfigKey.ShellInitScripts];
			assert.deepStrictEqual({ readOnly: property.readOnly, type: property.type }, { readOnly: true, type: 'array' });
		});

		test('keeps a pushed shellInitScripts value and has no default of its own', () => {
			const scripts = [{ shell: 'bash', script: 'x' }];
			// Mirrors `resolveChatConfig`, which supplies defaults only for
			// autoApprove and mode. An absent value must stay absent so it is
			// distinguishable from an explicit empty array (clear).
			const defaults: { [SessionConfigKey.AutoApprove]: AutoApproveLevel;[SessionConfigKey.Mode]: SessionMode;[SessionConfigKey.ShellInitScripts]?: readonly IShellInitScript[] } = {
				[SessionConfigKey.AutoApprove]: 'default',
				[SessionConfigKey.Mode]: 'interactive',
			};
			assert.deepStrictEqual(platformSessionSchema.validateOrDefault({ [SessionConfigKey.ShellInitScripts]: scripts }, defaults), {
				...defaults,
				[SessionConfigKey.ShellInitScripts]: scripts,
			});
			assert.deepStrictEqual(platformSessionSchema.validateOrDefault({}, defaults), defaults);
			// An invalid pushed value must not survive into the resolved config.
			assert.deepStrictEqual(platformSessionSchema.validateOrDefault({ [SessionConfigKey.ShellInitScripts]: 'nope' }, defaults), defaults);
		});
	});

	// ---- legacy autopilot migration ----------------------------------------

	suite('migrateLegacyAutopilotConfig', () => {

		test('maps legacy autoApprove=autopilot to mode=autopilot + autoApprove=default', () => {
			const result = migrateLegacyAutopilotConfig({ [SessionConfigKey.AutoApprove]: 'autopilot' });
			assert.deepStrictEqual(result, { mode: 'autopilot', autoApprove: 'default' });
		});

		test('preserves plan mode (legacy plan took precedence over autopilot)', () => {
			const result = migrateLegacyAutopilotConfig({ [SessionConfigKey.Mode]: 'plan', [SessionConfigKey.AutoApprove]: 'autopilot' });
			assert.deepStrictEqual(result, { mode: 'plan', autoApprove: 'default' });
		});

		test('overwrites a stale interactive mode with autopilot', () => {
			const result = migrateLegacyAutopilotConfig({ [SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'autopilot' });
			assert.deepStrictEqual(result, { mode: 'autopilot', autoApprove: 'default' });
		});

		test('passes through configs without the legacy value untouched', () => {
			const input = { [SessionConfigKey.AutoApprove]: 'assisted', [SessionConfigKey.Mode]: 'interactive' };
			assert.strictEqual(migrateLegacyAutopilotConfig(input), input);
		});

		test('migrated config validates against the schema', () => {
			const input: Record<string, unknown> = { [SessionConfigKey.AutoApprove]: 'autopilot' };
			const result = migrateLegacyAutopilotConfig(input)!;
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.Mode, result[SessionConfigKey.Mode]), true);
			assert.strictEqual(platformSessionSchema.validate(SessionConfigKey.AutoApprove, result[SessionConfigKey.AutoApprove]), true);
		});

		test('handles undefined', () => {
			assert.strictEqual(migrateLegacyAutopilotConfig(undefined), undefined);
		});
	});

});
