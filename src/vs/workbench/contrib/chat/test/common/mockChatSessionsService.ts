/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { ReadonlyChatSessionOptionsMap, IChatNewSessionRequest, IChatSession, IChatSessionCommitEvent, IChatSessionContentProvider, IChatSessionCustomizationItemGroup, IChatSessionCustomizationsProvider, IChatSessionForkOptions, IChatSessionHistoryItem, IChatSessionItem, IChatSessionItemArchiveProvider, IChatSessionItemArchiveState, IChatSessionItemController, IChatSessionItemsDelta, IChatSessionOptionsChangeEvent, IChatSessionProviderOptionGroup, IChatSessionRequestHistoryItem, IChatSessionsExtensionPoint, IChatSessionsService, ResolvedChatSessionsExtensionPoint, ChatSessionOptionsMap, ChatSessionRefreshReason, IChatInputCompletionsParams, IChatInputCompletionsResult } from '../../common/chatSessionsService.js';
import { IChatSideChatOrigin, IChatSideChatSelection } from '../../common/chatSideChatService.js';
import { getChatSessionType } from '../../common/model/chatUri.js';
import { IChatAgentAttachmentCapabilities } from '../../common/participants/chatAgents.js';
import { Target } from '../../common/promptSyntax/promptTypes.js';

export class MockChatSessionsService implements IChatSessionsService {
	_serviceBrand: undefined;
	readonly archivedSessionItems = constObservable<IChatSessionItemArchiveState>({ available: false, state: 'loaded' });
	registerChatSessionItemArchiveProvider(_provider: IChatSessionItemArchiveProvider): IDisposable { return toDisposable(() => { }); }
	acquireArchivedSessionItems(): IDisposable { return toDisposable(() => { }); }

	private readonly _onDidChangeSessionOptions = new Emitter<IChatSessionOptionsChangeEvent>();
	readonly onDidChangeSessionOptions = this._onDidChangeSessionOptions.event;

	private readonly _onDidChangeItemsProviders = new Emitter<{ readonly chatSessionType: string }>();
	readonly onDidChangeItemsProviders = this._onDidChangeItemsProviders.event;

	private readonly _onDidChangeSessionItems = new Emitter<IChatSessionItemsDelta>();
	readonly onDidChangeSessionItems = this._onDidChangeSessionItems.event;

	private readonly _onDidChangeAvailability = new Emitter<void>();
	readonly onDidChangeAvailability = this._onDidChangeAvailability.event;

	private readonly _onDidChangeInProgress = new Emitter<void>();
	readonly onDidChangeInProgress = this._onDidChangeInProgress.event;

	private readonly _onDidChangeContentProviderSchemes = new Emitter<{ readonly added: string[]; readonly removed: string[] }>();
	readonly onDidChangeContentProviderSchemes = this._onDidChangeContentProviderSchemes.event;

	private readonly _onDidChangeOptionGroups = new Emitter<string>();
	readonly onDidChangeOptionGroups = this._onDidChangeOptionGroups.event;

	private readonly _onDidCommitSession = new Emitter<IChatSessionCommitEvent>();
	readonly onDidCommitSession = this._onDidCommitSession.event;


	private sessionItemControllers = new Map<string, { readonly controller: IChatSessionItemController; readonly initialRefresh: Promise<void> }>();
	private contentProviders = new Map<string, IChatSessionContentProvider>();
	private contributions: IChatSessionsExtensionPoint[] = [];
	private optionGroups = new Map<string, IChatSessionProviderOptionGroup[]>();
	private sessionOptions = new ResourceMap<ChatSessionOptionsMap>();
	private inProgress = new Map</* chatSessionType*/ string, number>();

	// For testing: allow triggering events
	fireDidChangeItemsProviders(event: { chatSessionType: string }): void {
		this._onDidChangeItemsProviders.fire(event);
	}

	fireDidChangeSessionItems(event: IChatSessionItemsDelta): void {
		this._onDidChangeSessionItems.fire(event);
	}

	fireDidChangeAvailability(): void {
		this._onDidChangeAvailability.fire();
	}

	fireDidChangeInProgress(): void {
		this._onDidChangeInProgress.fire();
	}

	registerChatSessionItemController(chatSessionType: string, controller: IChatSessionItemController): IDisposable {
		this.sessionItemControllers.set(chatSessionType, { controller, initialRefresh: controller.refresh(CancellationToken.None, 'initial') });
		return {
			dispose: () => {
				this.sessionItemControllers.delete(chatSessionType);
			}
		};
	}

	getRegisteredChatSessionItemProviders(): readonly string[] {
		return Array.from(this.sessionItemControllers.keys());
	}

