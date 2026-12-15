/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { appFolderSegments, folderSegment, IActionPlatformOrganizationRow, IActionPlatformProjectRow, IWorkspaceAppRef } from './actionPlatformWorkspaces.js';

export const WORKSPACE_FILE_EXTENSION = '.code-workspace';
export const WORKSPACE_NAME_SEPARATOR = ' · ';

export interface IWorkspaceFileFolder {
	readonly path: string;
	readonly name: string;
}

function displayName(row: { readonly slug: string; readonly name: string }): string {
	return row.slug || row.name;
}

export function fileNameSegment(value: string): string {
	const cleaned = value.replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, '-').trim().replace(/^\.+|\.+$/g, '');

	return cleaned || '_';
}

export function projectWorkspaceName(organization: IActionPlatformOrganizationRow, project: IActionPlatformProjectRow): string {
	return `${displayName(organization)}${WORKSPACE_NAME_SEPARATOR}${displayName(project)}`;
}

export function organizationWorkspaceName(organization: IActionPlatformOrganizationRow): string {
	return displayName(organization);
}

export function projectWorkspaceSegments(organization: IActionPlatformOrganizationRow, project: IActionPlatformProjectRow): string[] {
	return [
		folderSegment(displayName(organization)),
		folderSegment(displayName(project)),
		`${fileNameSegment(projectWorkspaceName(organization, project))}${WORKSPACE_FILE_EXTENSION}`
	];
}

export function organizationWorkspaceSegments(organization: IActionPlatformOrganizationRow): string[] {
	return [
		folderSegment(displayName(organization)),
		`${fileNameSegment(organizationWorkspaceName(organization))}${WORKSPACE_FILE_EXTENSION}`
	];
}

export function projectWorkspaceFolders(apps: readonly IWorkspaceAppRef[]): IWorkspaceFileFolder[] {
	return apps.map(app => ({ path: app.app.path ?? appFolderSegments(app)[2], name: app.app.name }));
}

export function organizationWorkspaceFolders(apps: readonly IWorkspaceAppRef[]): IWorkspaceFileFolder[] {
	return apps.map(app => {
		const [, project, folder] = appFolderSegments(app);

		return { path: app.app.path ?? `${project}/${folder}`, name: `${app.project.name} / ${app.app.name}` };
	});
}

export function workspaceFileContent(folders: readonly IWorkspaceFileFolder[]): string {
	return `${JSON.stringify({ folders, settings: {} }, undefined, '\t')}\n`;
}
