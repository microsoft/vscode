/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


// #######################################################################
// ###                                                                 ###
// ### !!! PLEASE ADD COMMON IMPORTS INTO WORKBENCH.COMMON.MAIN.TS !!! ###
// ###                                                                 ###
// #######################################################################

//#region --- workbench common

import './sessions.common.main.js';

//#endregion


//#region --- workbench (sessions desktop main)

import { registerOpenAgentsWindowCommand } from './contrib/openAgentsWindow/electron-browser/openAgentsWindowCommand.js';
import './electron-browser/sessions.main.js';
import '../workbench/electron-browser/desktop.contribution.js';

registerOpenAgentsWindowCommand();

// Per-session layout controller (desktop / web desktop layout).
import './contrib/layout/browser/sessions.layout.contribution.js';
import './contrib/canvases/electron-browser/sessionCanvases.contribution.js';
import '../workbench/contrib/sessions/electron-browser/sessionDiskSpace.contribution.js';
import '../workbench/contrib/sessions/electron-browser/shareThisComputer.contribution.js';

//#endregion


//#region --- workbench parts

import '../workbench/electron-browser/parts/dialogs/dialog.contribution.js';

//#endregion


//#region --- workbench services

import '../workbench/services/textfile/electron-browser/nativeTextFileService.js';
import '../workbench/services/dialogs/electron-browser/fileDialogService.js';
import '../workbench/services/workspaces/electron-browser/workspacesService.js';
import '../workbench/services/menubar/electron-browser/menubarService.js';
import '../workbench/services/update/electron-browser/updateService.js';
import '../workbench/services/url/electron-browser/urlService.js';
import '../workbench/services/lifecycle/electron-browser/lifecycleService.js';
import '../workbench/services/host/electron-browser/nativeHostService.js';
import './services/title/electron-browser/titleService.js';
import '../platform/meteredConnection/electron-browser/meteredConnectionService.js';
import '../workbench/services/request/electron-browser/requestService.js';
import '../workbench/services/github/electron-browser/githubService.js';
import '../platform/customizationMarketplace/electron-browser/customizationMarketplaceService.js';
import '../workbench/services/clipboard/electron-browser/clipboardService.js';
import '../workbench/services/contextmenu/electron-browser/contextmenuService.js';
import '../workbench/services/configurationResolver/electron-browser/configurationResolverService.js';
import '../workbench/services/accessibility/electron-browser/accessibilityService.js';
import '../workbench/services/keybinding/electron-browser/nativeKeyboardLayout.js';
import '../workbench/services/path/electron-browser/pathService.js';
import '../workbench/services/themes/electron-browser/nativeHostColorSchemeService.js';
import '../workbench/services/extensionManagement/electron-browser/extensionManagementService.js';
import '../workbench/services/mcp/electron-browser/mcpGalleryManifestService.js';
import '../workbench/services/mcp/electron-browser/mcpWorkbenchManagementService.js';
import '../workbench/services/encryption/electron-browser/encryptionService.js';
import '../workbench/services/imageResize/electron-browser/imageResizeService.js';
import '../workbench/services/secrets/electron-browser/secretStorageService.js';
import '../workbench/services/localization/electron-browser/languagePackService.js';
import '../workbench/services/telemetry/electron-browser/telemetryService.js';
import '../workbench/services/extensions/electron-browser/extensionHostStarter.js';
import '../workbench/services/extensions/electron-browser/extensionLockService.js';
import '../platform/extensionResourceLoader/common/extensionResourceLoaderService.js';
import '../workbench/services/localization/electron-browser/localeService.js';
import '../workbench/services/extensions/electron-browser/extensionsScannerService.js';
import '../workbench/services/extensionManagement/electron-browser/extensionManagementServerService.js';
import '../workbench/services/extensionManagement/electron-browser/extensionGalleryManifestService.js';
import '../workbench/services/extensionManagement/electron-browser/extensionGalleryAccountService.js';
import '../workbench/services/extensionManagement/electron-browser/extensionTipsService.js';
import '../workbench/services/userDataSync/electron-browser/userDataSyncService.js';
import '../workbench/services/userDataSync/electron-browser/userDataAutoSyncService.js';
import '../workbench/contrib/userDataSync/electron-browser/userDataSyncUtilChannel.contribution.js';
import '../workbench/services/timer/electron-browser/timerService.js';
import '../workbench/services/environment/electron-browser/shellEnvironmentService.js';
import '../workbench/services/integrity/electron-browser/integrityService.js';
import '../workbench/services/workingCopy/electron-browser/workingCopyBackupService.js';
import '../workbench/services/checksum/electron-browser/checksumService.js';
import '../platform/remote/electron-browser/sharedProcessTunnelService.js';
import '../workbench/services/tunnel/electron-browser/tunnelService.js';
import '../platform/diagnostics/electron-browser/diagnosticsService.js';
import '../platform/profiling/electron-browser/profilingService.js';
import '../platform/telemetry/electron-browser/customEndpointTelemetryService.js';
import '../platform/remoteTunnel/electron-browser/remoteTunnelService.js';
import '../workbench/services/files/electron-browser/elevatedFileService.js';
import '../workbench/services/search/electron-browser/searchService.js';
import '../workbench/services/workingCopy/electron-browser/workingCopyHistoryService.js';
import '../workbench/services/userDataSync/browser/userDataSyncEnablementService.js';
import '../workbench/services/extensions/electron-browser/nativeExtensionService.js';
import '../platform/userDataProfile/electron-browser/userDataProfileStorageService.js';
import '../workbench/services/auxiliaryWindow/electron-browser/auxiliaryWindowService.js';
import '../platform/extensionManagement/electron-browser/extensionsProfileScannerService.js';
import '../platform/sandbox/electron-browser/sandboxHelperService.js';
import '../platform/webContentExtractor/electron-browser/webContentExtractorService.js';
import '../platform/agentHost/electron-browser/agentHostMcpOAuthMetadataService.js';
import '../platform/agentHost/electron-browser/appleContainerInstallerService.js';
import '../workbench/services/browserView/electron-browser/playwrightWorkbenchService.js';
import '../workbench/services/process/electron-browser/processService.js';
import '../workbench/services/power/electron-browser/powerService.js';
import '../workbench/services/localTranscription/electron-browser/localTranscriptionService.js';

