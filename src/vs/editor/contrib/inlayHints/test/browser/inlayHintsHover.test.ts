/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { Range } from '../../../../common/core/range.js';
import { InlayHintsProvider } from '../../../../common/languages.js';
import { withTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { InlayHintAnchor, InlayHintItem } from '../../browser/inlayHints.js';
import { RenderedInlayHintLabelPart } from '../../browser/inlayHintsController.js';
import { InlayHintsHover, InlayHintsHoverAnchor } from '../../browser/inlayHintsHover.js';

suite('Inlay Hints Hover', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('anchors on different hints of one editor differ', () => {
		withTestCodeEditor('first(1)\nsecond(2)', {}, (editor, _viewModel, instantiationService) => {
			instantiationService.set(IMarkdownRendererService, new MarkdownRendererService(NullOpenerService, new TestConfigurationService()));
			const owner = instantiationService.createInstance(InlayHintsHover, editor);
			const provider: InlayHintsProvider = { provideInlayHints: () => undefined };
			const hint = (label: string, lineNumber: number, column: number) => new InlayHintItem(
				{ label, position: { lineNumber, column } },
				new InlayHintAnchor(new Range(lineNumber, column, lineNumber, column), 'before'),
				provider
			);
			const anchor = (item: InlayHintItem) => new InlayHintsHoverAnchor(new RenderedInlayHintLabelPart(item, 0), owner, undefined, undefined);

			const alpha = hint('alpha:', 1, 7);
			const beta = hint('beta:', 2, 8);

			assert.deepStrictEqual({
				sameHint: anchor(alpha).equals(anchor(alpha)),
				otherHint: anchor(alpha).equals(anchor(beta)),
			}, {
				sameHint: true,
				otherHint: false,
			});
		});
	});
});
