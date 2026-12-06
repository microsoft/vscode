/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseTermDefinitions, TermTable } from '../../common/markedTermsExtension.js';

suite('Markdown Terms', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function annotate(terms: string, latex: string): string {
		const table = new TermTable();
		parseTermDefinitions(terms).forEach(d => table.add(d));
		return table.annotateLatex(latex);
	}

	test('parses definitions with optional math and continuation lines', () => {
		assert.deepStrictEqual(parseTermDefinitions('p0: p-value under $H_0$\n  computed from $t$\nxbar = $\\bar{x}$: Sample mean'), [
			{ id: 'p0', latex: undefined, description: 'p-value under $H_0$\ncomputed from $t$' },
			{ id: 'xbar', latex: '\\bar{x}', description: 'Sample mean' },
		]);
	});

	test('annotates bases and scripts as separate terms', () => {
		assert.deepStrictEqual({
			script: annotate('b = $b$: exponent', 'a^b'),
			both: annotate('a = $a$: base\nb = $b$: exponent', 'a^b + a'),
			commandScript: annotate('l = $\\lambda$: rate', 'e^\\lambda'),
		}, {
			script: 'a^{\\term{b}{b}}',
			both: '{\\term{a}{a}}^{\\term{b}{b}} + {\\term{a}{a}}',
			commandScript: 'e^{\\term{l}{\\lambda}}',
		});
	});

	test('matches subexpressions regardless of braces and spacing, and nests smaller terms', () => {
		assert.deepStrictEqual({
			braces: annotate('xbar = $\\bar{x}$: mean', '\\bar x - \\bar{x}'),
			nested: annotate('xi = $x_i$: sample\nx = $x$: variable\ni = $i$: index', 'x_i^2'),
			sqrt: annotate('n = $n$: size\nse = $s/\\sqrt{n}$: standard error', '\\frac{d}{s / \\sqrt{n}}'),
		}, {
			braces: '{\\term{xbar}{\\bar x}} - {\\term{xbar}{\\bar{x}}}',
			nested: '{\\term{xi}{{\\term{x}{x}}_{\\term{i}{i}}}}^2',
			sqrt: '\\frac{d}{{\\term{se}{s / \\sqrt{\\term{n}{{n}}}}}}',
		});
	});

	test('does not annotate inside text, delimiters, or across script boundaries', () => {
		assert.deepStrictEqual({
			text: annotate('x = $x$: variable', '\\text{x} + \\max x'),
			delimiter: annotate('p = $($: paren', '\\left( x \\right)'),
			scriptPrefix: annotate('bc = $bc$: product', 'a^bc'),
		}, {
			text: '\\text{x} + \\max {\\term{x}{x}}',
			delimiter: '\\left( x \\right)',
			scriptPrefix: 'a^bc',
		});
	});

	test('renders occurrences as marker colors and turns them into occurrence attributes', () => {
		const table = new TermTable();
		parseTermDefinitions('n = $n$: size').forEach(d => table.add(d));
		const latex = table.prepareLatex('\\term{se}{s / \\sqrt{n}}');
		const html = table.replaceMarkerColors('<span style="color:#7e5000;">s</span><span class="x" style="margin-right:1em;color:#7e5001;">n</span><mstyle mathcolor="#7e5001"></mstyle>');
		assert.deepStrictEqual({
			latex,
			html,
			occurrences: [table.getOccurrence(0), table.getOccurrence(1)],
			userMarkerColor: table.prepareLatex('\\textcolor{#7E5001}{n}'),
		}, {
			latex: '\\textcolor{#7e5000}{s / \\sqrt{\\textcolor{#7e5001}{{n}}}}',
			html: '<span data-term-occ="0">s</span><span class="x" style="margin-right:1em;" data-term-occ="1">n</span><mstyle></mstyle>',
			occurrences: [{ id: 'se', parent: undefined }, { id: 'n', parent: 0 }],
			userMarkerColor: '\\textcolor{#7E5001}{n}',
		});
	});
});
