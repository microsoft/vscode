/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Iterable } from '../../../../base/common/iterator.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { LinkedList } from '../../../../base/common/linkedList.js';
import { matchesSomeScheme, Schemas } from '../../../../base/common/network.js';
import { isWeb } from '../../../../base/common/platform.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import * as languages from '../../../../editor/common/languages.js';
import * as nls from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ViewColumn } from '../../../../platform/editor/common/editor.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IExternalOpener, IExternalUriOpenContext, IOpenerService, OpenInternalOptions } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultExternalUriOpenerId, ExternalUriOpenersConfiguration, externalUriOpenersSettingId } from './configuration.js';
import { testUrlMatchesGlob } from '../../../../platform/url/common/urlGlob.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';


export const IExternalUriOpenerService = createDecorator<IExternalUriOpenerService>('externalUriOpenerService');


export interface IExternalOpenerProvider {
	getOpeners(targetUri: URI): AsyncIterable<IExternalUriOpener>;
}

export type ExternalUriOpenerCanOpenResult = languages.ExternalUriOpenerPriority | {
	readonly priority: languages.ExternalUriOpenerPriority;
	readonly targetUri?: URI;
};

export interface IExternalUriOpener {
	readonly id: string;
	readonly label: string;

	canOpen(uri: URI, token: CancellationToken): Promise<ExternalUriOpenerCanOpenResult>;

	/**
	 * @param href The link to open, after port forwarding, as written. Openers that pass it on as a
	 * string should use it as is, because parsing it into a URI loses its encoding.
	 */
	openExternalUri(href: string, ctx: IExternalUriOpenContext, token: CancellationToken): Promise<boolean>;
}

export interface IExternalUriOpenerService {
	readonly _serviceBrand: undefined;

	/**
	 * Registers a provider for external resources openers.
	 */
	registerExternalOpenerProvider(provider: IExternalOpenerProvider): IDisposable;

	/**
	 * Get the configured IExternalUriOpener for the uri.
	 * If there is no opener configured, then returns the best opener that can handle the uri.
	 */
	getOpener(uri: URI, ctx: { sourceUri: URI }, token: CancellationToken): Promise<IExternalUriOpener | undefined>;

	/**
	 * Returns the ways to open a link, so that the user can choose one: the openers that can open
	 * it and the editor's default opener. The one that opening the link without choosing uses comes
	 * first; there is none if opening it prompts. Returns no handlers for links that no opener supports.
	 *
	 * @param href The link as written.
	 */
	getLinkHandlers(href: string, token: CancellationToken): Promise<readonly ILinkHandler[]>;
}

/**
 * A way to open a link, such as an external URI opener.
 */
export interface ILinkHandler {
	readonly id: string;
	readonly label: string;

	/**
	 * Whether opening the link without choosing a handler uses this handler.
	 */
	readonly isDefault: boolean;

	open(options?: OpenInternalOptions): Promise<boolean>;
}

interface IValidOpener {
	readonly opener: IExternalUriOpener;
	readonly priority: languages.ExternalUriOpenerPriority;
	readonly targetUri?: URI;
}

function normalizeCanOpenResult(result: ExternalUriOpenerCanOpenResult): { readonly priority: languages.ExternalUriOpenerPriority; readonly targetUri?: URI } {
	return typeof result === 'number' ? { priority: result } : result;
}

/**
 * What opening a uri without choosing an opener uses: an opener, the editor's default opener, or a
 * prompt to choose between the openers.
 *
 * The first preferred opener wins. Otherwise a single opener of `Default` priority wins, and several
 * prompt. Optional openers never win or prompt on their own.
 */
function chooseOpener(validOpeners: readonly IValidOpener[]): IValidOpener | typeof defaultExternalUriOpenerId | 'prompt' {
	const best = validOpeners.at(0);
	if (best?.priority === languages.ExternalUriOpenerPriority.Preferred) {
		return best;
	}
	const defaultPriorityOpeners = validOpeners.filter(value => value.priority === languages.ExternalUriOpenerPriority.Default);
	if (defaultPriorityOpeners.length === 0) {
		return defaultExternalUriOpenerId;
	}
	return defaultPriorityOpeners.length === 1 ? defaultPriorityOpeners[0] : 'prompt';
}

function getDefaultOpenerLabel(): string {
	return isWeb
		? nls.localize('selectOpenerDefaultLabel.web', "Open in New Browser Window")
		: nls.localize('selectOpenerDefaultLabel', "Open in Default Browser");
}

export class ExternalUriOpenerService extends Disposable implements IExternalUriOpenerService, IExternalOpener {

	public readonly _serviceBrand: undefined;

	private readonly _providers = new LinkedList<IExternalOpenerProvider>();

