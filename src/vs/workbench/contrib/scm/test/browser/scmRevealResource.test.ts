/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { extUri, IExtUri } from '../../../../../base/common/resources.js';
import { ResourceTree } from '../../../../../base/common/resourceTree.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SCMViewPane } from '../../browser/scmViewPane.js';
import { ISCMRepository, ISCMResource, ISCMResourceGroup, ViewMode } from '../../common/scm.js';

interface IRevealResourceHarness {
	readonly viewMode: ViewMode;
	readonly scmViewService: { readonly visibleRepositories: readonly ISCMRepository[] };
	readonly items: Map<ISCMRepository, unknown>;
	readonly uriIdentityService: { readonly extUri: IExtUri };
	readonly tree: {
		expandTo(resource: unknown): Promise<void>;
		reveal(resource: unknown): void;
		setSelection(elements: unknown[]): void;
		setFocus(elements: unknown[]): void;
	};
	matchesUri(resource: ISCMResource, uri: URI): boolean;
}

const revealResource = Reflect.get(SCMViewPane.prototype, 'revealResource') as (this: IRevealResourceHarness, uri: URI, expandCollapsed: boolean) => Promise<void>;
const matchesUri = Reflect.get(SCMViewPane.prototype, 'matchesUri') as (this: { readonly uriIdentityService: { readonly extUri: IExtUri } }, resource: ISCMResource, uri: URI) => boolean;

suite('SCM view pane - reveal resource', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createGroup(sourceUri: URI): { group: ISCMResourceGroup; resource: ISCMResource } {
		const resource = { sourceUri } as unknown as ISCMResource;
		const group = { resources: [resource] } as unknown as ISCMResourceGroup;
		const resourceTree = new ResourceTree<ISCMResource, ISCMResourceGroup>(group, URI.file('/repo'), extUri);
		resourceTree.add(sourceUri, resource);
		(group as { resourceTree: ResourceTree<ISCMResource, ISCMResourceGroup> }).resourceTree = resourceTree;
		(resource as { resourceGroup: ISCMResourceGroup }).resourceGroup = group;
		return { group, resource };
	}

	function createHarness(repository: ISCMRepository, revealed: ISCMResource[]): IRevealResourceHarness {
		return {
			viewMode: ViewMode.Tree,
			scmViewService: { visibleRepositories: [repository] },
			items: new Map([[repository, {}]]),
			uriIdentityService: { extUri },
			tree: {
				expandTo: async resource => { revealed.push(resource as ISCMResource); },
				reveal: () => { },
				setSelection: () => { },
				setFocus: () => { }
			},
			matchesUri(resource, uri) {
				return matchesUri.call(this, resource, uri);
			}
		};
	}

	test('ignores a tree node that only matches the resource path', async () => {
		const workingCopyUri = URI.file('/repo/foo.txt');
		const ancestorUri = workingCopyUri.with({ query: 'rev=parent' });
		const workingCopy = createGroup(workingCopyUri);
		const ancestor = createGroup(ancestorUri);
		const repository = { provider: { groups: [workingCopy.group, ancestor.group] } } as unknown as ISCMRepository;
		const revealed: ISCMResource[] = [];
		const harness = createHarness(repository, revealed);

		await revealResource.call(harness, workingCopyUri, true);

		assert.deepStrictEqual(revealed, [workingCopy.resource]);
	});
});
