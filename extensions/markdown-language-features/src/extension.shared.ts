/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { MdLanguageClient } from './client/client';
import { CommandManager } from './commandManager';
import { registerMarkdownCommands } from './commands/index';
import { registerPasteUrlSupport } from './languageFeatures/copyFiles/pasteUrlProvider';
import { registerResourceDropOrPasteSupport } from './languageFeatures/copyFiles/dropOrPasteResource';
import { registerDiagnosticSupport } from './languageFeatures/diagnostics';
import { registerFindFileReferenceSupport } from './languageFeatures/fileReferences';
import { registerUpdateLinksOnRename } from './languageFeatures/linkUpdater';
import { ILogger } from './logging';
import { IMdParser, MarkdownItEngine } from './markdownEngine';
import { MarkdownContributionProvider } from './markdownExtensions';
import { MarkdownEditorProvider } from './preview/markdownEditorProvider';
import { createSharedLinkPresentationService, registerLinkPresentationProvider } from './preview/linkPresentation/linkPresentationService';
import { MdDocumentRenderer } from './preview/documentRenderer';
import { MarkdownPreviewManager } from './preview/previewManager';
import { ExtensionContentSecurityPolicyArbiter } from './preview/security';
import { loadDefaultTelemetryReporter } from './telemetryReporter';
import { MdLinkOpener } from './util/openDocumentLink';
import { registerUpdatePastedLinks } from './languageFeatures/updateLinksOnPaste';
import { ValidateWorkspaceLinks } from './languageFeatures/workspaceLinkValidation';
import { markdownLanguageIds } from './util/file';

let flushOnDeactivate: (() => Promise<void>) | undefined;

/**
 * The extension host awaits this on window close or reload, before it disposes the
 * subscriptions, so the telemetry of open Markdown editors is flushed.
 */
export async function deactivate(): Promise<void> {
	await flushOnDeactivate?.();
}

export function activateShared(
	context: vscode.ExtensionContext,
	client: MdLanguageClient,
	engine: MarkdownItEngine,
	logger: ILogger,
	contributions: MarkdownContributionProvider,
) {
	const telemetryReporter = loadDefaultTelemetryReporter(context.extension);

	const cspArbiter = new ExtensionContentSecurityPolicyArbiter(context.globalState, context.workspaceState);
	const commandManager = new CommandManager();

	const opener = new MdLinkOpener(client);

	const contentProvider = new MdDocumentRenderer(engine, context, cspArbiter, contributions, logger);
	const previewManager = new MarkdownPreviewManager(contentProvider, logger, contributions, opener, context.workspaceState);
	context.subscriptions.push(previewManager);

	context.subscriptions.push(registerMarkdownLanguageFeatures(client, commandManager, engine));
	context.subscriptions.push(registerMarkdownCommands(commandManager, previewManager, telemetryReporter, cspArbiter, engine));

	const linkPresentationService = createSharedLinkPresentationService(logger);
	context.subscriptions.push(
		linkPresentationService,
		registerLinkPresentationProvider(linkPresentationService),
		vscode.window.onDidChangeWindowState(event => {
			if (event.focused) {
				linkPresentationService.refresh();
			}
		}),
	);

	const markdownEditorProvider = new MarkdownEditorProvider(
		context.extensionUri,
		context.globalState,
		opener,
		contributions,
		logger,
		(href, fromResource) => linkPresentationService.openLink(href, fromResource),
		telemetryReporter,
	);
	context.subscriptions.push(markdownEditorProvider);
	// Subscriptions are disposed in order: keep the reporter alive until the Markdown editor
	// has reported its open sessions, in case `deactivate` did not run.
	context.subscriptions.push(telemetryReporter);
	flushOnDeactivate = async () => {
		markdownEditorProvider.endTelemetrySessions();
		await telemetryReporter.dispose();
	};
	context.subscriptions.push(registerMarkdownEditorCommands(context, markdownEditorProvider));
	context.subscriptions.push(vscode.window.registerCustomEditorProvider(
		MarkdownEditorProvider.viewType,
		markdownEditorProvider,
		{
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: true,
		}));

	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(() => {
		previewManager.updateConfiguration();
	}));
}

function registerMarkdownEditorCommands(
	context: vscode.ExtensionContext,
	provider: MarkdownEditorProvider,
): vscode.Disposable {
	const contributions = context.extension.packageJSON.contributes as {
		readonly commands?: readonly {
			readonly command?: unknown;
			readonly $generated?: unknown;
		}[];
	} | undefined;
	const registrations = (contributions?.commands ?? [])
		.filter(command => command.$generated === true)
		.map(command => {
			const commandId = command.command;
			if (typeof commandId !== 'string') {
				throw new TypeError('Generated Markdown editor command is missing its command identifier.');
			}
			return vscode.commands.registerCommand(commandId, () => provider.executeCommand(commandId));
		});
	for (const id of ['markdown.editor.rename', 'markdown.editor.triggerSuggest', 'markdown.editor.zoomIn', 'markdown.editor.zoomOut', 'markdown.editor.resetZoom']) {
		registrations.push(vscode.commands.registerCommand(id, () => provider.executeCommand(id)));
	}
	return vscode.Disposable.from(...registrations);
}

function registerMarkdownLanguageFeatures(
	client: MdLanguageClient,
	commandManager: CommandManager,
	parser: IMdParser,
): vscode.Disposable {
	const selector: vscode.DocumentSelector = markdownLanguageIds;
	return vscode.Disposable.from(
		// Language features
		registerDiagnosticSupport(selector, commandManager),
		commandManager.register(new ValidateWorkspaceLinks(parser)),
		registerFindFileReferenceSupport(commandManager, client),
		registerResourceDropOrPasteSupport(selector, parser),
		registerPasteUrlSupport(selector, parser),
		registerUpdateLinksOnRename(client),
		registerUpdatePastedLinks(selector, client),
	);
}
