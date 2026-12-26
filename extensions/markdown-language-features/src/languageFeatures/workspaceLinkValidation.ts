/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as l10n from '@vscode/l10n';
import * as vscode from 'vscode';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { DiagnosticOptions, IWorkspace } from 'vscode-markdown-languageservice';
import { URI } from 'vscode-uri';
import { InMemoryDocument } from '../client/inMemoryDocument';
import { VsCodeMdWorkspace } from '../client/workspace';
import { Command } from '../commandManager';
import { IMdParser } from '../markdownEngine';
import { looksLikeMarkdownPath, markdownFileExtensions, markdownFileGlob } from '../util/file';

interface LinkProblem extends vscode.QuickPickItem {
	readonly uri: vscode.Uri;
	readonly range: vscode.Range;
}

export class ValidateWorkspaceLinks implements Command {
	public readonly id = 'markdown.validateWorkspaceLinks';

	readonly #parser: IMdParser;

	constructor(parser: IMdParser) {
		this.#parser = parser;
	}

	public async execute(folder?: vscode.Uri): Promise<void> {
		const result = await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Validating Markdown links'),
			cancellable: true,
		}, (progress, token) => validateWorkspaceLinks(this.#parser, folder, progress, token));

		if (!result) {
			return;
		}
		if (result.skipped) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Could not read {0} Markdown file(s).', result.skipped));
		}
		if (!result.problems.length) {
			if (!result.skipped) {
				void vscode.window.showInformationMessage(result.fileCount
					? vscode.l10n.t('No Markdown link problems found.')
					: vscode.l10n.t('No Markdown files found.'));
			}
			return;
		}

		const picked = await vscode.window.showQuickPick(result.problems, {
			placeHolder: vscode.l10n.t('Select a Markdown link problem to open it'),
			matchOnDescription: true,
		});
		if (picked) {
			const document = await vscode.workspace.openTextDocument(picked.uri);
			await vscode.window.showTextDocument(document, { selection: document.validateRange(picked.range) });
		}
	}
}

export async function validateWorkspaceLinks(
	parser: IMdParser,
	folder: vscode.Uri | undefined,
	progress: vscode.Progress<{ increment: number }>,
	token: vscode.CancellationToken,
): Promise<{ problems: LinkProblem[]; fileCount: number; skipped: number } | undefined> {
	const pattern = folder ? new vscode.RelativePattern(folder, markdownFileGlob) : markdownFileGlob;
	const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**', undefined, token);
	if (token.isCancellationRequested) {
		return undefined;
	}
	if (!files.length) {
		return { problems: [], skipped: 0, fileCount: 0 };
	}

	const md = await import('vscode-markdown-languageservice');
	if (vscode.l10n.bundle) {
		l10n.config({ contents: vscode.l10n.bundle });
	}
	// The scan owns its document cache and does not subscribe to language service diagnostics.
	const documents = new VsCodeMdWorkspace();
	const noEvent = () => new vscode.Disposable(() => { });
	const openMarkdownDocument: IWorkspace['openMarkdownDocument'] = async resource => {
		const doc = await documents.getOrLoadMarkdownDocument(vscode.Uri.parse(resource.toString()));
		return doc && TextDocument.create(resource.toString(), 'markdown', doc.version, doc.getText());
	};
	const service = md.createLanguageService({
		workspace: {
			workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map(folder => URI.parse(folder.uri.toString())),
			onDidChangeMarkdownDocument: noEvent,
			onDidCreateMarkdownDocument: noEvent,
			onDidDeleteMarkdownDocument: noEvent,
			async getAllMarkdownDocuments() {
				const workspaceDocuments = await Promise.all(files.map(uri => openMarkdownDocument(URI.parse(uri.toString()))));
				return workspaceDocuments.filter(doc => doc !== undefined);
			},
			hasMarkdownDocument: resource => looksLikeMarkdownPath(vscode.Uri.parse(resource.toString())),
			openMarkdownDocument,
			async stat(resource) {
				try {
					const { type } = await vscode.workspace.fs.stat(vscode.Uri.parse(resource.toString()));
					return { isDirectory: !!(type & vscode.FileType.Directory) };
				} catch {
					return undefined;
				}
			},
			async readDirectory(resource) {
				const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.parse(resource.toString()));
				return entries.map(([name, type]) => [name, { isDirectory: !!(type & vscode.FileType.Directory) }] as const);
			},
		},
		parser: {
			slugifier: parser.slugifier,
			// Use -1 so the parser's single-entry token cache never reuses stale tokens
			// for unopened files, which all report version 0.
			tokenize: document => parser.tokenize(new InMemoryDocument(vscode.Uri.parse(document.uri), document.getText(), -1)),
		},
		logger: { level: md.LogLevel.Off, log() { } },
		markdownFileExtensions,
	});

	try {
		const problems: LinkProblem[] = [];
		let skipped = 0;
		files.sort((a, b) => a.toString().localeCompare(b.toString()));
		const batchSize = 8;
		for (let index = 0; index < files.length && !token.isCancellationRequested; index += batchSize) {
			const batch = files.slice(index, index + batchSize);
			const results = await Promise.all(batch.map(async uri => {
				const doc = await openMarkdownDocument(URI.parse(uri.toString()));
				if (!doc) {
					skipped++;
					return [];
				}
				const diagnostics = await service.computeDiagnostics(doc, getValidationOptions(uri, md.DiagnosticLevel), token);
				return diagnostics.map(diagnostic => {
					const { start, end } = diagnostic.range;
					const range = new vscode.Range(start.line, start.character, end.line, end.character);
					return {
						uri,
						range,
						label: diagnostic.message,
						description: `${vscode.workspace.asRelativePath(uri)}:${start.line + 1}`,
					};
				}).sort((a, b) => a.range.start.compareTo(b.range.start));
			}));
			for (const result of results) {
				for (const problem of result) {
					problems.push(problem);
				}
			}
			progress.report({ increment: 100 * batch.length / files.length });
		}
		return token.isCancellationRequested ? undefined : { problems, skipped, fileCount: files.length };
	} finally {
		service.dispose();
		documents.dispose();
	}
}

function getValidationOptions(uri: vscode.Uri, levels: typeof import('vscode-markdown-languageservice').DiagnosticLevel): DiagnosticOptions {
	type Level = import('vscode-markdown-languageservice').DiagnosticLevel;
	const config = vscode.workspace.getConfiguration('markdown.validate', uri);
	const fragmentLinks = config.get<Level>('fragmentLinks.enabled', levels.warning);
	const markdownFragments = config.get<Level | 'inherit'>('fileLinks.markdownFragmentLinks', 'inherit');
	return {
		validateReferences: config.get('referenceLinks.enabled', levels.warning),
		validateFragmentLinks: fragmentLinks,
		validateFileLinks: config.get('fileLinks.enabled', levels.warning),
		validateMarkdownFileLinkFragments: markdownFragments === 'inherit' ? fragmentLinks : markdownFragments,
		validateUnusedLinkDefinitions: config.get('unusedLinkDefinitions.enabled', levels.hint),
		validateDuplicateLinkDefinitions: config.get('duplicateLinkDefinitions.enabled', levels.warning),
		ignoreLinks: config.get('ignoredLinks', []),
	};
}
