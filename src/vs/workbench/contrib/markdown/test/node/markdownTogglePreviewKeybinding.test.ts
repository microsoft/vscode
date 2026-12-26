/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { KeybindingParser } from '../../../../../base/common/keybindingParser.js';
import { decodeKeybinding, Keybinding } from '../../../../../base/common/keybindings.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { ContextKeyExpr, ContextKeyExpression, ContextKeyValue } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { EditorAreaFocusContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';

interface IMarkdownManifest {
	readonly contributes: { readonly keybindings: readonly { readonly command: string; readonly key: string; readonly mac?: string; readonly when?: string }[] };
}

suite('Markdown - Toggle Preview keybinding', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const pasteAsText = 'editor.action.pasteAsText';
	const togglePreview = 'markdown.togglePreview';
	const previewEditor = 'vscode.markdown.preview.editor';

	const inEditorArea = { [EditorAreaFocusContext.key]: true };
	const inCodeEditor = { [EditorContextKeys.focus.key]: true };
	const inChatInput = { ...inCodeEditor, [ChatContextKeys.inChatInput.key]: true, [ChatContextKeys.inputHasFocus.key]: true };
	const resource = (languageId: string) => ({ [ResourceContextKey.LangId.key]: languageId });
	const previewActive = { ...resource('markdown'), activeCustomEditorId: previewEditor };

	/** The context keys in effect at the focused element, per place the key can be pressed. */
	const surfaces: Record<string, Record<string, ContextKeyValue>> = {
		markdownTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('markdown') },
		promptTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('prompt') },
		instructionsTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('instructions') },
		agentTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('chatagent') },
		skillTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('skill') },
		markdownPreview: { ...inEditorArea, ...previewActive },
		// Outside the editor groups the resource and custom editor keys are those of the active editor
		chatViewInputWithMarkdownActive: { ...inChatInput, ...resource('markdown') },
		chatViewInputWithPreviewActive: { ...inChatInput, ...previewActive },
		chatEditorInput: { ...inEditorArea, ...inChatInput },
		inlineChatInputInMarkdownTextEditor: { ...inEditorArea, ...inChatInput, ...resource('markdown') },
		agentsWindowChatInputWithMarkdownActive: { ...inChatInput, ...resource('markdown'), isSessionsWindow: true },
		agentsWindowChatInputWithPreviewActive: { ...inChatInput, ...previewActive, isSessionsWindow: true },
		sourceControlInputWithMarkdownActive: { ...inCodeEditor, ...resource('markdown'), sideBarFocus: true },
		explorerWithPreviewActive: { ...previewActive, sideBarFocus: true },
		terminalWithMarkdownActive: { ...resource('markdown'), terminalFocus: true },
		terminalEditorBesidePreview: { ...inEditorArea, activeCustomEditorId: previewEditor, terminalFocus: true },
		markdownNotebookCell: { ...inEditorArea, ...inCodeEditor, ...resource('markdown'), notebookEditorFocused: true },
		typeScriptTextEditor: { ...inEditorArea, ...inCodeEditor, ...resource('typescript') },
	};

	test('toggles the preview only from a Markdown document or its preview, and leaves the key to paste as text in chat inputs', async () => {
		const manifestPath = join(FileAccess.asFileUri('').fsPath, '..', 'extensions', 'markdown-language-features', 'package.json');
		const manifest: IMarkdownManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
		const contributed = manifest.contributes.keybindings.filter(keybinding => keybinding.command === togglePreview);
		assert.strictEqual(contributed.length, 1);
		const [toggle] = contributed;

		const commandsOn = (os: OperatingSystem) => {
			const item = (keybinding: Keybinding | null, command: string, when: ContextKeyExpression | undefined, isBuiltinExtension: boolean) => {
				const [resolved] = USLayoutResolvedKeybinding.resolveKeybinding(keybinding!, os);
				return new ResolvedKeybindingItem(resolved, command, undefined, when, true, null, isBuiltinExtension);
			};
			// Chat's rule as registered by core; a built-in extension's keybinding comes after it and so wins when both apply.
			const chatPaste = item(decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyV, os), pasteAsText, ChatContextKeys.inputHasFocus, false);
			const markdownToggle = item(KeybindingParser.parseKeybinding(os === OperatingSystem.Macintosh && toggle.mac ? toggle.mac : toggle.key), togglePreview, ContextKeyExpr.deserialize(toggle.when), true);
			const resolver = new KeybindingResolver([chatPaste, markdownToggle], [], () => { });
			const [chord] = markdownToggle.chords;

			return Object.fromEntries(Object.entries(surfaces).map(([surface, values]) => {
				const result = resolver.resolve({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined }, [], chord);
				return [surface, result.kind === ResultKind.KbFound ? result.commandId : null];
			}));
		};

		const expected = {
			markdownTextEditor: togglePreview,
			promptTextEditor: togglePreview,
			instructionsTextEditor: togglePreview,
			agentTextEditor: togglePreview,
			skillTextEditor: togglePreview,
			markdownPreview: togglePreview,
			chatViewInputWithMarkdownActive: pasteAsText,
			chatViewInputWithPreviewActive: pasteAsText,
			chatEditorInput: pasteAsText,
			inlineChatInputInMarkdownTextEditor: pasteAsText,
			agentsWindowChatInputWithMarkdownActive: pasteAsText,
			agentsWindowChatInputWithPreviewActive: pasteAsText,
			sourceControlInputWithMarkdownActive: null,
			explorerWithPreviewActive: null,
			terminalWithMarkdownActive: null,
			terminalEditorBesidePreview: null,
			markdownNotebookCell: null,
			typeScriptTextEditor: null,
		};
		assert.deepStrictEqual({
			windows: commandsOn(OperatingSystem.Windows),
			linux: commandsOn(OperatingSystem.Linux),
			macOS: commandsOn(OperatingSystem.Macintosh),
		}, { windows: expected, linux: expected, macOS: expected });
	});
});