import { ILocalGitService } from '../platform/git/common/localGitService.js';
import { InstantiationType, registerSingleton } from '../platform/instantiation/common/extensions.js';
import { IRemoteAgentHostService } from '../platform/agentHost/common/remoteAgentHostService.js';
import { AgentsWindowRemoteAgentHostService } from '../platform/agentHost/browser/remoteAgentHostServiceImpl.js';
import { ISSHHostKeyTrustService } from '../platform/agentHost/common/sshHostKeyTrust.js';
import { SSHHostKeyTrustService } from '../platform/agentHost/browser/sshHostKeyTrustService.js';
import { registerSharedProcessRemoteService } from '../platform/ipc/electron-browser/services.js';
import { CLOUD_SANDBOX_PORT_RELAY_CHANNEL, ICloudSandboxPortRelayService } from '../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IPluginGitService } from '../workbench/contrib/chat/common/plugins/pluginGitService.js';
import { NativePluginGitCommandService } from '../workbench/contrib/chat/electron-browser/pluginGitCommandService.js';
import { IUserDataInitializationService, UserDataInitializationService } from '../workbench/services/userData/browser/userDataInit.js';
import { SyncDescriptor } from '../platform/instantiation/common/descriptors.js';

registerSingleton(IUserDataInitializationService, new SyncDescriptor(UserDataInitializationService, [[]], true));

// Override the browser PluginGitCommandService with the native one that always
// runs git locally via the shared process.
registerSingleton(IPluginGitService, NativePluginGitCommandService, InstantiationType.Delayed);
registerSingleton(IRemoteAgentHostService, AgentsWindowRemoteAgentHostService, InstantiationType.Delayed);
registerSingleton(ISSHHostKeyTrustService, SSHHostKeyTrustService, InstantiationType.Delayed);
registerSharedProcessRemoteService(ILocalGitService, 'localGit');
registerSharedProcessRemoteService(ICloudSandboxPortRelayService, CLOUD_SANDBOX_PORT_RELAY_CHANNEL);


