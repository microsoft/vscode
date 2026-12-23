/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAgentModelInfo } from '../../common/agent.js';
import { createAgentModelByokMeta } from '../../common/agentModelByokMeta.js';
import { ContextSizeConfigKey, createContextSizeConfigSchemaPropertyFromLimits } from '../../common/agentModelConfiguration.js';
import { isAgentModelRouterFallbackRoute, readAgentModelRouterRoutesMeta, withAgentModelExperimentalMeta, withAgentModelFusionMeta, withAgentModelRouterRoutesMeta } from '../../common/meta/agentModelMeta.js';
import { editModelRouter, IModelRouter, IModelRouterDiagnostic, IModelRouterEditRoute, matchModelReference, ModelReferenceMatch, MODEL_ROUTER_MAX_DECISION_TEXT_BYTES, MODEL_ROUTER_MAX_FILE_BYTES, ModelRouterDiagnosticSeverity, modelRouterDecisionTextBytes, modelRouterNameFromDisplayName, modelRouterNameFromFileName, modelRouterNameFromModelId, parseModelRouter, resolveModelRouter, summarizeModelRouterRoutes, writeModelRouter } from '../../common/modelRouter.js';
import { ReasoningEffortConfigKey } from '../../common/reasoningEffort.js';
import { PolicyState } from '../../common/state/protocol/channels-root/state.js';

const valid = [
	'version: 1',
	'description: Haiku by default, Opus for planning.',
	'guidance: |',
	'  Prefer the cheapest model that can do the job.',
	'routes:',
	'  - model: claude-haiku-5.5',
	'    when: Lookups, explanations, small edits.',
	'  - model: [claude-opus-5.5, claude-opus-5]  # fallback',
	'    when: Planning, design, multi-file work.',
	'    effort: high',
	'',
].join('\n');

function errors(content: string, fileName = 'daily-driver.model-router.yaml'): string[] {
	return parseModelRouter(content, fileName).diagnostics.filter(d => d.severity === ModelRouterDiagnosticSeverity.Error).map(d => d.message);
}

function messages(diagnostics: readonly IModelRouterDiagnostic[]): string[] {
	return diagnostics.map(d => d.message);
}

function withRoutes(routes: string): string {
	return `version: 1\ndescription: Test.\nroutes:\n${routes}\n`;
}

function modelId(match: ModelReferenceMatch | undefined): string | undefined {
	return match?.kind === 'model' ? match.model.id : undefined;
}

const twoRoutes = '  - model: a\n    when: A.\n  - model: b\n    when: B.';

