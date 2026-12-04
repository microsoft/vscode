/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Context, CreateRule, ESTree, RuleMeta, Visitor } from '@oxlint/plugins';

type Literal = Extract<ESTree.Node, { type: 'Literal' }>;
type TemplateElement = Extract<ESTree.Node, { type: 'TemplateElement' }>;

/**
 * Reports regular expressions, and strings or template literals that build one, that match
 * a full Git object ID of 40 characters without also matching one of 64. Git object IDs have
 * 40 hexadecimal characters in SHA-1 repositories and 64 in SHA-256 repositories.
 */
export default new class NoSha1OnlyObjectIdPattern implements CreateRule {

	readonly meta: RuleMeta = {
		messages: {
			sha1Only: 'This pattern only matches 40 character (SHA-1) Git object IDs. SHA-256 repositories use 64 characters, so match both, for example with (?:[0-9a-f]{64}|[0-9a-f]{40}).',
		},
		schema: false,
	};

	create(context: Context): Visitor {
		function check(node: Literal | TemplateElement, text: string | null): void {
			if (text?.includes('{40}') && !text.includes('{64}')) {
				context.report({ node, messageId: 'sha1Only' });
			}
		}

		return {
			Literal: (node: Literal) => check(node, node.raw),
			TemplateElement: (node: TemplateElement) => check(node, node.value.raw),
		};
	}
};
