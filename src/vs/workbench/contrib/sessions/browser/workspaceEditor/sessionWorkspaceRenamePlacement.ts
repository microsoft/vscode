/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isDefined } from '../../../../../base/common/types.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { observableSessionWorkspacesEnabled } from '../../common/sessionConfig.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISessionGroupsService } from '../sessionGroupsService.js';
import { ISessionsListModelService } from '../sessionsListModelService.js';
import { SessionsList } from '../views/sessionsList.js';
import { getListedSessionWorkspaceLabel, sessionWorkspaceLabel } from '../views/sessionsListHelpers.js';

/**
 * Keeps a workspace's place in the Sessions lists as it is renamed, while workspaces are enabled, apart from the lists:
 * - as its file is renamed, the group placement of the workspace's row moves from the row's former id to its id, in the
 *   same place among the group's rows;
 * - as its name changes, the section it lists under by name, while groups and workspaces are not separate, gives its group
 *   placement, order, pin, and collapse and show more state to the section of its new name. The former section keeps them
 *   while another workspace or sessions still list under it, such as those of the folder a workspace is named after.
 */
export class SessionWorkspaceRenamePlacementContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionWorkspaceRenamePlacement';

	/** The section each workspace lists under by name, by the id of its row, as last seen while workspaces were enabled. */
	private labelSectionIds = new Map<string, string>();

	constructor(
		@ISessionWorkspacesService private readonly workspacesService: ISessionWorkspacesService,
		@ISessionGroupsService private readonly groupsService: ISessionGroupsService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IConfigurationService configurationService: IConfigurationService,
		@IProductService productService: IProductService,
		@ISessionSectionOrderService private readonly sectionOrderService: ISessionSectionOrderService,
		@ISessionsListModelService private readonly listModelService: ISessionsListModelService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		const enabled = observableSessionWorkspacesEnabled(configurationService, productService);
		this._register(autorun(reader => {
			if (!enabled.read(reader)) {
				this.labelSectionIds.clear();
				return;
			}
			const workspaces = workspacesService.workspaces.read(reader);
			// Compared as the rows' ids compare the files, such as without case where the file system ignores it
			const rowIds = new Set(workspaces.map(workspace => this.getRowId(workspace.uri)));
			// A former file that several workspaces were renamed from is not known to be any one's
			const claims = new Map<string, number>();
			for (const workspace of workspaces) {
				for (const formerRowId of new Set((workspace.previousUris ?? []).map(previous => this.getRowId(previous)))) {
					claims.set(formerRowId, (claims.get(formerRowId) ?? 0) + 1);
				}
			}
			// The former file can be another workspace's now, whose placement it is
			const getFormerRowIds = (workspace: IRecentSessionWorkspace) => (workspace.previousUris ?? []).map(previous => this.getRowId(previous)).filter(formerRowId => !rowIds.has(formerRowId) && claims.get(formerRowId) === 1);
			for (const workspace of workspaces) {
				for (const formerRowId of getFormerRowIds(workspace)) {
					this.groupsService.renameSection(formerRowId, this.getRowId(workspace.uri));
				}
			}
			this.adoptLabelSections(workspaces, getFormerRowIds);
		}));
	}

	/** Gives the state of the sections that renamed workspaces listed under by name to the sections of their names now. */
	private adoptLabelSections(workspaces: readonly IRecentSessionWorkspace[], getFormerRowIds: (workspace: IRecentSessionWorkspace) => readonly string[]): void {
		const labelSectionIds = new Map(workspaces.map(workspace => [this.getRowId(workspace.uri), this.getLabelSectionId(workspace)]));
		const renames: [formerSectionId: string, sectionId: string][] = [];
		for (const workspace of workspaces) {
			const rowId = this.getRowId(workspace.uri);
			const sectionId = labelSectionIds.get(rowId)!;
			// Under its file now, or under the file it had before a rename
			const formerSectionId = [rowId, ...getFormerRowIds(workspace)].map(id => this.labelSectionIds.get(id)).find(isDefined);
			if (formerSectionId !== undefined && formerSectionId !== sectionId) {
				renames.push([formerSectionId, sectionId]);
			}
		}
		this.labelSectionIds = labelSectionIds;
		if (renames.length === 0) {
			return;
		}
		const listedSectionIds = new Set([...labelSectionIds.values(), ...this.sessionsManagementService.getSessions().map(session => `workspace:${sessionWorkspaceLabel(session, this.workspacesService)}`)]);
		for (const [formerSectionId, sectionId] of renames) {
			this.adoptLabelSection(formerSectionId, sectionId, listedSectionIds.has(formerSectionId));
		}
	}

	/** Gives a section's state to the section of the new name; the former section keeps it with `keepFormer`. */
	private adoptLabelSection(formerSectionId: string, sectionId: string, keepFormer: boolean): void {
		const parentId = this.groupsService.getGroupOfSection(formerSectionId);
		if (!keepFormer) {
			this.groupsService.renameSection(formerSectionId, sectionId);
		} else if (parentId !== undefined && this.groupsService.getGroupOfSection(sectionId) === undefined) {
			this.groupsService.moveSection(sectionId, parentId, { siblingId: formerSectionId, position: 'after' });
		}
		this.sectionOrderService.adoptPosition(formerSectionId, sectionId);
		this.listModelService.adoptSectionPin(formerSectionId, sectionId);
		if (!keepFormer) {
			this.listModelService.unpinSection(formerSectionId);
		}
		SessionsList.adoptSectionState(this.storageService, formerSectionId, sectionId, keepFormer);
	}

	/** The id of a workspace's row in the Sessions list, as Group by Workspace gives it. */
	private getRowId(uri: URI): string {
		return `workspace:${this.uriIdentityService.extUri.getComparisonKey(uri)}`;
	}

	/** The id of the section that a workspace lists under by name, while groups and workspaces are not separate. */
	private getLabelSectionId(workspace: IRecentSessionWorkspace): string {
		return `workspace:${getListedSessionWorkspaceLabel(workspace, this.uriIdentityService.extUri)}`;
	}
}