suite('modelRouter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('parseModelRouter', () => {
		test('parses a valid router, taking the name from the file name', () => {
			const result = parseModelRouter(valid, 'daily-driver.model-router.yaml');
			assert.deepStrictEqual(result.diagnostics, []);
			assert.deepStrictEqual(result.router, {
				name: 'daily-driver',
				description: 'Haiku by default, Opus for planning.',
				effort: 'auto',
				switching: 'first-turn',
				guidance: 'Prefer the cheapest model that can do the job.',
				routes: [
					{ models: ['claude-haiku-5.5'], when: 'Lookups, explanations, small edits.' },
					{ models: ['claude-opus-5.5', 'claude-opus-5'], when: 'Planning, design, multi-file work.', effort: 'high' },
				],
			});
		});

		test('reads the `examples` list of an earlier version as the end of the route\'s `when`', () => {
			const read = (examples: string) => {
				const result = parseModelRouter(withRoutes(`  - model: a\n    when: Lookups.\n    examples:${examples}\n  - model: b\n    when: B.`), 'r.model-router.yaml');
				return { when: result.router?.routes[0].when, diagnostics: messages(result.diagnostics) };
			};
			assert.deepStrictEqual({
				list: read('\n      - where is "x"?\n      - rename this'),
				one: read(' rename this'),
				none: read(' []'),
				notAList: read('\n      first: rename this'),
			}, {
				// The words the decision model was given them in, so that the router routes as it did.
				list: { when: 'Lookups. Examples: "where is \\"x\\"?"; "rename this"', diagnostics: [] },
				one: { when: 'Lookups. Examples: "rename this"', diagnostics: [] },
				none: { when: 'Lookups.', diagnostics: [] },
				notAList: { when: 'Lookups.', diagnostics: ['Route 1\'s `examples` is ignored: write example requests in `when`.'] },
			});
		});

		test('reads `display-name` on one line, and `context-size` for the router and for a route', () => {
			const parsed = parseModelRouter('version: 1\ndisplay-name: |\n  Daily\n  Driver\ndescription: Test.\ncontext-size: long\nroutes:\n  - model: a\n    when: A.\n    context-size: default\n  - model: b\n    when: B.\n', 'r.model-router.yaml');
			assert.deepStrictEqual({
				displayName: parsed.router?.displayName,
				router: parsed.router?.contextSize,
				routes: parsed.router?.routes.map(route => route.contextSize),
				diagnostics: parsed.diagnostics,
				invalid: errors(`version: 1\ndisplay-name: ${'x'.repeat(65)}\ndescription: Test.\nroutes:\n  - model: a\n    when: A.\n    context-size: huge\n  - model: b\n    when: B.\n`),
			}, {
				displayName: 'Daily Driver',
				router: 'long',
				routes: ['default', undefined],
				diagnostics: [],
				invalid: ['The display name is longer than 64 characters.', 'Route 1\'s `context-size` is `default` or `long`.'],
			});
		});

		test('parses a route\'s name and guidance, and lets named routes share a model', () => {
			const parsed = parseModelRouter(withRoutes([
				'  - name: feature',
				'    model: [opus, sonnet]',
				'    when: Building.',
				'    effort: high',
				'    guidance: Plan first.',
				'  - name: bug-fix',
				'    model: opus',
				'    when: Fixing.',
				'  - model: opus',
				'    when: Anything else.',
			].join('\n')), 'workday.model-router.yaml');
			assert.deepStrictEqual({ routes: parsed.router?.routes, guidance: parsed.router?.guidance, diagnostics: parsed.diagnostics }, {
				routes: [
					{ models: ['opus', 'sonnet'], when: 'Building.', effort: 'high', name: 'feature', mainAgentGuidance: 'Plan first.' },
					{ models: ['opus'], when: 'Fixing.', name: 'bug-fix' },
					{ models: ['opus'], when: 'Anything else.' },
				],
				// A route's guidance is for the chat's main agent, never for the routing decision.
				guidance: '',
				diagnostics: [],
			});
		});

		test('checks names and guidance', () => {
			const check = (text: string) => messages(parseModelRouter(`version: 1\ndescription: Test.\n${text}\n`, 'workday.model-router.yaml').diagnostics);
			const guided = 'routes:\n  - model: a\n    when: A.\n    guidance: Plan first.';
			assert.deepStrictEqual({
				oneGuidedRoute: check(guided),
				// Nothing is decided for a router's only route, so it needs no `when`.
				oneGuidedRouteWithoutWhen: check('routes:\n  - model: a\n    guidance: Plan first.'),
				oneRoute: check('routes:\n  - model: a\n    when: A.'),
				oneRouteWithoutWhen: check('routes:\n  - model: a'),
				sameName: check('routes:\n  - name: one\n    model: a\n    when: A.\n  - name: one\n    model: b\n    when: B.'),
				sameModel: check('routes:\n  - model: a\n    when: A.\n  - model: a\n    when: B.\n    effort: low'),
				badName: check('routes:\n  - name: Bug_Fix\n    model: a\n    when: A.\n  - model: b\n    when: B.'),
				// A chat that moves to another route gets that route's guidance, so the two go together.
				autoSwitching: check(`switching: auto\n${guided}`),
				longGuidance: check(`${guided} ${'x'.repeat(4000)}`),
				// The preview format, which this build no longer reads.
				playbooks: check('playbooks:\n  one:\n    when: A.\n    main: a'),
				roles: check(`roles:\n  reviewer:\n    description: Reviews.\n${guided}`),
			}, {
				oneGuidedRoute: [],
				oneGuidedRouteWithoutWhen: [],
				// One route is enough, with guidance or without.
				oneRoute: [],
				oneRouteWithoutWhen: [],
				sameName: ['The name `one` is already route 1\'s; each name belongs to one route.'],
				sameModel: ['`a` is already in route 1; each model belongs to one route, unless the routes have a `name`.'],
				badName: ['Route 1\'s `name` is lowercase letters, digits and single hyphens, like `bug-fix`.'],
				autoSwitching: [],
				longGuidance: ['Route 1\'s `guidance` is too long: at most 4000 characters.'],
				playbooks: ['Write `playbooks` as `routes`: a list where each route has `model` and `when`, and can have a `name` and `guidance`.'],
				roles: ['`roles` are no longer read. To have a custom agent used, name it in a route\'s `guidance`.'],
			});
		});

		test('`fallback` names the route used when none clearly fits, which without it is the first', () => {
			const name = 'r.model-router.yaml';
			const routes = '  - name: build\n    model: a\n    when: A.\n  - name: quick\n    model: a\n    when: B.\n  - model: [b, c]\n    when: C.';
			const file = `# Mine\nversion: 1\ndescription: Test.\nroutes: # the routes\n${routes}\n`;
			const read = (fallback: string) => {
				const result = parseModelRouter(file.replace('routes:', `fallback: ${fallback}\nroutes:`), name);
				return result.router ? result.router.fallback : messages(result.diagnostics);
			};
			const router = parseModelRouter(file, name).router!;
			const from = router.routes.map((route, index) => ({ ...route, from: index }));
			const named = editModelRouter(file, name, { ...router, routes: from, fallback: 1 });
			// A model that is also a route's name names that route, so the route on it is written with the model's vendor.
			const shared = parseModelRouter('version: 1\ndescription: Test.\nfallback: sonnet\nroutes:\n  - name: opus\n    model: [opus, haiku]\n    when: A.\n  - model: [opus, sonnet]\n    when: B.\n', name).router!;
			assert.deepStrictEqual({
				byName: read('quick'),
				// A route without a name is named by a model it lists, and known by its first.
				byModel: read('c'),
				first: read('build'),
				unknown: read('nope'),
				// The form writes the key over the file, and takes it out again.
				named,
				firstAgain: editModelRouter(named, name, { ...router, routes: from }),
				// What the file names its fallback by stays, as its other text does, while it names the route it did.
				keptFirst: editModelRouter(file.replace('routes:', 'fallback: build\nroutes:'), name, { ...router, description: 'Changed.', routes: from }),
				// Another route that takes the name the file uses leaves the fallback where it was.
				nameTaken: editModelRouter(file.replace('routes:', 'fallback: c\nroutes:'), name, { ...router, fallback: 2, routes: from.map((route, index) => index === 1 ? { ...route, name: 'c' } : route) }),
				// A fallback that became the first route, as the one before it was removed, is no longer named.
				becameFirst: editModelRouter(file.replace('routes:', 'fallback: quick\nroutes:'), name, { ...router, routes: from.slice(1) }),
				// A file that names its first route has the key taken out with the name it no longer has.
				renamed: editModelRouter(file.replace('routes:', 'fallback: build\nroutes:'), name, { ...router, routes: from.map((route, index) => index === 0 ? { ...route, name: 'make' } : route) }),
				written: writeModelRouter({ ...router, fallback: 2 }),
				shared: [shared.fallback, parseModelRouter(writeModelRouter(shared), name).router?.fallback],
			}, {
				byName: 1,
				byModel: 2,
				first: 0,
				unknown: ['`fallback` is the `name` of one of the routes, the `model` of one that has no name, or `copilot-fusion`.'],
				named: `# Mine\nversion: 1\ndescription: Test.\nfallback: quick\nroutes: # the routes\n${routes}\n`,
				firstAgain: file,
				keptFirst: file.replace('routes:', 'fallback: build\nroutes:').replace('Test.', 'Changed.'),
				nameTaken: file.replace('routes:', 'fallback: b\nroutes:').replace('name: quick', 'name: c'),
				becameFirst: file.replace('  - name: build\n    model: a\n    when: A.\n', ''),
				renamed: file.replace('name: build', 'name: make'),
				written: `version: 1\nname: r\ndescription: Test.\nfallback: b\nroutes:\n${routes}\n`,
				shared: [1, 1],
			});
		});

		test('`fallback: copilot-fusion` falls back to Copilot Fusion, which is then one more to route between', () => {
			const read = (routes: string) => {
				const result = parseModelRouter(`version: 1\ndescription: Test.\nfallback: copilot-fusion\nroutes:\n${routes}\n`, 'r.model-router.yaml');
				return result.router ? result.router.fallback : messages(result.diagnostics);
			};
			assert.deepStrictEqual({
				read: read(twoRoutes),
				// At its High level.
				high: parseModelRouter(`version: 1\ndescription: Test.\nfallback: copilot-fusion-high\nroutes:\n${twoRoutes}\n`, 'r.model-router.yaml').router?.fallback,
				written: writeModelRouter({ description: 'Test.', fallback: 'copilot-fusion', routes: [{ models: ['a'], when: 'A.' }] }),
				// Written over a file, beside what the file has.
				edited: editModelRouter(`# Mine\n${withRoutes(twoRoutes)}`, 'r.model-router.yaml', { description: 'Test.', fallback: 'copilot-fusion', routes: [{ models: ['a'], when: 'A.', from: 0 }, { models: ['b'], when: 'B.', from: 1 }] }),
				// A single route is routed to, so it says when.
				oneRoute: read('  - model: a'),
				reservedName: read('  - name: copilot-fusion\n    model: a\n    when: A.'),
				tooMany: read(Array.from({ length: 10 }, (_, index) => `  - model: m${index}\n    when: W.`).join('\n')),
			}, {
				read: 'copilot-fusion',
				high: 'copilot-fusion-high',
				written: 'version: 1\ndescription: Test.\nfallback: copilot-fusion\nroutes:\n  - model: a\n    when: A.\n',
				edited: `# Mine\nversion: 1\ndescription: Test.\nfallback: copilot-fusion\nroutes:\n${twoRoutes}\n`,
				oneRoute: ['Route 1 needs `when`: when to use this model.'],
				reservedName: ['The name `copilot-fusion` is Copilot Fusion\'s; give the route another name.'],
				tooMany: ['A router that falls back to Copilot Fusion has 1 to 9 routes of its own; this one has 10.'],
			});
		});

		test('writes a router that reads back the same, with text that plain YAML would misread', () => {
			const full: IModelRouter = {
				name: 'daily-driver',
				displayName: 'Daily: "Driver"',
				description: 'Opus for features.\nHaiku for the rest.',
				effort: 'medium',
				contextSize: 'long',
				switching: 'auto',
				// A line that ends in spaces is a line break in Markdown, and stays one.
				guidance: 'Prefer the cheapest model that can do the job.  \n\nWhen unsure: ask.',
				routes: [
					{ name: 'feature', models: ['claude-opus-5.5', 'vendor/opus,large'], when: 'Building a feature:\n  several files, or a plan.', effort: 'high', contextSize: 'default', mainAgentGuidance: 'Plan first.\nThen run the tests.' },
					{ models: ['anthropic/claude-haiku-4-5'], when: 'Errors like "E1: failed" #1, and it\'s quick.', mainAgentGuidance: 'Answer in one line.' },
				],
			};
			// What the parser assumes is not written, and a router named after its file needs no name.
			const { name, ...plain }: IModelRouter = { name: 'plain', description: 'Two models.', effort: 'auto', switching: 'first-turn', guidance: '', routes: [{ models: ['a'], when: 'One.' }, { models: ['b'], when: 'Two.' }] };
			assert.deepStrictEqual({
				fileName: modelRouterNameFromDisplayName(' Daily: "Driver" '),
				full: parseModelRouter(writeModelRouter(full), 'renamed.model-router.yaml'),
				plain: writeModelRouter(plain),
				plainRead: parseModelRouter(writeModelRouter(plain), `${name}.model-router.yaml`).router,
			}, {
				fileName: 'daily-driver',
				full: { router: full, diagnostics: [], name: 'daily-driver' },
				plain: 'version: 1\ndescription: Two models.\nroutes:\n  - model: a\n    when: One.\n  - model: b\n    when: Two.\n',
				plainRead: { name, ...plain },
			});
		});

		test('writes a changed router over its file, keeping its comments and how unchanged values are written', () => {
			const file = [
				'# Keep the quick route cheap',
				'version: 1',
				'description: Two routes.',
				'routes:',
				'  # The fallback',
				'  - name: quick',
				'    model: haiku  # cheap',
				'    when: Lookups.',
				'    examples:',
				'      - What does this regex do?',
				'  # Gone soon',
				'  - name: old',
				'    model: sonnet',
				'    when: Old work.',
				'  - name: feature',
				'    model: opus',
				'    when: Building.',
				'    guidance: Plan first.',
				'',
			].join('\n');
			const examples = '    examples:\n      - What does this regex do?\n';
			// A router named after its file is written without a name, as the form writes it.
			const { name, ...read } = parseModelRouter(file, 'daily.model-router.yaml').router!;
			const [quick, , feature] = read.routes;
			const edit = (routes: IModelRouterEditRoute[], changes: Partial<IModelRouter> = {}, content = file) => editModelRouter(content, `${name}.model-router.yaml`, { ...read, ...changes, routes });
			assert.deepStrictEqual({
				when: edit([{ ...quick, when: 'Lookups and\nsmall edits.', from: 0 }, { ...read.routes[1], from: 1 }, { ...feature, from: 2 }]),
				routes: edit([
					{ ...quick, name: undefined, effort: 'low', from: 0 },
					{ ...feature, mainAgentGuidance: undefined, from: 2 },
					{ models: ['sol'], when: 'Reviews.' },
				], { displayName: 'Daily Driver', description: 'Three routes.' }),
				lineEndings: edit([{ ...quick, when: 'Quick.', from: 0 }, { ...read.routes[1], from: 1 }, { ...feature, from: 2 }], {}, `\uFEFF${file.replace(/\n/g, '\r\n')}`),
				// A display name that is the router's name, which the router is written without.
				displayName: edit([{ ...quick, from: 0 }, { ...read.routes[1], from: 1 }, { ...feature, from: 2 }], {}, file.replace('version: 1', 'version: 1\ndisplay-name: daily')),
				// The file is written anew when its routes are reordered.
				reordered: edit([{ ...feature, from: 2 }, { ...quick, from: 0 }]),
			}, {
				// A `when` that is written again takes the place of the examples an earlier version listed.
				when: file.replace(`    when: Lookups.\n${examples}`, '    when: |\n      Lookups and\n      small edits.\n'),
				routes: [
					'# Keep the quick route cheap',
					'version: 1',
					'description: Three routes.',
					'display-name: Daily Driver',
					'routes:',
					'  # The fallback',
					'  - model: haiku  # cheap',
					'    when: Lookups.',
					'    examples:',
					'      - What does this regex do?',
					'    effort: low',
					'  - name: feature',
					'    model: opus',
					'    when: Building.',
					'  - model: sol',
					'    when: Reviews.',
					'',
				].join('\n'),
				displayName: file,
				lineEndings: `\uFEFF${file.replace('Lookups.', 'Quick.').replace(examples, '').replace(/\n/g, '\r\n')}`,
				reordered: 'version: 1\ndescription: Two routes.\nroutes:\n  - name: feature\n    model: opus\n    when: Building.\n    guidance: Plan first.\n  - name: quick\n    model: haiku\n    when: \'Lookups. Examples: "What does this regex do?"\'\n',
			});
		});

		test('changes a file whose text takes more room than a file may when it is written anew', () => {
			// On one line with the route's `when`, in the quotes that line needs, every apostrophe of an example is written twice.
			const file = withRoutes(`  - model: a\n    when: A.\n    examples:\n      - x${'\''.repeat(20 * 1024)}\n  - model: b\n    when: B.`);
			const { name, ...read } = parseModelRouter(file, 'big.model-router.yaml').router!;
			const routes = read.routes.map((route, from) => ({ ...route, from }));
			assert.deepStrictEqual({
				description: editModelRouter(file, `${name}.model-router.yaml`, { ...read, description: 'Changed.', routes }),
				// Written again, the `when` no longer fits, and the file is the one that says so.
				when: errors(editModelRouter(file, `${name}.model-router.yaml`, { ...read, routes: [{ ...routes[0], when: `${routes[0].when}'` }, routes[1]] }), `${name}.model-router.yaml`),
			}, {
				description: file.replace('description: Test.', 'description: Changed.'),
				when: ['A model router file is at most 32 KiB.'],
			});
		});

		test('keeps a comment on the line of a changed value, whether the value is written on one line or as a block', () => {
			const file = [
				'version: 1',
				'description: Two routes.',
				'routes:',
				'  - model: haiku',
				'    when: Lookups.  # keep plain',
				'  - model: opus',
				'    when: |  # keep block',
				'      Building',
				'      features.',
				'',
			].join('\n');
			const { name, ...read } = parseModelRouter(file, 'daily.model-router.yaml').router!;
			const [quick, feature] = read.routes;
			const edit = (quickWhen: string, featureWhen: string) => editModelRouter(file, `${name}.model-router.yaml`, { ...read, routes: [{ ...quick, when: quickWhen, from: 0 }, { ...feature, when: featureWhen, from: 1 }] });
			assert.deepStrictEqual({
				toBlock: edit('Lookups and\nsmall edits.', 'Building\nand fixing.'),
				toPlain: edit('Quick.', 'Building.'),
			}, {
				toBlock: file
					.replace('    when: Lookups.  # keep plain', '    when: |  # keep plain\n      Lookups and\n      small edits.')
					.replace('      features.', '      and fixing.'),
				toPlain: file
					.replace('Lookups.  # keep plain', 'Quick.  # keep plain')
					.replace('    when: |  # keep block\n      Building\n      features.', '    when: Building.  # keep block'),
			});
		});

		test('reads a file saved with a byte order mark', () => {
			assert.deepStrictEqual(parseModelRouter(`\uFEFF${valid}`, 'daily-driver.model-router.yaml'), parseModelRouter(valid, 'daily-driver.model-router.yaml'));
		});

		test('reads names from .yml files and ids', () => {
			assert.strictEqual(modelRouterNameFromFileName('fast.model-router.yml'), 'fast');
			assert.strictEqual(modelRouterNameFromFileName('fast.yaml'), undefined);
			assert.strictEqual(modelRouterNameFromModelId('model-router:fast'), 'fast');
			assert.strictEqual(modelRouterNameFromModelId('claude-opus-5'), undefined);
		});

		test('checks the schema', () => {
			assert.deepStrictEqual(errors(valid.replace('version: 1\n', '')), ['Add `version: 1`.']);
			assert.deepStrictEqual(errors(valid.replace('version: 1', 'version: 2')), ['Unsupported version `2`. This version of VS Code reads version 1.']);
			assert.deepStrictEqual(errors(valid, 'Daily Driver.model-router.yaml'), ['The name must be lowercase letters, digits and single hyphens, like `daily-driver`.']);
			assert.deepStrictEqual(errors(valid.replace(/^description: .*\n/m, '')), ['Add a `description`; it is shown in the model picker.']);
			assert.deepStrictEqual(errors('version: 1\ndescription: Test.\nroutes: []\n'), ['A router has 1 to 10 routes; this one has 0.']);
			assert.deepStrictEqual(errors(withRoutes(`${twoRoutes}\n  - model: [c, A]\n    when: C.`)), ['`A` is already in route 1; each model belongs to one route, unless the routes have a `name`.']);
			assert.deepStrictEqual(errors(withRoutes('  - model: a\n  - model: b\n    when: B.')), ['Route 1 needs `when`: when to use this model.']);
			assert.deepStrictEqual(errors(withRoutes('  - model: a b\n    when: A.\n  - model: b\n    when: B.')), ['Route 1 needs `model`: a model id like `claude-haiku-5.5` or `anthropic/claude-haiku-4-5`, or a list of them in preference order.']);
			assert.deepStrictEqual(errors(`effort: auto\n${withRoutes('  - model: a\n    when: A.\n    effort: auto\n  - model: b\n    when: B.')}`), ['Route 1\'s `effort` is `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`.']);
			assert.deepStrictEqual(errors(`switching: sometimes\n${withRoutes(twoRoutes)}`), ['`switching` is `true` or `false`.']);
			// `auto` and `first-turn` are the earlier words for `true` and `false`, and a missing key is `false`.
			const read = (line: string) => parseModelRouter(`${line}${withRoutes(twoRoutes)}`, 'r.model-router.yaml').router?.switching;
			assert.deepStrictEqual(['switching: true\n', 'switching: "True"\n', 'switching: auto\n', 'switching: false\n', 'switching: first-turn\n', ''].map(read), ['auto', 'auto', 'auto', 'first-turn', 'first-turn', 'first-turn']);
		});

		test('warns about unknown and reserved keys but still loads', () => {
			const result = parseModelRouter(`subagents: []\ncolor: blue\nswitching: mid-turn\n${withRoutes('  - model: a\n    when: A.\n    cost: 1\n  - model: b\n    when: B.')}`, 'r.model-router.yaml');
			assert.ok(result.router);
			assert.deepStrictEqual(messages(result.diagnostics), [
				'`subagents` is reserved for a later version and is ignored.',
				'Unknown key `color` is ignored.',
				'`switching: mid-turn` is reserved for a later version; this router routes on the first turn only.',
				'Unknown key `cost` in route 1 is ignored.',
			]);
		});

		suite('rejects YAML the shared parser accepts silently', () => {
			test('an unterminated quote at the end of the file', () => {
				assert.deepStrictEqual(errors(`${withRoutes(twoRoutes)}guidance: "unfinished`), ['This quoted value is missing its closing quote.']);
			});
			test('an unknown escape', () => {
				assert.deepStrictEqual(errors(`guidance: "bad\\q"\n${withRoutes(twoRoutes)}`), ['`\\q` is not a YAML escape; write `\\\\` for a backslash.']);
			});
			test('malformed and out-of-range hex escapes', () => {
				assert.deepStrictEqual(errors(`guidance: "\\x4"\n${withRoutes(twoRoutes)}`), ['`\\x` needs 2 hex digits naming a valid character.']);
				assert.deepStrictEqual(errors(`guidance: "\\uD800"\n${withRoutes(twoRoutes)}`), ['`\\u` needs 4 hex digits naming a valid character.']);
				assert.strictEqual(errors(`guidance: "\\U00110000"\n${withRoutes(twoRoutes)}`).length, 1);
			});
			test('valid escapes are fine', () => {
				assert.strictEqual(parseModelRouter(`guidance: "tab\\there \\u00e9 \\\\ \\"q\\" it''s"\n${withRoutes(twoRoutes)}`, 'r.model-router.yaml').router?.guidance, 'tab\there é \\ "q" it\'\'s');
				assert.strictEqual(parseModelRouter(`guidance: 'it''s'\n${withRoutes(twoRoutes)}`, 'r.model-router.yaml').router?.guidance, 'it\'s');
			});
			test('flow maps', () => {
				assert.deepStrictEqual(errors(withRoutes('  - { model: a, when: A. }\n  - model: b\n    when: B.')), ['`{ … }` maps are not supported; put each key on its own line.']);
			});
			test('flow lists without commas', () => {
				assert.deepStrictEqual(errors(withRoutes('  - model: [a c]\n    when: A.\n  - model: b\n    when: B.')).length > 0, true);
				assert.deepStrictEqual(errors(withRoutes('  - model: [a, "c" "d"]\n    when: A.\n  - model: b\n    when: B.')), ['Separate the values in a `[ … ]` list with commas.']);
			});
			test('duplicate keys at any depth', () => {
				assert.strictEqual(errors(`version: 1\n${withRoutes(twoRoutes)}`).length, 1);
				assert.strictEqual(errors(withRoutes('  - model: a\n    when: A.\n    when: B.\n  - model: b\n    when: B.')).length, 1);
			});
			test('content the parser stopped before', () => {
				assert.deepStrictEqual(errors(`${withRoutes(twoRoutes)}  oops: 1\n`).length > 0, true);
				assert.deepStrictEqual(errors(`${withRoutes(twoRoutes)}\n# a trailing comment\n`), []);
			});
			test('a document that is not a map', () => {
				assert.deepStrictEqual(errors('- a\n- b\n'), ['A model router is a YAML map with `version`, `description` and `routes`.']);
			});
		});

		suite('sizes', () => {
			test('rejects files over the limit', () => {
				const big = `${withRoutes(twoRoutes)}# ${'x'.repeat(MODEL_ROUTER_MAX_FILE_BYTES)}\n`;
				assert.deepStrictEqual(errors(big), ['A model router file is at most 32 KiB.']);
			});
			test('measures decision text after JSON escaping', () => {
				// Each control character is one byte in the file and six once escaped.
				const control = '\u0001'.repeat(12 * 1024);
				const content = `guidance: |\n  ${control}\n${withRoutes(twoRoutes)}`;
				assert.ok(content.length < MODEL_ROUTER_MAX_FILE_BYTES);
				assert.ok(modelRouterDecisionTextBytes(control, []) > MODEL_ROUTER_MAX_DECISION_TEXT_BYTES);
				assert.deepStrictEqual(errors(content), ['The guidance and every `when` together are too long: at most 64 KiB is sent with each decision.']);
			});
		});
	});

	suite('resolveModelRouter', () => {
		function model(id: string, options: { byok?: string; efforts?: string[]; policy?: PolicyState; retiring?: string; experimental?: boolean } = {}): IAgentModelInfo {
			const meta = { ...createAgentModelByokMeta(options.byok), ...(options.retiring ? { warningText: { model_pending_deprecation: options.retiring } } : {}), ...withAgentModelExperimentalMeta(undefined, options.experimental ? 'Experimental' : undefined) };
			return {
				provider: 'copilot',
				id,
				name: id,
				supportsVision: true,
				...(options.efforts ? { configSchema: { type: 'object', properties: { [ReasoningEffortConfigKey]: { type: 'string', title: 'Effort', enum: options.efforts } } } } : {}),
				...(options.policy ? { policyState: options.policy } : {}),
				...(Object.keys(meta).length ? { _meta: meta } : {}),
			};
		}

		function router(routes: IModelRouter['routes'], effort: IModelRouter['effort'] = 'auto'): IModelRouter {
			return { name: 'r', description: 'R.', effort, switching: 'auto', guidance: '', routes };
		}

		test('matches Copilot ids with dots or dashes, and BYOK models by vendor and id', () => {
			const models = [model('claude-opus-4-8'), model('byok-1', { byok: 'anthropic/Work/claude-haiku-4-5' }), model('byok-2', { byok: 'openrouter/OpenRouter 2/aion-labs/aion-3.0' })];
			assert.strictEqual(modelId(matchModelReference(models, 'claude-opus-4.8')), 'claude-opus-4-8');
			assert.strictEqual(modelId(matchModelReference(models, 'anthropic/claude-haiku-4.5')), 'byok-1');
			assert.strictEqual(modelId(matchModelReference(models, 'openrouter/aion-labs/aion-3.0')), 'byok-2');
			assert.strictEqual(matchModelReference(models, 'anthropic/claude-opus-4-8'), undefined);
			assert.strictEqual(matchModelReference(models, 'claude-haiku-4-5'), undefined);
		});

		test('a model family without a version is the newest released model of that family the account can use', () => {
			const models = [
				model('claude-opus-5'), model('claude-opus-5.5'), model('claude-sonnet-5.5'), model('gpt-4o-mini'),
				model('acme-pro-1'), model('acme-pro-2'), model('acme-pro-3', { policy: PolicyState.Disabled }), model('acme-pro-2-fast'),
				model('acme-lite-1'), model('acme-lite-2', { experimental: true }), model('acme-lab-1', { experimental: true }), model('acme-nightly', { experimental: true }),
				model('acme-max-1', { policy: PolicyState.Disabled }), model('acme-max-1-fast'), model('acme-chat-4o'), model('acme-chat-5', { policy: PolicyState.Disabled }),
				model('byok-dated', { byok: 'anthropic/Work/claude-haiku-4-20261001' }), model('byok-new', { byok: 'anthropic/Work/claude-haiku-4-5-20251001' }), model('byok-new-older', { byok: 'anthropic/Work/claude-haiku-4-5-20250901' }), model('byok-newest', { byok: 'anthropic/Work/claude-haiku-4-5-2025-11-01' }),
				model('byok-home', { byok: 'anthropic/Home/claude-haiku-4-5-20251001' }), model('byok-nested', { byok: 'openrouter/OpenRouter 2/aion-labs/aion-3.0' }), model('byok-attached-older', { byok: 'ollama/llama3' }), model('byok-attached', { byok: 'ollama/llama3.2' }),
			];
			const match = (reference: string) => {
				const result = matchModelReference(models, reference);
				return result?.kind === 'ambiguous' ? result.families ?? result.models.map(candidate => candidate.id) : result?.kind === 'experimental' ? { experimental: result.models.map(candidate => candidate.id) } : modelId(result);
			};
			assert.deepStrictEqual({
				opus: match('opus'),
				withVendorWord: match('claude-opus'),
				// Not the fast variant, and not the newest one, which policy turned off.
				newestUsable: match('pro'),
				variant: match('pro-fast'),
				// An experimental model is never a family's newest, and a family of only those picks none.
				newestReleased: match('lite'),
				onlyExperimental: match('lab'),
				experimentalById: match('acme-nightly'),
				// A family whose models are all turned off is not replaced by its fast variant: the caller reports it and tries the next model.
				allDisabled: match('max'),
				// A letter after a number is part of the version: `4o` is the family's version 4, used while policy has the newer one turned off.
				alphanumericVersion: match('chat'),
				// A snapshot's date is not part of its version: 4.5 is newer than 4, whenever each was made. A date is the same written together or apart.
				byokInGroup: match('anthropic/Work/haiku'),
				// The same family in two groups is two families, and an id's own path is written in full.
				byokInTwoGroups: match('anthropic/haiku'),
				byokNestedId: [match('openrouter/aion-labs/aion'), match('openrouter/aion')],
				// A version can be written onto the name.
				byokAttachedVersion: match('ollama/llama'),
				// A version asks for that model, so a missing one is not replaced by its family.
				missingVersion: match('claude-opus-7'),
				missingAlphanumericVersion: match('gpt-4o'),
				manyFamilies: match('claude'),
				unknown: match('gemini'),
			}, {
				opus: 'claude-opus-5.5',
				withVendorWord: 'claude-opus-5.5',
				newestUsable: 'acme-pro-2',
				variant: 'acme-pro-2-fast',
				newestReleased: 'acme-lite-1',
				onlyExperimental: { experimental: ['acme-lab-1'] },
				experimentalById: 'acme-nightly',
				allDisabled: 'acme-max-1',
				alphanumericVersion: 'acme-chat-4o',
				byokInGroup: 'byok-newest',
				byokInTwoGroups: ['anthropic/Work/claude-haiku', 'anthropic/Home/claude-haiku'],
				byokNestedId: ['byok-nested', undefined],
				byokAttachedVersion: 'byok-attached',
				missingVersion: undefined,
				missingAlphanumericVersion: undefined,
				manyFamilies: ['claude-opus', 'claude-sonnet'],
				unknown: undefined,
			});
			const result = resolveModelRouter(router([{ models: ['opus'], when: 'A.' }, { models: ['claude', 'lab', 'max', 'pro'], when: 'B.' }]), models);
			assert.deepStrictEqual({ routes: result.routes.map(r => [r.model.id, r.reference]), diagnostics: messages(result.diagnostics), skipped: result.skipped }, {
				routes: [['claude-opus-5.5', 'opus'], ['acme-pro-2', 'pro']],
				diagnostics: [
					'Route 2: `claude` matches more than one model family; use one of `claude-opus`, `claude-sonnet`.',
					'Route 2: `lab` matches only experimental models, which a family never picks; use the id of one, such as `acme-lab-1`.',
					'Route 2: acme-max-1 is disabled by policy.',
					'Route 2 uses `pro` because `claude` is not available.',
				],
				// The route found a model it can use, so its row has nothing to say about the others.
				skipped: [],
			});
		});

		test('reports a BYOK id that matches more than one model, and the full id picks one', () => {
			const models = [model('w', { byok: 'anthropic/Work/claude-haiku-4-5' }), model('h', { byok: 'anthropic/Home/claude-haiku-4-5' }), model('b')];
			assert.strictEqual(matchModelReference(models, 'anthropic/claude-haiku-4-5')?.kind, 'ambiguous');
			assert.strictEqual(modelId(matchModelReference(models, 'anthropic/Home/claude-haiku-4-5')), 'h');
			const result = resolveModelRouter(router([{ models: ['anthropic/claude-haiku-4-5'], when: 'A.' }, { models: ['b'], when: 'B.' }]), models);
			assert.deepStrictEqual(result.routes.map(r => r.model.id), ['b']);
			assert.ok(result.diagnostics[0].message.includes('`anthropic/Work/claude-haiku-4-5`, `anthropic/Home/claude-haiku-4-5`'));
			// The route is left out, with the ids that tell the two models apart.
			assert.deepStrictEqual(result.skipped.map(skip => [skip.index, skip.reason === 'unavailable' ? skip.unusable : skip.key]), [
				[0, [{ kind: 'ambiguousModel', reference: 'anthropic/claude-haiku-4-5', candidates: ['anthropic/Work/claude-haiku-4-5', 'anthropic/Home/claude-haiku-4-5'] }]],
			]);
		});

		test('uses fallbacks, skips policy-disabled and missing models, and never picks routing models', () => {
			const models = [model('auto'), model('model-router:other'), model('opus-5.5', { policy: PolicyState.Disabled }), model('opus-5'), model('sonnet')];
			const result = resolveModelRouter(router([
				{ models: ['opus-5.5', 'opus-5'], when: 'A.' },
				{ models: ['gone'], when: 'B.' },
				{ models: ['auto'], when: 'C.' },
				{ models: ['sonnet'], when: 'D.' },
			]), models);
			assert.deepStrictEqual(result.routes.map(r => [r.model.id, r.reference]), [['opus-5', 'opus-5'], ['sonnet', 'sonnet']]);
			assert.deepStrictEqual(messages(result.diagnostics), [
				'Route 1: opus-5.5 is disabled by policy.',
				'Route 1 uses `opus-5` because `opus-5.5` is not available.',
				'Route 2 (gone) is skipped: none of its models are available on this account.',
				'Route 3 (auto) is skipped: none of its models are available on this account.',
			]);
		});

		test('checks the effective fixed effort against the model', () => {
			const models = [model('a', { efforts: ['low', 'medium', 'high'] }), model('b', { efforts: ['low'] }), model('c')];
			const result = resolveModelRouter(router([
				{ models: ['a'], when: 'A.' },
				{ models: ['b'], when: 'B.' },
				{ models: ['c'], when: 'C.', effort: 'low' },
			], 'high'), models);
			assert.deepStrictEqual(result.routes.map(r => r.effort), ['high', undefined, undefined]);
			assert.deepStrictEqual(messages(result.diagnostics), [
				'Route 2: b doesn\'t support effort `high`; it supports `low`.',
				'Route 3: c has no reasoning effort setting, so effort `low` is ignored.',
			]);
		});

		test('a router\'s picker row lists its routes that have a model, with what the router sets each to', () => {
			const contextSizes = { type: 'number' as const, title: 'Context', enum: [200_000, 1_000_000] };
			const models = [model('a', { efforts: ['low', 'medium', 'high'] }), model('b', { efforts: ['low'] }), { ...model('c'), configSchema: { type: 'object' as const, properties: { [ContextSizeConfigKey]: contextSizes } } }];
			const routes: IModelRouter['routes'] = [
				{ models: ['a'], when: 'A.', name: 'build', effort: 'high' },
				{ models: ['b'], when: 'B.' },
				{ models: ['c'], when: 'C.', contextSize: 'long' },
				{ models: ['gone'], when: 'D.' },
			];
			const summarize = (candidate: IModelRouter) => summarizeModelRouterRoutes(candidate, resolveModelRouter(candidate, models).routes);
			// The routes are added to the router's row beside what it already carries.
			const row = { ...model('row'), _meta: withAgentModelRouterRoutesMeta({ other: 1 }, summarize(router(routes))) };
			assert.deepStrictEqual({
				chosen: readAgentModelRouterRoutesMeta(row),
				kept: row._meta?.other,
				effortOff: summarize(router(routes, 'off')),
				// Effort is chosen with the route, so it is not chosen when one route is left.
				oneRoute: summarize(router(routes.slice(1, 2))),
				// A row from another host lists only what reads as a route.
				malformed: readAgentModelRouterRoutesMeta({ ...model('row'), _meta: { 'vscode.chat.modelRouterRoutes': [{ model: 'A', modelId: 5, when: 4, effort: 3, contextTokens: -1 }, { name: 'x' }, 'y'] } }),
				otherModel: readAgentModelRouterRoutesMeta(model('row')),
			}, {
				chosen: [{ name: 'build', model: 'a', modelId: 'a', when: 'A.', effort: 'high' }, { model: 'b', modelId: 'b', when: 'B.', effort: 'auto' }, { model: 'c', modelId: 'c', when: 'C.', contextTokens: 1_000_000 }],
				kept: 1,
				effortOff: [{ name: 'build', model: 'a', modelId: 'a', when: 'A.' }, { model: 'b', modelId: 'b', when: 'B.' }, { model: 'c', modelId: 'c', when: 'C.', contextTokens: 1_000_000 }],
				oneRoute: [{ model: 'b', modelId: 'b', when: 'B.' }],
				malformed: [{ model: 'A' }],
				otherModel: [],
			});
		});

		test('falls back to the route `fallback` names, and to the first usable route when that one is left out', () => {
			const routes: IModelRouter['routes'] = [{ models: ['a'], when: 'A.' }, { models: ['b'], when: 'B.', name: 'quick' }, { models: ['gone'], when: 'C.' }];
			const resolve = (fallback?: number, of = routes) => {
				const candidate = { ...router(of), ...(fallback !== undefined ? { fallback } : {}) };
				const resolution = resolveModelRouter(candidate, [model('a'), model('b')]);
				// As a client reads the router's row.
				const row = readAgentModelRouterRoutesMeta({ ...model('row'), _meta: withAgentModelRouterRoutesMeta(undefined, summarizeModelRouterRoutes(candidate, resolution.routes, resolution.fallback)) });
				return { fallback: resolution.fallback?.model.id, marked: row.map((route, index) => isAgentModelRouterFallbackRoute(row, index)), warnings: messages(resolution.diagnostics).filter(message => message.includes('fallback')) };
			};
			// A route without a name that lands on an earlier route's model is that route.
			const sameModel = resolve(1, [{ models: ['a'], when: 'A.' }, { models: ['gone', 'a'], when: 'B.' }, { models: ['b'], when: 'C.' }]);
			assert.deepStrictEqual({ none: resolve(), named: resolve(1), leftOut: resolve(2), sameModel }, {
				none: { fallback: 'a', marked: [true, false], warnings: [] },
				named: { fallback: 'b', marked: [false, true], warnings: [] },
				leftOut: { fallback: 'a', marked: [true, false], warnings: ['Route 3 is the `fallback` and is skipped, so route 1 is used when no route clearly fits.'] },
				sameModel: { fallback: 'a', marked: [true, false], warnings: ['Route 2 is the `fallback` and runs on the same model as route 1, whose settings and guidance are used when no route clearly fits. Give it a `name` to keep its own.'] },
			});
		});

		test('a router that falls back to Copilot Fusion has it as its last route, where the account has it', () => {
			const fusion: IAgentModelInfo = { ...model('auto'), name: 'Copilot Fusion', configSchema: { type: 'object', properties: { tier: { type: 'string', title: 'Effort', enum: ['balance', 'hydrafusion'] } } }, _meta: withAgentModelFusionMeta(undefined) };
			const resolve = (fallback: IModelRouter['fallback'], auto: IAgentModelInfo) => {
				// One of the router's own routes is on a model the account does not have.
				const candidate: IModelRouter = { ...router([{ models: ['a'], when: 'A.', name: 'build' }, { models: ['gone'], when: 'B.' }]), fallback };
				const resolution = resolveModelRouter(candidate, [model('a'), auto]);
				return { routes: summarizeModelRouterRoutes(candidate, resolution.routes, resolution.fallback), fallback: resolution.fallback?.model.id, warnings: messages(resolution.diagnostics).filter(message => !message.includes('is skipped')) };
			};
			const build = { name: 'build', model: 'a', modelId: 'a', when: 'A.' };
			assert.deepStrictEqual({ high: resolve('copilot-fusion-high', fusion), max: resolve('copilot-fusion-max', fusion), auto: resolve('copilot-fusion', model('auto')) }, {
				// Copilot Fusion is one more to route between, so the one route that is left is not alone.
				high: { routes: [build, { model: 'Copilot Fusion', modelId: 'auto', effort: 'high', fallback: true }], fallback: 'auto', warnings: [] },
				// A level the account does not have is left to the service, and is not shown as the router's.
				max: { routes: [build, { model: 'Copilot Fusion', modelId: 'auto', fallback: true }], fallback: 'auto', warnings: ['`copilot-fusion-max` names a level of Copilot Fusion that is not available on this account, so Copilot Fusion runs at the level the service picks.'] },
				// Auto that the host does not present as Copilot Fusion is not it.
				auto: { routes: [build], fallback: 'a', warnings: ['Only 1 of this router\'s models is available, so there is nothing to route between.', 'Copilot Fusion is not available on this account, so route `build` is used when no route clearly fits.'] },
			});
		});

		test('warns about retiring models and when too few routes are left', () => {
			const result = resolveModelRouter(router([{ models: ['a'], when: 'A.' }, { models: ['gone'], when: 'B.' }]), [model('a', { retiring: 'Retires on Dec 1.' })]);
			assert.deepStrictEqual(result.routes[0].retiring, 'Retires on Dec 1.');
			assert.deepStrictEqual(messages(result.diagnostics), [
				'Route 1: a is being retired. Retires on Dec 1. Add a newer model to its `model` list.',
				'Route 2 (gone) is skipped: none of its models are available on this account.',
				'Only 1 of this router\'s models is available, so there is nothing to route between.',
			]);
		});

		test('resolves named routes by name, so two can run on the same model', () => {
			const named = router([
				{ models: ['a'], when: 'A.', name: 'feature' },
				{ models: ['gone', 'a'], when: 'B.', name: 'bug-fix' },
				{ models: ['gone'], when: 'C.', name: 'quick' },
				{ models: ['a'], when: 'D.' },
				// A pick of `a` could mean the route above or this one.
				{ models: ['b'], when: 'E.', name: 'a' },
			]);
			const result = resolveModelRouter(named, [model('a'), model('b')]);
			assert.deepStrictEqual({ routes: result.routes.map(resolved => [resolved.route.name, resolved.model.id]), diagnostics: messages(result.diagnostics), skipped: result.skipped.map(skip => [skip.route.name, skip.reason]) }, {
				routes: [['feature', 'a'], ['bug-fix', 'a'], [undefined, 'a']],
				diagnostics: [
					'Route `bug-fix` uses `a` because `gone` is not available.',
					'Route `quick` (gone) is skipped: none of its models are available on this account.',
					'Route `a` is skipped: `a` is the name of one route and the model of another.',
				],
				// A route that falls back to a later model is still used, so only the other two are left out.
				skipped: [['quick', 'unavailable'], ['a', 'sharedKey']],
			});
		});

		test('applies `context-size` only to models that offer a larger window', () => {
			const withLong = (id: string): IAgentModelInfo => ({ ...model(id), configSchema: { type: 'object', properties: { [ContextSizeConfigKey]: createContextSizeConfigSchemaPropertyFromLimits(200_000, 1_000_000)! } } });
			const route = (id: string, contextSize?: 'default' | 'long') => ({ models: [id], when: 'W.', ...(contextSize ? { contextSize } : {}) });
			const resolve = (candidate: IModelRouter, models: IAgentModelInfo[]) => {
				const result = resolveModelRouter(candidate, models);
				return { sizes: result.routes.map(resolved => resolved.contextSize), diagnostics: messages(result.diagnostics) };
			};
			assert.deepStrictEqual({
				routerDefault: resolve({ ...router([route('a'), route('b', 'default'), route('c')]), contextSize: 'long' }, [withLong('a'), withLong('b'), model('c')]),
				routeAsksWithoutOne: resolve(router([route('a', 'long'), route('c', 'long')]), [withLong('a'), model('c')]),
				noModelHasOne: resolve({ ...router([route('c'), route('d')]), contextSize: 'long' }, [model('c'), model('d')]),
			}, {
				routerDefault: { sizes: ['long', 'default', undefined], diagnostics: [] },
				routeAsksWithoutOne: { sizes: ['long', undefined], diagnostics: ['Route 2: c has one context size, so `context-size: long` is ignored.'] },
				noModelHasOne: { sizes: [undefined, undefined], diagnostics: ['None of this router\'s models has a larger context size, so `context-size: long` is ignored.'] },
			});
		});
	});
});
