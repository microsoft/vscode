/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { Position } from '../../../../common/core/position.js';
import { computeLinks } from '../../../../common/languages/linkComputer.js';
import { ILanguageFeaturesService } from '../../../../common/services/languageFeatures.js';
import { createCodeEditorServices, instantiateTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { instantiateTextModel } from '../../../../test/common/testTextModel.js';
import { LinkDetector } from '../../browser/links.js';

suite('LinkDetector', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const [link, expected] of [
		['file:///./readme.md', 'vscode-remote://test/project/src/readme.md'],
		['file:///./readme.md?preview#L73', 'vscode-remote://test/project/src/readme.md?preview#L73'],
		['file://./readme.md', 'vscode-remote://test/project/src/readme.md'],
		['file:///absolute/readme.md', 'file:///absolute/readme.md'],
	]) {
		test(`open ${link} from a remote editor`, async () => {
			const services = createCodeEditorServices(disposables);
			const opened = new DeferredPromise<string>();
			services.stub(IOpenerService, {
				async open(resource) {
					await opened.complete(resource.toString());
					return true;
				}
			});
			const uri = URI.parse('vscode-remote://test/project/src/example.ts?source#L2');
			const model = disposables.add(instantiateTextModel(services, `// ${link}`, null, {}, uri));
			const editor = disposables.add(instantiateTestCodeEditor(services, model));
			disposables.add(services.get(ILanguageFeaturesService).linkProvider.register('*', {
				provideLinks: model => ({ links: computeLinks(model) })
			}));

			const detector = disposables.add(services.createInstance(LinkDetector, editor));
			const position = new Position(1, 4);
			await Event.toPromise(Event.filter(model.onDidChangeDecorations, () => !!detector.getLinkOccurrence(position)));
			const occurrence = detector.getLinkOccurrence(position);
			assert.ok(occurrence);
			detector.openLinkOccurrence(occurrence, false, true);
			assert.strictEqual(await opened.p, expected);
		});
	}
});
