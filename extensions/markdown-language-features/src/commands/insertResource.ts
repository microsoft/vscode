/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Utils } from 'vscode-uri';
import { Command } from '../commandManager';
import { createUriListSnippet, linkEditKind } from '../languageFeatures/copyFiles/shared';
import { mediaFileExtensions } from '../util/mimes';
import { MarkdownItEngine } from '../markdownEngine';
import { coalesce } from '../util/arrays';
import { getParentDocumentUri } from '../util/document';
import { Schemes } from '../util/schemes';
import { isMarkdownFile } from '../util/file';


export class InsertLinkFromWorkspace implements Command {
	public readonly id = 'markdown.editor.insertLinkFromWorkspace';

	public async execute(resources?: vscode.Uri[]) {
		const activeEditor = vscode.window.activeTextEditor;
		if (!activeEditor) {
			return;
		}

		resources ??= await vscode.window.showOpenDialog({
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			openLabel: vscode.l10n.t("Insert link"),
			title: vscode.l10n.t("Insert link"),
			defaultUri: getDefaultUri(activeEditor.document),
		});
		if (!resources) {
			return;
		}

		return insertLink(activeEditor, resources, false);
	}
}

export class InsertLinkToHeading implements Command {
	public readonly id = 'markdown.editor.insertLinkToHeading';

	constructor(private readonly engine: MarkdownItEngine) { }

	public async execute(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor || !isMarkdownFile(editor.document)) {
			return;
		}
		const { document, selections } = editor;
		const version = document.version;
		const headings = await this.engine.getHeadingLinks(document);
		if (!headings.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t("No linkable headings found in the current document."));
			return;
		}

		const heading = await vscode.window.showQuickPick(headings.map(heading => ({
			label: heading.text,
			description: vscode.l10n.t("Line {0}", heading.line + 1),
			heading,
		})), { placeHolder: vscode.l10n.t("Select a Markdown heading") });
		if (!heading || vscode.window.activeTextEditor !== editor || document.version !== version) {
			return;
		}

		const link = {
			uri: document.uri.with({ fragment: heading.heading.fragment }),
			str: `#${encodeURIComponent(heading.heading.fragment)}`,
		};
		const snippetEdits = coalesce(selections.map((selection, index) => {
			const snippet = createUriListSnippet(document.uri, [link], {
				linkKindHint: linkEditKind,
				placeholderText: document.getText(selection) || heading.heading.text,
				placeholderStartIndex: index + 1,
				preserveAbsoluteUris: true,
			});
			return snippet && new vscode.SnippetTextEdit(selection, snippet.snippet);
		}));
		const edit = new vscode.WorkspaceEdit();
		edit.set(document.uri, snippetEdits);
		await vscode.workspace.applyEdit(edit);
	}
}

export class InsertImageFromWorkspace implements Command {
	public readonly id = 'markdown.editor.insertImageFromWorkspace';

	public async execute(resources?: vscode.Uri[]) {
		const activeEditor = vscode.window.activeTextEditor;
		if (!activeEditor) {
			return;
		}

		resources ??= await vscode.window.showOpenDialog({
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: true,
			filters: {
				[vscode.l10n.t("Media")]: Array.from(mediaFileExtensions.keys())
			},
			openLabel: vscode.l10n.t("Insert image"),
			title: vscode.l10n.t("Insert image"),
			defaultUri: getDefaultUri(activeEditor.document),
		});
		if (!resources) {
			return;
		}

		return insertLink(activeEditor, resources, true);
	}
}

function getDefaultUri(document: vscode.TextDocument) {
	const docUri = getParentDocumentUri(document.uri);
	if (docUri.scheme === Schemes.untitled) {
		return vscode.workspace.workspaceFolders?.[0]?.uri;
	}
	return Utils.dirname(docUri);
}

async function insertLink(activeEditor: vscode.TextEditor, selectedFiles: readonly vscode.Uri[], insertAsMedia: boolean): Promise<void> {
	const edit = createInsertLinkEdit(activeEditor, selectedFiles, insertAsMedia);
	if (edit) {
		await vscode.workspace.applyEdit(edit);
	}
}

function createInsertLinkEdit(activeEditor: vscode.TextEditor, selectedFiles: readonly vscode.Uri[], insertAsMedia: boolean) {
	const snippetEdits = coalesce(activeEditor.selections.map((selection, i): vscode.SnippetTextEdit | undefined => {
		const selectionText = activeEditor.document.getText(selection);
		const snippet = createUriListSnippet(activeEditor.document.uri, selectedFiles.map(uri => ({ uri })), {
			linkKindHint: insertAsMedia ? 'media' : linkEditKind,
			placeholderText: selectionText,
			placeholderStartIndex: (i + 1) * selectedFiles.length,
			separator: insertAsMedia ? '\n' : ' ',
		});

		return snippet ? new vscode.SnippetTextEdit(selection, snippet.snippet) : undefined;
	}));
	if (!snippetEdits.length) {
		return;
	}

	const edit = new vscode.WorkspaceEdit();
	edit.set(activeEditor.document.uri, snippetEdits);
	return edit;
}