//#endregion


//#region --- workbench contributions

// Logs
import '../workbench/contrib/logs/electron-browser/logs.contribution.js';

// Telemetry
import '../workbench/contrib/telemetry/electron-browser/telemetry.contribution.js';

// Localizations
import '../workbench/contrib/localization/electron-browser/localization.contribution.js';

// Explorer
import '../workbench/contrib/files/electron-browser/fileActions.contribution.js';

// CodeEditor Contributions
import '../workbench/contrib/codeEditor/electron-browser/codeEditor.contribution.js';

// Debug
import '../workbench/contrib/debug/electron-browser/extensionHostDebugService.js';

// Workspaces
import '../workbench/contrib/workspaces/electron-browser/workspaces.contribution.js';

// Extension devtools
import '../workbench/contrib/extensions/electron-browser/devtoolsExtensionHost.contribution.js';

// Extensions Management (runtime extensions editor, profiling, remote extensions, etc.)
import '../workbench/contrib/extensions/electron-browser/extensions.contribution.js';


// Issues
import '../workbench/contrib/issue/electron-browser/issue.contribution.js';

// Screenshot Tool
import '../workbench/contrib/screenshotTool/electron-browser/screenshotTool.contribution.js';

// Surveys
import '../workbench/contrib/surveys/browser/survey.contribution.js';

// Process Explorer
import '../workbench/contrib/processExplorer/electron-browser/processExplorer.contribution.js';

// Remote
import '../workbench/contrib/remote/electron-browser/remote.contribution.js';

// Terminal
import '../workbench/contrib/terminal/electron-browser/terminal.contribution.js';

// Themes
import '../workbench/contrib/themes/browser/themes.test.contribution.js';
import '../workbench/services/themes/electron-browser/themes.contribution.js';

// Frosted glass overlays
import '../workbench/contrib/modernUI/electron-browser/frostedGlass.contribution.js';

// Tags
import '../workbench/contrib/tags/electron-browser/workspaceTagsService.js';
import '../workbench/contrib/tags/electron-browser/tags.contribution.js';
// AI Tool Usage
import '../workbench/contrib/aiToolUsage/electron-browser/aiToolUsage.contribution.js';
// Performance
import '../workbench/contrib/performance/electron-browser/performance.contribution.js';

// Tasks
import '../workbench/contrib/tasks/electron-browser/taskService.js';

// External terminal
import '../workbench/contrib/externalTerminal/electron-browser/externalTerminal.contribution.js';

// Webview
import '../workbench/contrib/webview/electron-browser/webview.contribution.js';

// Browser
import '../workbench/contrib/browserView/electron-browser/browserView.contribution.js';
import './contrib/editor/electron-browser/browserEmptyState.contribution.js';

// Source Control
import './contrib/scm/browser/scm.contribution.js';

// Splash
import '../workbench/contrib/splash/electron-browser/splash.contribution.js';

// Local History
import '../workbench/contrib/localHistory/electron-browser/localHistory.contribution.js';

// Onboarding
import '../workbench/contrib/onboarding/electron-browser/onboardingTryout.contribution.js';

// Merge Editor
import '../workbench/contrib/mergeEditor/electron-browser/mergeEditor.contribution.js';

// Multi Diff Editor
import '../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.contribution.js';

// Remote Tunnel
import '../workbench/contrib/remoteTunnel/electron-browser/remoteTunnel.contribution.js';

// Encryption
import '../workbench/contrib/encryption/electron-browser/encryption.contribution.js';

// Emergency Alert
import '../workbench/contrib/emergencyAlert/electron-browser/emergencyAlert.contribution.js';

// MCP
import '../workbench/contrib/mcp/electron-browser/mcp.contribution.js';

// Policy Export
import '../workbench/contrib/policyExport/electron-browser/policyExport.contribution.js';

// Keybindings Export
import '../workbench/contrib/keybindingsExport/electron-browser/keybindingsExport.contribution.js';