	constructor(
		@IOpenerService private readonly openerService: IOpenerService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
	) {
		super();
		this._register(openerService.registerExternalOpener(this));
	}

	registerExternalOpenerProvider(provider: IExternalOpenerProvider): IDisposable {
		const remove = this._providers.push(provider);
		return { dispose: remove };
	}

	async openExternal(href: string, ctx: IExternalUriOpenContext & { preferredOpenerId?: string }, token: CancellationToken): Promise<boolean> {
		const targetUri = URI.parse(href);
		const allOpeners = await this.getAllOpenersForUri(targetUri);
		if (allOpeners.size === 0) {
			return false;
		}

		const requestedOpener = this.getRequestedOpener(allOpeners, targetUri, ctx.preferredOpenerId);
		if (requestedOpener) {
			if (requestedOpener === defaultExternalUriOpenerId) {
				return false;
			}
			let resolvedTargetUri: URI | undefined;
			try {
				resolvedTargetUri = normalizeCanOpenResult(await requestedOpener.canOpen(ctx.sourceUri, token)).targetUri;
			} catch (e) {
				if (isCancellationError(e)) {
					return false;
				}
				this.logService.error(e);
			}
			return this.openWithOpener(requestedOpener, href, ctx, token, resolvedTargetUri);
		}

		const validOpeners = await this.getValidOpeners(allOpeners, ctx.sourceUri, token);
		const choice = chooseOpener(validOpeners);
		if (choice === 'prompt') {
			return this.showOpenerPrompt(validOpeners, href, ctx, token);
		}
		return choice !== defaultExternalUriOpenerId && this.openWithOpener(choice.opener, href, ctx, token, choice.targetUri);
	}

	private async openWithOpener(opener: IExternalUriOpener, href: string, ctx: IExternalUriOpenContext, token: CancellationToken, targetUri?: URI): Promise<boolean> {
		if (targetUri) {
			if (matchesSomeScheme(targetUri, Schemas.http, Schemas.https, Schemas.command)) {
				this.logService.warn(`ExternalUriOpener '${opener.id}' returned unsupported targetUri scheme '${targetUri.scheme}'.`);
				return false;
			}
			return this.openerService.open(targetUri, {
				fromUserGesture: true,
				allowContributedOpeners: false,
				...(ctx.viewColumn === ViewColumn.Beside ? { openToSide: true } : undefined),
				...(ctx.openInModal ? { openInModal: true } : undefined),
				...(ctx.sourceWindowId !== undefined ? { sourceWindowId: ctx.sourceWindowId } : undefined),
			});
		}
		return opener.openExternalUri(href, ctx, token);
	}

	private wrapOpener(opener: IExternalUriOpener, precomputedTargetUri?: URI): IExternalUriOpener {
		return {
			id: opener.id,
			label: opener.label,
			canOpen: (uri, token) => opener.canOpen(uri, token),
			openExternalUri: async (href, ctx, token) => {
				let targetUri = precomputedTargetUri;
				if (!targetUri) {
					try {
						targetUri = normalizeCanOpenResult(await opener.canOpen(ctx.sourceUri, token)).targetUri;
					} catch (e) {
						if (isCancellationError(e)) {
							return false;
						}
						this.logService.error(e);
					}
				}
				return this.openWithOpener(opener, href, ctx, token, targetUri);
			},
		};
	}

	async getOpener(targetUri: URI, ctx: { sourceUri: URI }, token: CancellationToken): Promise<IExternalUriOpener | undefined> {
		const allOpeners = await this.getAllOpenersForUri(targetUri);
		const requestedOpener = this.getRequestedOpener(allOpeners, targetUri, undefined);
		if (requestedOpener) {
			return requestedOpener === defaultExternalUriOpenerId ? undefined : this.wrapOpener(requestedOpener);
		}
		const best = (await this.getValidOpeners(allOpeners, ctx.sourceUri, token)).at(0);
		return best ? this.wrapOpener(best.opener, best.targetUri) : undefined;
	}

	async getLinkHandlers(href: string, token: CancellationToken): Promise<readonly ILinkHandler[]> {
		const targetUri = URI.parse(href);
		const allOpeners = await this.getAllOpenersForUri(targetUri);
		if (allOpeners.size === 0) {
			return [];
		}

		const validOpeners = await this.getValidOpeners(allOpeners, targetUri, token);
		const requestedOpener = this.getRequestedOpener(allOpeners, targetUri, undefined);
		const choice = requestedOpener ?? chooseOpener(validOpeners);
		const defaultHandlerId = choice === 'prompt' ? undefined : choice === defaultExternalUriOpenerId ? choice : hasKey(choice, { opener: true }) ? choice.opener.id : choice.id;
		const openers = validOpeners.map(value => value.opener);
		if (requestedOpener && requestedOpener !== defaultExternalUriOpenerId && !openers.includes(requestedOpener)) {
			openers.unshift(requestedOpener);
		}

		const handlers = [
			...openers.map(opener => ({ id: opener.id, label: opener.label })),
			{ id: defaultExternalUriOpenerId, label: getDefaultOpenerLabel() },
		].map(({ id, label }): ILinkHandler => ({
			id,
			label,
			isDefault: id === defaultHandlerId,
			open: options => this.openerService.open(href, { ...options, allowContributedOpeners: id }),
		}));
		return [...handlers.filter(handler => handler.isDefault), ...handlers.filter(handler => !handler.isDefault)];
	}