	getAllChatSessionContributions(): ResolvedChatSessionsExtensionPoint[] {
		return this.contributions.map(contribution => this.resolveContribution(contribution));
	}

	isChatSessionContributionDeclared(chatSessionType: string): boolean {
		return this.contributions.some(c => c.type === chatSessionType || c.alternativeIds?.includes(chatSessionType));
	}

	getChatSessionContribution(chatSessionType: string): ResolvedChatSessionsExtensionPoint | undefined {
		const contribution = this.contributions.find(c => c.type === chatSessionType);
		if (!contribution) {
			return undefined;
		}

		return this.resolveContribution(contribution);
	}

	private resolveContribution(contribution: IChatSessionsExtensionPoint): ResolvedChatSessionsExtensionPoint {
		return {
			...contribution,
			icon: contribution.icon && typeof contribution.icon === 'string' ? ThemeIcon.fromId(contribution.icon) : undefined,
		};
	}

	setContributions(contributions: IChatSessionsExtensionPoint[]): void {
		this.contributions = contributions;
	}

	async activateChatSessionItemProvider(chatSessionType: string): Promise<void> {
		// Noop, nothing to activate
	}

	async *getChatSessionItems(providerTypeFilter: readonly string[] | undefined, token: CancellationToken): AsyncIterable<{ readonly chatSessionType: string; readonly items: readonly IChatSessionItem[] }> {
		for (const [chatSessionType, controllerEntry] of this.sessionItemControllers.entries()) {
			if (!providerTypeFilter || providerTypeFilter.includes(chatSessionType)) {
				await controllerEntry.initialRefresh; // ensure initial refresh is done
				yield {
					chatSessionType: chatSessionType,
					items: controllerEntry.controller.items
				};
			}
		}
	}

	async refreshChatSessionItems(providerTypeFilter: readonly string[] | undefined, token: CancellationToken, _onError?: (error: unknown) => void, reason: ChatSessionRefreshReason = 'manual'): Promise<void> {
		await Promise.all(
			Array.from(this.sessionItemControllers.entries())
				.filter(([chatSessionType]) => !providerTypeFilter || providerTypeFilter.includes(chatSessionType))
				.map(async ([_chatSessionType, controllerEntry]) => {
					await controllerEntry.controller.refresh(token, reason);
				}));
	}

	getInProgress(): { chatSessionType: string; count: number }[] {
		return Array.from(this.inProgress.entries()).map(([chatSessionType, count]) => ({ chatSessionType, count }));
	}

	async resolveChatSessionItem(_chatSessionType: string, _resource: URI, _token: CancellationToken): Promise<IChatSessionItem | undefined> {
		return undefined;
	}

	canSetChatSessionItemArchived(sessionResource: URI): boolean {
		const sessionType = getChatSessionType(sessionResource);
		return typeof this.sessionItemControllers.get(sessionType)?.controller.setChatSessionItemArchived === 'function';
	}

	getPreviousChatSessionResource(resource: URI): URI | undefined {
		return this.sessionItemControllers.get(resource.scheme)?.controller.getPreviousSessionResource?.(resource);
	}

	setChatSessionItemArchived(sessionResource: URI, archived: boolean): void {
		const sessionType = getChatSessionType(sessionResource);
		const controller = this.sessionItemControllers.get(sessionType)?.controller;
		if (!controller?.setChatSessionItemArchived) {
			throw new Error(`Session ${sessionResource.toString()} does not support archiving`);
		}
		controller.setChatSessionItemArchived(sessionResource, archived);
	}

	canSetChatSessionItemRead(sessionResource: URI): boolean {
		const sessionType = getChatSessionType(sessionResource);
		return typeof this.sessionItemControllers.get(sessionType)?.controller.setChatSessionItemRead === 'function';
	}

	setChatSessionItemRead(sessionResource: URI, isRead: boolean): void {
		const sessionType = getChatSessionType(sessionResource);
		const controller = this.sessionItemControllers.get(sessionType)?.controller;
		if (!controller?.setChatSessionItemRead) {
			throw new Error(`Session ${sessionResource.toString()} does not own read state`);
		}
		controller.setChatSessionItemRead(sessionResource, isRead);
	}

	registerChatSessionContentProvider(chatSessionType: string, provider: IChatSessionContentProvider): IDisposable {
		this.contentProviders.set(chatSessionType, provider);
		this._onDidChangeContentProviderSchemes.fire({ added: [chatSessionType], removed: [] });
		return {
			dispose: () => {
				this.contentProviders.delete(chatSessionType);
			}
		};
	}

