/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IExtensionGalleryManifest } from '../../../../platform/extensionManagement/common/extensionGalleryManifest.js';
import { FilterType, SortBy } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { EXTENSION_CATEGORIES } from '../../../../platform/extensions/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, IExtensionFeaturesRegistry } from '../../../services/extensionManagement/common/extensionFeatures.js';

const MARKETPLACE_FILTERS = ['web', 'tag', 'ext', 'publisher'];
const LOCAL_FILTERS = ['installed', 'updates', 'outdated', 'recentlyupdated', 'restartrequired', 'enabled', 'disabled', 'builtin'];

/**
 * Which other filters are kept when a filter is applied. All others don't have an effect or no results together with it.
 */
const COMBINABLE_FILTERS: Record<string, readonly string[] | undefined> = {
	category: [...MARKETPLACE_FILTERS, 'featured', 'popular', 'recentlypublished', ...LOCAL_FILTERS],
	featured: [...MARKETPLACE_FILTERS, 'category', 'popular', 'recentlypublished'],
	popular: [...MARKETPLACE_FILTERS, 'category', 'featured'],
	recentlypublished: [...MARKETPLACE_FILTERS, 'category', 'featured'],
	installed: ['category'],
	updates: ['category'],
	enabled: ['category', 'builtin'],
	disabled: ['category', 'builtin'],
	builtin: ['category', 'enabled', 'disabled'],
};

/**
 * @returns the lower case name of the filter, or `undefined` for a search term. Filters with a value, such as
 * `@recommended:keymaps`, are different from those without, except for the ones that always have one.
 */
function getFilterName(part: string): string | undefined {
	const match = /^@?(?<name>category|tag|ext|publisher):/i.exec(part) ?? /^@(?<name>.+)$/.exec(part);
	return match?.groups?.name.toLowerCase();
}

export class Query {

	constructor(public value: string, public sortBy: string) {
		this.value = value.trim();
	}

	static suggestions(query: string, galleryManifest: IExtensionGalleryManifest | null): string[] {

		const commands = ['installed', 'updates', 'enabled', 'disabled', 'builtin', 'contribute'];
		if (galleryManifest?.capabilities.extensionQuery?.filtering?.some(c => c.name === FilterType.Featured)) {
			commands.push('featured');
		}

		commands.push(...['mcp', 'agentPlugins', 'popular', 'recommended', 'recentlyPublished', 'workspaceUnsupported', 'deprecated', 'sort']);
		const isCategoriesEnabled = galleryManifest?.capabilities.extensionQuery?.filtering?.some(c => c.name === FilterType.Category);
		if (isCategoriesEnabled) {
			commands.push('category');
		}

		commands.push(...['tag', 'ext', 'id', 'outdated', 'recentlyUpdated', 'restartRequired']);
		const sortCommands = [];
		if (galleryManifest?.capabilities.extensionQuery?.sorting?.some(c => c.name === SortBy.InstallCount)) {
			sortCommands.push('installs');
		}
		if (galleryManifest?.capabilities.extensionQuery?.sorting?.some(c => c.name === SortBy.WeightedRating)) {
			sortCommands.push('rating');
		}
		sortCommands.push('name', 'publishedDate', 'updateDate');

		const contributeCommands = [];
		for (const feature of Registry.as<IExtensionFeaturesRegistry>(Extensions.ExtensionFeaturesRegistry).getExtensionFeatures()) {
			contributeCommands.push(feature.id);
		}

		const subcommands = {
			'sort': sortCommands,
			'category': isCategoriesEnabled ? EXTENSION_CATEGORIES.map(c => `"${c.toLowerCase()}"`) : [],
			'tag': [''],
			'ext': [''],
			'id': [''],
			'contribute': contributeCommands
		} as const;

		const queryContains = (substr: string) => query.indexOf(substr) > -1;
		const hasSort = subcommands.sort.some(subcommand => queryContains(`@sort:${subcommand}`));
		const hasCategory = subcommands.category.some(subcommand => queryContains(`@category:${subcommand}`));

		return commands.flatMap(command => {
			if (hasSort && command === 'sort' || hasCategory && command === 'category') {
				return [];
			}
			if (command in subcommands) {
				return (subcommands as Record<string, readonly string[]>)[command]
					.map(subcommand => `@${command}:${subcommand}${subcommand === '' ? '' : ' '}`);
			}
			else {
				return queryContains(`@${command}`) ? [] : [`@${command} `];
			}
		});
	}

	static parse(value: string): Query {
		let sortBy = '';
		value = value.replace(/@sort:(\w+)(-\w*)?/g, (match, by: string, order: string) => {
			sortBy = by;

			return '';
		});
		return new Query(value, sortBy);
	}

	/**
	 * Applies a filter such as `@installed` or `@category:"themes"`. Search terms are kept, and so are those
	 * filters that can be combined with the new one.
	 */
	withFilter(filter: string): Query {
		const newFilter = getFilterName(filter);
		const combinableFilters = COMBINABLE_FILTERS[newFilter ?? ''] ?? [];
		const parts = [filter];
		for (const part of this.value.match(/(?:"[^"]*"|\S)+/g) ?? []) {
			const existingFilter = getFilterName(part);
			if (!existingFilter || combinableFilters.includes(existingFilter)) {
				parts.push(part);
			}
		}

		// Some filters are only recognized in front of the search terms
		const order = (part: string) => {
			const name = getFilterName(part);
			return !name ? 2 : name === 'category' ? 1 : 0;
		};
		parts.sort((a, b) => order(a) - order(b));

		// These filters are sort orders themselves
		const sortBy = newFilter === 'popular' || newFilter === 'recentlypublished' ? '' : this.sortBy;

		return new Query(parts.join(' '), sortBy);
	}

	toString(): string {
		let result = this.value;

		if (this.sortBy) {
			result = `${result}${result ? ' ' : ''}@sort:${this.sortBy}`;
		}
		return result;
	}

	isValid(): boolean {
		return !/@outdated/.test(this.value);
	}

	containsMcpTerm(): boolean {
		return /(^|[^a-z0-9_])mcp($|[^a-z0-9_])/i.test(this.value);
	}

	equals(other: Query): boolean {
		return this.value === other.value && this.sortBy === other.sortBy;
	}
}
