/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Context, CreateRule, ESTree, RuleMeta, Scope, Variable, Visitor } from '@oxlint/plugins';

type Binding = 'sinon' | 'sandbox' | 'createSandbox' | 'useFakeTimers';

function memberBinding(owner: Binding | undefined, name: string | undefined): Binding | undefined {
	if ((owner === 'sinon' || owner === 'sandbox') && name === 'useFakeTimers') {
		return 'useFakeTimers';
	}
	return owner === 'sinon' && name === 'createSandbox' ? 'createSandbox' : undefined;
}

function propertyName(node: ESTree.Node, computed = false): string | undefined {
	if (!computed && node.type === 'Identifier') {
		return node.name;
	}
	return node.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined;
}

function unwrap(node: ESTree.Node): ESTree.Node {
	while (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion' || node.type === 'TSNonNullExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'ChainExpression') {
		node = node.expression;
	}
	return node;
}

export default new class NoUnrestrictedFakeTimers implements CreateRule {

	readonly meta: RuleMeta = {
		type: 'problem',
		docs: { description: 'Keep real animation frames when installing Sinon fake timers in browser tests.' },
		messages: {
			explicit: 'Specify a non-empty `toFake` list containing only the APIs this test needs, e.g. { toFake: [\'setTimeout\', \'clearTimeout\'] }. Local const configs/lists and spreads are supported; dynamic lists must be made statically checkable. Sinon defaults include RAF: restoring discards pending frames and can strand dom.ts\'s animFrameRequested, hanging later suites. See #352995/#353285 and #353489/#353546.',
			animationFrame: 'Keep requestAnimationFrame and cancelAnimationFrame real. Restoring fake RAF discards queued callbacks and can strand dom.ts\'s animFrameRequested, hanging later suites. Remove RAF from `toFake`. See #352995/#353285 and #353489/#353546.',
		},
		schema: [],
	};

	create(context: Context): Visitor {
		function variableOf(node: ESTree.Node & { type: 'Identifier' }): Variable | undefined {
			for (let scope: Scope | null = context.sourceCode.getScope(node); scope; scope = scope.upper) {
				const variable = scope.set.get(node.name);
				if (variable) {
					return variable;
				}
			}
			return undefined;
		}

		function binding(node: ESTree.Node, seen = new Set<Variable>()): Binding | undefined {
			node = unwrap(node);
			if (node.type === 'Identifier') {
				const variable = variableOf(node);
				if (!variable || seen.has(variable)) {
					return undefined;
				}
				seen.add(variable);
				for (const definition of variable.defs) {
					const declaration = definition.node;
					if (declaration.type === 'ImportDefaultSpecifier' || declaration.type === 'ImportNamespaceSpecifier' || declaration.type === 'ImportSpecifier') {
						if (declaration.parent.type !== 'ImportDeclaration' || declaration.parent.source.value !== 'sinon') {
							return undefined;
						}
						if (declaration.type !== 'ImportSpecifier') {
							return 'sinon';
						}
						const name = propertyName(declaration.imported);
						return name === 'useFakeTimers' || name === 'createSandbox' ? name : undefined;
					}
					if (declaration.type === 'VariableDeclarator' && declaration.init) {
						const owner = binding(declaration.init, new Set(seen));
						if (declaration.id.type === 'ObjectPattern') {
							const entry = declaration.id.properties.find(entry => entry.type === 'Property' && entry.value.type === 'Identifier' && entry.value.name === node.name);
							return entry?.type === 'Property' ? memberBinding(owner, propertyName(entry.key, entry.computed)) : undefined;
						}
						if (owner) {
							return owner;
						}
					}
				}
				// Sandboxes are often assigned in setup rather than at declaration.
				for (const reference of variable.references) {
					if (reference.isWrite() && reference.writeExpr && binding(reference.writeExpr, new Set(seen)) === 'sandbox') {
						return 'sandbox';
					}
				}
			}
			if (node.type === 'MemberExpression') {
				const key = node.computed ? constant(node.property) : node.property;
				return memberBinding(binding(node.object, seen), key && propertyName(key, node.computed));
			}
			if (node.type === 'CallExpression' && binding(node.callee, seen) === 'createSandbox') {
				return 'sandbox';
			}
			return undefined;
		}

		function constant(node: ESTree.Node, seen = new Set<Variable>()): ESTree.Node | undefined {
			node = unwrap(node);
			if (node.type !== 'Identifier') {
				return node;
			}
			const variable = variableOf(node);
			if (!variable || seen.has(variable)) {
				return undefined;
			}
			seen.add(variable);
			// A const binding is not enough when its array/object is subsequently mutated.
			if (variable.references.some(reference => {
				let target: ESTree.Node = reference.identifier;
				while (target.parent?.type === 'MemberExpression' && target.parent.object === target) {
					target = target.parent;
				}
				const parent = target.parent;
				return parent?.type === 'AssignmentExpression' && parent.left === target
					|| parent?.type === 'UpdateExpression'
					|| parent?.type === 'UnaryExpression' && parent.operator === 'delete'
					|| parent?.type === 'CallExpression' && parent.callee === target && target.type === 'MemberExpression';
			})) {
				return undefined;
			}
			const declaration = variable.defs[0]?.node;
			if (declaration?.type !== 'VariableDeclarator' || declaration.parent.type !== 'VariableDeclaration' || declaration.parent.kind !== 'const' || !declaration.init) {
				return undefined;
			}
			if (declaration.id.type === 'ObjectPattern') {
				const entry = declaration.id.properties.find(entry => entry.type === 'Property' && entry.value.type === 'Identifier' && entry.value.name === node.name);
				const name = entry?.type === 'Property' ? propertyName(entry.key, entry.computed) : undefined;
				const value = name && property(declaration.init, name, new Set(), seen);
				return value ? constant(value, seen) : undefined;
			}
			return declaration.id.type === 'Identifier' ? constant(declaration.init, seen) : undefined;
		}

		/** `null` means absent; `undefined` means an unknown property or spread could supply it. */
		function property(node: ESTree.Node, name: string, seen = new Set<ESTree.Node>(), variables = new Set<Variable>()): ESTree.Node | null | undefined {
			const value = constant(node, new Set(variables));
			if (value?.type !== 'ObjectExpression' || seen.has(value)) {
				return undefined;
			}
			seen.add(value);
			for (const entry of [...value.properties].reverse()) {
				if (entry.type === 'SpreadElement') {
					const result = property(entry.argument, name, new Set(seen), variables);
					if (result !== null) {
						return result;
					}
				} else {
					const key = entry.computed ? constant(entry.key) : entry.key;
					const keyName = key && propertyName(key, entry.computed);
					if (keyName === undefined) {
						return undefined;
					}
					if (keyName === name) {
						return entry.kind === 'init' ? entry.value : undefined;
					}
				}
			}
			return null;
		}

		function timerNames(node: ESTree.Node, seen = new Set<ESTree.Node>()): string[] | undefined {
			const value = constant(node);
			if (value?.type !== 'ArrayExpression' || seen.has(value)) {
				return undefined;
			}
			seen.add(value);
			const names: string[] = [];
			for (const element of value.elements) {
				if (element?.type === 'SpreadElement') {
					const spread = timerNames(element.argument, new Set(seen));
					if (!spread) {
						return undefined;
					}
					names.push(...spread);
				} else {
					const item = element && constant(element);
					if (item?.type !== 'Literal' || typeof item.value !== 'string') {
						return undefined;
					}
					names.push(item.value);
				}
			}
			return names;
		}

		let hasSinon = false;
		const calls: ESTree.CallExpression[] = [];

		function validateTimers(call: ESTree.CallExpression, options: ESTree.Node | undefined): void {
			const toFake = options && property(options, 'toFake');
			const names = toFake && timerNames(toFake);
			if (!names?.length) {
				context.report({ node: call, messageId: 'explicit' });
			} else if (names.includes('requestAnimationFrame') || names.includes('cancelAnimationFrame')) {
				context.report({ node: call, messageId: 'animationFrame' });
			}
		}

		return {
			ImportDeclaration: node => { hasSinon ||= node.source.value === 'sinon'; },
			CallExpression: node => {
				if (node.callee.type === 'Identifier' || node.callee.type === 'MemberExpression' && (node.callee.computed || ['useFakeTimers', 'createSandbox'].includes(propertyName(node.callee.property) ?? ''))) {
					calls.push(node);
				}
			},
			'Program:exit': () => {
				if (!hasSinon) {
					return;
				}
				for (const call of calls) {
					const method = binding(call.callee);
					if (method === 'useFakeTimers') {
						validateTimers(call, call.arguments[0]);
					} else if (method === 'createSandbox' && call.arguments[0]) {
						const timerOptions = property(call.arguments[0], 'useFakeTimers');
						if (timerOptions === null) {
							continue;
						}
						const value = timerOptions && constant(timerOptions);
						if (value?.type === 'Literal' && !value.value) {
							continue;
						}
						validateTimers(call, timerOptions ?? undefined);
					}
				}
			},
		};
	}
};