	async canResolveContentProvider(chatSessionType: string): Promise<boolean> {
		return this.contentProviders.has(chatSessionType);
	}

	async getOrCreateChatSession(sessionResource: URI, token: CancellationToken): Promise<IChatSession> {
		const sessionType = getChatSessionType(sessionResource);
		const provider = this.contentProviders.get(sessionType);
		if (!provider) {
			throw new Error(`No content provider for ${sessionType}`);
		}
		return provider.provideChatSessionContent(sessionResource, token);
	}

	updateChatSessionMetadata(sessionResource: URI, metadata: Record<string, unknown>): boolean {
		const sessionType = getChatSessionType(sessionResource);
		const provider = this.contentProviders.get(sessionType);
		if (!provider?.updateChatSessionMetadata) {
			return false;
		}
		provider.updateChatSessionMetadata(sessionResource, metadata);
		return true;
	}

	async getChatSessionHistory(sessionResource: URI, token: CancellationToken): Promise<readonly IChatSessionHistoryItem[]> {
		const session = await this.getOrCreateChatSession(sessionResource, token);
		try {
			return [...session.history];
		} finally {
			session.dispose();
		}
	}

	async canResolveChatSession(sessionType: string): Promise<boolean> {
		return this.contentProviders.has(sessionType);
	}

	confirmLegacySandboxMigration(_sessionResource: URI): Promise<boolean> | undefined {
		return undefined;
	}

	async provideChatInputCompletions(sessionResource: URI, params: IChatInputCompletionsParams, token: CancellationToken): Promise<IChatInputCompletionsResult | undefined> {
		const sessionType = getChatSessionType(sessionResource);
		const provider = this.contentProviders.get(sessionType);
		if (!provider?.provideChatInputCompletions) {
			return undefined;
		}
		return provider.provideChatInputCompletions(sessionResource, params, token);
	}

	async requestInputSuggestion(sessionResource: URI): Promise<boolean | undefined> {
		return this.contentProviders.get(getChatSessionType(sessionResource))?.requestInputSuggestion?.(sessionResource);
	}

	resolveChatResponseUri(sessionResource: URI, href: string, kind: 'link' | 'image'): string {
		const sessionType = getChatSessionType(sessionResource);
		return this.contentProviders.get(sessionType)?.resolveChatResponseUri?.(sessionResource, href, kind) ?? href;
	}

	async getChatInputCompletionTriggerCharacters(sessionType: string): Promise<readonly string[] | undefined> {
		const provider = this.contentProviders.get(sessionType);
		if (!provider) {
			return undefined;
		}
		if (!provider.provideChatInputCompletionTriggerCharacters) {
			return [];
		}
		return provider.provideChatInputCompletionTriggerCharacters();
	}

	getOptionGroupsForSessionType(chatSessionType: string): IChatSessionProviderOptionGroup[] | undefined {
		return this.optionGroups.get(chatSessionType);
	}

	setOptionGroupsForSessionType(chatSessionType: string, handle: number, optionGroups?: IChatSessionProviderOptionGroup[]): void {
		if (optionGroups) {
			this.optionGroups.set(chatSessionType, optionGroups);
		} else {
			this.optionGroups.delete(chatSessionType);
		}
	}

	async getNewChatSessionInputState(_chatSessionType: string, _sessionResource: URI): Promise<readonly IChatSessionProviderOptionGroup[] | undefined> {
		return undefined;
	}

	getSessionOptions(sessionResource: URI): ReadonlyChatSessionOptionsMap | undefined {
		const options = this.sessionOptions.get(sessionResource);
		return options && options.size > 0 ? options : undefined;
	}

	getSessionOption(sessionResource: URI, optionId: string): string | undefined {
		const value = this.sessionOptions.get(sessionResource)?.get(optionId);
		return typeof value === 'string' ? value : value?.id;
	}

	setSessionOption(sessionResource: URI, optionId: string, value: string): boolean {
		return this.updateSessionOptions(sessionResource, new Map([[optionId, value]]));
	}

	updateSessionOptions(sessionResource: URI, updates: ReadonlyChatSessionOptionsMap): boolean {
		if (!this.sessionOptions.has(sessionResource)) {
			this.sessionOptions.set(sessionResource, new Map());
		}
		for (const [optionId, value] of updates) {
			this.sessionOptions.get(sessionResource)!.set(optionId, value);
		}

		this._onDidChangeSessionOptions.fire({ sessionResource, updates });

		return true;
	}

	getCapabilitiesForSessionType(chatSessionType: string): IChatAgentAttachmentCapabilities | undefined {
		return this.contributions.find(c => c.type === chatSessionType)?.capabilities;
	}

