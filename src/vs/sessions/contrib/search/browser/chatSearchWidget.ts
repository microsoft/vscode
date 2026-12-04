/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { HighlightedLabel } from '../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer } from '../../../../base/browser/ui/list/list.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { ISearchConfigurationProperties } from '../../../../workbench/services/search/common/search.js';
import { ISessionsChatMatch, SessionsChatSearch } from './sessionsChatSearch.js';

export const InSessionsChatSearch = new RawContextKey<boolean>('inSessionsChatSearch', false);

function title(match: ISessionsChatMatch): string {
	return localize('chatSearch.matchTitle', "{0} — {1}", match.result.title || match.target.session.title.get(), match.host);
}

interface IResultTemplate {
	readonly title: HighlightedLabel;
	readonly snippet: HighlightedLabel;
}

class ChatMatchRenderer implements IListRenderer<ISessionsChatMatch, IResultTemplate> {
	readonly templateId = 'chatMatch';

	renderTemplate(container: HTMLElement): IResultTemplate {
		const row = dom.append(container, dom.$('.chat-search-match'));
		return { title: new HighlightedLabel(row), snippet: new HighlightedLabel(row) };
	}

	renderElement(element: ISessionsChatMatch, index: number, template: IResultTemplate): void {
		const { text, highlights } = element.result.match;
		const heading = title(element);
		template.title.set(heading, [], heading);
		template.snippet.set(text, highlights.map(({ rangeStart, rangeEnd }) => ({ start: rangeStart, end: rangeEnd })), text);
	}

	disposeTemplate(template: IResultTemplate): void {
		template.title.dispose();
		template.snippet.dispose();
	}
}

export class ChatSearchWidget extends Disposable {
	readonly element: HTMLElement;
	private readonly searchInput: InputBox;
	private readonly summary: HTMLElement;
	private readonly results: HTMLElement;
	private readonly list: WorkbenchList<ISessionsChatMatch>;
	private readonly request = this._register(new DisposableStore());
	private readonly scheduler = this._register(new RunOnceScheduler(() => void this.run(false), 0));
	private readonly search: SessionsChatSearch;
	private searching = false;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
	) {
		super();
		this.search = instantiationService.createInstance(SessionsChatSearch);
		this.element = dom.$('.sessions-chat-search');
		const scopedContext = this._register(contextKeys.createScoped(this.element));
		InSessionsChatSearch.bindTo(scopedContext).set(true);
		const scopedInstantiation = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContext])));
		const label = localize('chatSearch.input', "Search chat messages");
		this.searchInput = this._register(new InputBox(dom.append(this.element, dom.$('.chat-search-query')), undefined, {
			ariaLabel: label, placeholder: label, inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(dom.addDisposableListener(this.searchInput.inputElement, dom.EventType.FOCUS, () => {
			this.searchInput.inputElement.setAttribute('aria-description', [
				localize('chatSearch.instructions', "Press Enter to search. Press Down Arrow to navigate the results."),
				accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.Find),
			].filter(Boolean).join(' '));
		}));
		this.summary = dom.append(this.element, dom.$('.chat-search-summary', { role: 'status' }));
		this.results = dom.append(this.element, dom.$('.chat-search-results'));
		const renderer = new ChatMatchRenderer();
		this.list = this._register(scopedInstantiation.createInstance(WorkbenchList<ISessionsChatMatch>, 'SessionsChatSearch', this.results, {
			getHeight: () => 44, getTemplateId: () => renderer.templateId,
		}, [renderer], {
			multipleSelectionSupport: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('chatSearch.results', "Chat search results"),
				getAriaLabel: match => localize('chatSearch.resultLabel', "{0}: {1}", title(match), match.result.match.text),
			},
		}));
		this._register(this.list.onDidOpen(({ element }) => {
			if (element) {
				this.search.open(element).catch(error => {
					if (!isCancellationError(error)) {
						this.notifications.warn(error instanceof Error ? error.message : localize('chatSearch.openFailed', "Could not open the matching turn."));
					}
				});
			}
		}));
		this._register(this.searchInput.onDidChange(text => {
			this.clearResults();
			if (text && this.searchConfig.searchOnType) {
				this.scheduler.schedule(this.searchConfig.searchOnTypeDebouncePeriod);
			}
		}));
		this._register(dom.addDisposableListener(this.searchInput.inputElement, dom.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (!e.isComposing && event.equals(KeyCode.Enter)) {
				dom.EventHelper.stop(e, true);
				void this.run();
			} else if (event.equals(KeyCode.DownArrow) && this.list.length) {
				dom.EventHelper.stop(e, true);
				this.focusResults();
			}
		}));
		this._register(dom.addDisposableListener(this.results, dom.EventType.KEY_DOWN, e => {
			if (new StandardKeyboardEvent(e).equals(KeyCode.Escape)) {
				dom.EventHelper.stop(e, true);
				this.focus();
			}
		}));
		this.clearResults();
	}

	private get searchConfig(): ISearchConfigurationProperties { return this.configuration.getValue<ISearchConfigurationProperties>('search'); }

	private clearResults(): void {
		this.suspend();
		this.list.splice(0, this.list.length);
		this.summary.textContent = this.searchInput.value ? '' : localize('chatSearch.hint', "Search prompts and replies in chats listed by connected agent hosts.");
		this.layout();
	}

	async run(focusResults = this.searchConfig.searchEditor.focusResultsOnSearch): Promise<void> {
		this.clearResults();
		const query = this.searchInput.value;
		if (!query) {
			return;
		}
		const token = cancelOnDispose(this.request);
		this.searching = true;
		this.summary.textContent = localize('chatSearch.searching', "Searching chats…");
		try {
			const { matches, summary } = await this.search.search(query, token);
			if (!token.isCancellationRequested) {
				this.list.splice(0, this.list.length, matches);
				this.summary.textContent = summary;
				this.layout();
				if (focusResults && matches.length && dom.isAncestorOfActiveElement(this.element)) {
					this.focusResults();
				}
			}
		} catch {
			if (!token.isCancellationRequested) {
				this.summary.textContent = localize('chatSearch.queryFailed', "Could not search chats. Run the search again.");
				this.layout();
			}
		} finally {
			if (!token.isCancellationRequested) {
				this.searching = false;
				this.request.clear();
			}
		}
	}

	suspend(): void {
		this.scheduler.cancel();
		this.request.clear();
		if (this.searching) {
			this.searching = false;
			this.summary.textContent = localize('chatSearch.cancelled', "Search cancelled. Press Enter to search again.");
		}
	}

	focus(): void { this.searchInput.focus(); }

	private focusResults(): void {
		this.list.setFocus([0]);
		this.list.domFocus();
	}

	layout(): void {
		this.list.layout(this.results.clientHeight, this.results.clientWidth);
	}
}