	/**
	 * The opener that the caller or the user's settings ask for. It is used without checking `canOpen`.
	 */
	private getRequestedOpener(allOpeners: ReadonlyMap<string, IExternalUriOpener>, targetUri: URI, preferredOpenerId: string | undefined): IExternalUriOpener | typeof defaultExternalUriOpenerId | undefined {
		if (preferredOpenerId === defaultExternalUriOpenerId) {
			return defaultExternalUriOpenerId;
		}
		return (preferredOpenerId ? allOpeners.get(preferredOpenerId) : undefined) ?? this.getConfiguredOpenerForUri(allOpeners, targetUri);
	}

	/**
	 * The openers that can open the uri, best first; openers of equal priority keep their order.
	 */
	private async getValidOpeners(allOpeners: ReadonlyMap<string, IExternalUriOpener>, sourceUri: URI, token: CancellationToken): Promise<IValidOpener[]> {
		const openers = await Promise.all(Array.from(allOpeners.values(), async (opener): Promise<IValidOpener | undefined> => {
			try {
				const { priority, targetUri } = normalizeCanOpenResult(await opener.canOpen(sourceUri, token));
				return { opener, priority, targetUri };
			} catch (e) {
				if (!isCancellationError(e)) {
					this.logService.error(e);
				}
				return undefined;
			}
		}));
		return openers
			.filter((value): value is IValidOpener => !!value && value.priority !== languages.ExternalUriOpenerPriority.None)
			.sort((a, b) => b.priority - a.priority);
	}

	/**
	 * All openers for the uri, in the order of their providers.
	 */
	private async getAllOpenersForUri(targetUri: URI): Promise<Map<string, IExternalUriOpener>> {
		const openersByProvider = await Promise.all(Array.from(this._providers, provider => Iterable.asyncToArray(provider.getOpeners(targetUri))));
		return new Map(openersByProvider.flat().map(opener => [opener.id, opener]));
	}

	private getConfiguredOpenerForUri(openers: ReadonlyMap<string, IExternalUriOpener>, targetUri: URI): IExternalUriOpener | typeof defaultExternalUriOpenerId | undefined {
		const config = this.configurationService.getValue<ExternalUriOpenersConfiguration>(externalUriOpenersSettingId) || {};
		for (const [uriGlob, id] of Object.entries(config)) {
			if (testUrlMatchesGlob(targetUri, uriGlob)) {
				if (id === defaultExternalUriOpenerId) {
					return defaultExternalUriOpenerId;
				}

				const entry = openers.get(id);
				if (entry) {
					return entry;
				}
			}
		}
		return undefined;
	}

	private async showOpenerPrompt(
		openers: ReadonlyArray<IValidOpener>,
		href: string,
		ctx: IExternalUriOpenContext,
		token: CancellationToken
	): Promise<boolean> {
		type PickItem = IQuickPickItem & { entry?: IValidOpener | 'configureDefault' };

		const items: Array<PickItem | IQuickPickSeparator> = openers.map((entry): PickItem => {
			return {
				label: entry.opener.label,
				entry
			};
		});
		items.push(
			{
				label: getDefaultOpenerLabel(),
				entry: undefined
			},
			{ type: 'separator' },
			{
				label: nls.localize('selectOpenerConfigureTitle', "Configure default opener..."),
				entry: 'configureDefault'
			});

		const picked = await this.quickInputService.pick(items, {
			placeHolder: nls.localize('selectOpenerPlaceHolder', "How would you like to open: {0}", URI.parse(href).toString())
		});

		if (!picked) {
			// Still cancel the default opener here since we prompted the user
			return true;
		}

		if (typeof picked.entry === 'undefined') {
			return false; // Fallback to default opener
		} else if (picked.entry === 'configureDefault') {
			await this.preferencesService.openUserSettings({
				jsonEditor: true,
				revealSetting: { key: externalUriOpenersSettingId, edit: true }
			});
			return true;
		} else {
			return this.openWithOpener(picked.entry.opener, href, ctx, token, picked.entry.targetUri);
		}
	}
}