	getCustomAgentTargetForSessionType(chatSessionType: string): Target {
		return this.contributions.find(c => c.type === chatSessionType)?.customAgentTarget ?? Target.Undefined;
	}

	requiresCustomModelsForSessionType(chatSessionType: string): boolean {
		return this.contributions.find(c => c.type === chatSessionType)?.requiresCustomModels ?? false;
	}

	supportsAutoModelForSessionType(chatSessionType: string): boolean {
		return !!this.contributions.find(c => c.type === chatSessionType)?.supportsAutoModel;
	}

	requiresCopilotSignInForSessionType(chatSessionType: string): boolean {
		const requires = this.contributions.find(c => c.type === chatSessionType)?.requiresCopilotSignIn;
		return typeof requires === 'function' ? requires() : !!requires;
	}

	supportsDelegationForSessionType(chatSessionType: string): boolean {
		return this.contributions.find(c => c.type === chatSessionType)?.supportsDelegation !== false;
	}

	sessionSupportsFork(_sessionResource: URI): boolean {
		return false;
	}

	sessionSupportsSideChat(_sessionResource: URI): boolean {
		return false;
	}

	observeSideChatOrigin(_sessionResource: URI): IObservable<IChatSideChatOrigin | undefined> {
		return constObservable(undefined);
	}

	async createSideChat(_sessionResource: URI, _turnId: string, _token: CancellationToken, _selection?: IChatSideChatSelection): Promise<IChatSessionItem> {
		throw new Error('Not implemented');
	}

	async forkChatSession(_sessionResource: URI, _request: IChatSessionRequestHistoryItem | undefined, _token: CancellationToken, _options?: IChatSessionForkOptions): Promise<IChatSessionItem> {
		throw new Error('Not implemented');
	}

	sessionSupportsRename(_sessionResource: URI): boolean {
		return false;
	}

	async renameChatSession(_sessionResource: URI, _title: string, _token: CancellationToken): Promise<void> {
		throw new Error('Not implemented');
	}

	getContentProviderSchemes(): string[] {
		return Array.from(this.contentProviders.keys());
	}

	async createNewChatSessionItem(_chatSessionType: string, _request: IChatNewSessionRequest, _token: CancellationToken): Promise<IChatSessionItem | undefined> {
		return undefined;
	}

	async deleteChatSessionItem(sessionResource: URI, token: CancellationToken): Promise<void> {
		const chatSessionType = getChatSessionType(sessionResource);
		const controllerData = this.sessionItemControllers.get(chatSessionType);
		if (!controllerData?.controller.deleteChatSessionItem) {
			throw new Error(`Session ${sessionResource.toString()} does not support deletion`);
		}
		await controllerData.initialRefresh;
		return controllerData.controller.deleteChatSessionItem(sessionResource, token);
	}

	private readonly _resourceAliases = new ResourceMap<URI>(); // real -> untitled
	private readonly _realResources = new ResourceMap<URI>(); // untitled -> real

	registerSessionResourceAlias(untitledResource: URI, realResource: URI): void {
		this._resourceAliases.set(realResource, untitledResource);
	}

	setMaterializedSessionResource(untitledResource: URI, realResource: URI): void {
		this._realResources.set(untitledResource, realResource);
	}

	getMaterializedSessionResource(untitledResource: URI): URI | undefined {
		return this._realResources.get(untitledResource);
	}

	clearMaterializedSessionResource(sessionResource: URI): void {
		this._realResources.delete(sessionResource);
		const untitled = this._resourceAliases.get(sessionResource);
		if (untitled) {
			this._realResources.delete(untitled);
		}
	}

	fireSessionCommitted(_original: URI, _committed: URI): void {
		// noop
	}

	registerChatSessionContribution(contribution: IChatSessionsExtensionPoint): IDisposable {
		this.contributions.push(contribution);
		return {
			dispose: () => {
				const idx = this.contributions.indexOf(contribution);
				if (idx >= 0) {
					this.contributions.splice(idx, 1);
				}
			}
		};
	}

	private readonly _onDidChangeCustomizations = new Emitter<{ readonly chatSessionType: string }>();
	readonly onDidChangeCustomizations = this._onDidChangeCustomizations.event;

	registerCustomizationsProvider(_chatSessionType: string, _provider: IChatSessionCustomizationsProvider): IDisposable {
		return { dispose: () => { } };
	}

	hasCustomizationsProvider(_chatSessionType: string): boolean {
		return false;
	}

	async getCustomizations(_chatSessionType: string, _token: CancellationToken): Promise<IChatSessionCustomizationItemGroup[] | undefined> {
		return undefined;
	}

}
