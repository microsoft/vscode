/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { browserChatToolReferenceNames } from '../../browserView/common/browserChatToolReferenceNames.js';
import { SendRemoteMessageToolReferenceName } from './meta/agentRemoteSessionMeta.js';
import { CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME, SEMANTIC_SEARCH_TOOL_NAME } from './semanticSearchConstants.js';
import { CLIENT_TOOL_SEARCH_REFERENCE_NAME } from './toolSearchConstants.js';

/** Names of the Automations tools that VS Code publishes to the agent host as client tools. */
export const AutomationClientToolName = {
	List: 'listAutomations',
	Configure: 'configureAutomation',
	Run: 'runAutomation',
	Delete: 'deleteAutomation',
} as const;

/** Names of the Sessions list tools that VS Code publishes to the agent host as client tools. */
export const SessionsListClientToolName = {
	Read: 'readSessionsList',
	Organize: 'organizeSessionsList',
} as const;

/** Names of the model comparison tools that VS Code publishes to the agent host as client tools. */
export const ModelComparisonClientToolName = {
	GetComparisonModels: 'getComparisonModels',
	CreateModelComparison: 'createModelComparison',
	ListModelComparisons: 'listModelComparisons',
	ReadModelComparison: 'readModelComparison',
	ReadAttemptComparison: 'readAttemptComparison',
	CompleteAttemptComparison: 'completeAttemptComparison',
} as const;

/**
 * Names of the tools VS Code itself contributes as agent host client tools. Extension and MCP tools are
 * deliberately absent: their names are user content. Agent host telemetry reports a client tool by name only when
 * it is listed here, so add a new core client tool to keep it readable; an unlisted name is hashed.
 */
export const VSCODE_CLIENT_TOOL_NAMES: readonly string[] = [
	...Object.values(AutomationClientToolName),
	...Object.values(SessionsListClientToolName),
	...Object.values(ModelComparisonClientToolName),
	...browserChatToolReferenceNames,
	'list_browser_pages',
	CLIENT_TOOL_SEARCH_REFERENCE_NAME,
	CLIENT_SEMANTIC_SEARCH_REFERENCE_NAME,
	SEMANTIC_SEARCH_TOOL_NAME,
	SendRemoteMessageToolReferenceName,
	// Chat
	'askQuestions', 'todo', 'reviewPlan', 'runSubagent', 'artifacts', 'artifactRules', 'usages', 'report_customization_migration',
	// Terminal and tasks
	'runInTerminal', 'sendToTerminal', 'getTerminalOutput', 'killTerminal', 'terminalLastCommand', 'terminalSelection',
	'runTask', 'createAndRunTask', 'getTaskOutput',
	// Testing, extensions and notebooks
	'runTests', 'testFailure', 'extensions', 'installExtensions',
	'createJupyterNotebook', 'editNotebook', 'runNotebookCell', 'getNotebookSummary', 'readNotebookCellOutput',
	// Agents window
	'setChatBackground', 'getThemeColors', 'screenshotWindow',
	'list_agent_hosts', 'create_remote_session', 'get_remote_session', 'create_dev_container',
];