// Computer Use setup: drag Copilot Computer Use into System Settings
import '../workbench/contrib/chat/electron-browser/agentSessions/computerUseHelperApp.contribution.js';

// Chat: attach a screenshot of the window of another app
import '../workbench/contrib/chat/electron-browser/actions/chatAppWindowScreenshotActions.js';

//#endregion


//#region --- sessions contributions

import './electron-browser/sessions.desktop.contribution.js';
import './contrib/openAgentsWindow/electron-browser/openAgentsWindow.contribution.js';
import './contrib/openAgentsWindow/electron-browser/openAgentsWindowKeybindingTip.js';
import './contrib/agentsLauncher/electron-browser/agentsLauncher.contribution.js';

// Remote Agent Host
import '../workbench/services/agentHost/electron-browser/agentHostService.js';
import '../platform/agentHost/electron-browser/sshRemoteAgentHostService.js';
import '../platform/agentHost/electron-browser/wslRemoteAgentHostService.js';
import './contrib/providers/remoteAgentHost/electron-browser/tunnelAgentHostService.js';
import './contrib/providers/remoteAgentHost/browser/remoteAgentHost.contribution.js';
import './contrib/providers/remoteAgentHost/browser/remoteAgentHostTerminal.contribution.js';
import './contrib/providers/remoteAgentHost/browser/tunnelAgentHost.contribution.js';
import './contrib/providers/remoteAgentHost/browser/wslAgentHost.contribution.js';
import './contrib/providers/remoteAgentHost/browser/sshAgentHost.contribution.js';
import './contrib/providers/remoteAgentHost/browser/webSocketAgentHost.contribution.js';
import '../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerAgentHostService.contribution.js';
import './contrib/providers/remoteAgentHost/browser/remoteWorkspaceHandoffService.js';
import './contrib/providers/remoteAgentHost/electron-browser/devContainerAgentHostConnector.contribution.js';
import './contrib/providers/remoteAgentHost/electron-browser/remotes.contribution.js';
// Change Preferred Remote Agent Location (Chat: ... command)
import './contrib/providers/remoteAgentHost/electron-browser/remoteAgentHostLocationPreferenceCommand.js';
import './contrib/providers/remoteAgentHost/electron-browser/forgetSSHHostKeyCommand.js';
import './contrib/providers/remoteAgentHost/electron-browser/installAppleContainerCommand.js';
// Copilot cloud sandbox connections (copilot-developer-cli) over a Web PubSub AHP relay
import './contrib/providers/remoteAgentHost/browser/cloudSandboxAgentHost.contribution.js';
// Ports panel of the session, and the forwarded ports of cloud sandboxes
import './contrib/sessionPorts/browser/sessionPorts.contribution.js';
import './contrib/providers/remoteAgentHost/browser/cloudSandboxPorts.contribution.js';
// Chat
import './contrib/agentFeedback/browser/agentFeedback.contribution.js';
import './contrib/chat/electron-browser/chat.contribution.js';

// Local Agent Host
import './contrib/providers/agentHost/browser/localAgentHost.contribution.js';
import './contrib/providers/agentHost/browser/codexContinuation.contribution.js';
import './contrib/providers/agentHost/electron-browser/localAgentHostLifecycle.contribution.js';
import './contrib/providers/agentHost/browser/agentSessionSettings.contribution.js';
import './contrib/providers/agentHost/browser/agentHostSettings.contribution.js';
import './contrib/providers/agentHost/browser/agentHostSessionBranchActions.js';
import './contrib/providers/agentHost/browser/agentMergeActions.js';
import './contrib/providers/agentHost/browser/agentHostSkillButtons.contribution.js';
import './contrib/providers/agentHost/browser/openSubagentChat.contribution.js';
import './contrib/providers/agentHost/electron-browser/agentHost.contribution.js';

// Tunnel Host (allow remote connections to local agent host)
import './contrib/tunnelHost/electron-browser/tunnelHost.contribution.js';

// Sessions (desktop only)
import './contrib/sessions/electron-browser/sessions.contribution.js';

//#endregion

export { main } from './electron-browser/sessions.main.js';
