/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isValidBasename } from '../../../../base/common/extpath.js';
import { parse, ParseError } from '../../../../base/common/json.js';
import { applyEdits, setProperty } from '../../../../base/common/jsonEdit.js';
import { FormattingOptions } from '../../../../base/common/jsonFormatter.js';
import { Schemas } from '../../../../base/common/network.js';
import { isWindows } from '../../../../base/common/platform.js';
import { basename, dirname, IExtUri } from '../../../../base/common/resources.js';
import { hasKey, isObject } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { WORKSPACE_SUFFIX } from '../../../../platform/workspace/common/workspace.js';
import { getStoredWorkspaceFolder, IStoredWorkspaceFolder, isStoredWorkspaceFolder, toWorkspaceFolders } from '../../../../platform/workspaces/common/workspaces.js';

/**
 * The most characters of a workspace's description that are read from its file, which anyone may have written: the
 * description is sent to the agent with the sessions of the workspace.
 */
export const SESSION_WORKSPACE_DESCRIPTION_MAX_LENGTH = 1000;

/** The name, icon, color and description stored in a `.code-workspace` file. */
export interface ISessionWorkspaceFileMetadata {
	/** The `name` property, or else the file name without its suffix, as VS Code names the workspace. */
	readonly name: string;
	readonly icon?: string;
	readonly color?: string;
	/** What tells the agent how the workspace's folders relate, at most {@link SESSION_WORKSPACE_DESCRIPTION_MAX_LENGTH} characters. */
	readonly description?: string;
}

/** The content of a `.code-workspace` file that the Agents window reads. */
export interface ISessionWorkspaceFileContent extends ISessionWorkspaceFileMetadata {
	readonly folders: URI[];
	/** Whether invalid folder entries, or folder paths that are ambiguous in a remote workspace, were skipped. */
	readonly hasErrors: boolean;
}

/** Edits to a `.code-workspace` file; omitted fields are unchanged and `null` removes the property. */
export interface ISessionWorkspaceFileEdit {
	readonly name?: string;
	readonly folders?: readonly URI[];
	readonly icon?: string | null;
	readonly color?: string | null;
	readonly description?: string | null;
}

const NAME_PROPERTY = 'name';
const ICON_PROPERTY = 'icon';
const COLOR_PROPERTY = 'color';
const DESCRIPTION_PROPERTY = 'description';
const FOLDERS_PROPERTY = 'folders';

const formattingOptions: FormattingOptions = { insertSpaces: false, tabSize: 4, eol: '\n' };

interface IParsedWorkspaceFile {
	readonly stored: { readonly name?: unknown; readonly icon?: unknown; readonly color?: unknown; readonly description?: unknown };
	readonly folders: IStoredWorkspaceFolder[];
	/** The folder entries that are not read: invalid ones, and paths in a local file of a remote workspace. */
	readonly skipped: unknown[];
	/** Whether folder paths in the file are paths on a remote and not on this computer. */
	readonly remotePaths: boolean;
}

/** Reads and edits the workspace-file format shared by the Agents window's workspace services. */
export class SessionWorkspaceFile {

	constructor(private readonly extUri: IExtUri) { }

	/** A file name for an owned workspace file, so that VS Code names its window after the workspace. */
	toFileName(name: string, isWindowsOS: boolean = isWindows): string {
		const sanitized = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim();
		const fileName = `${sanitized}${WORKSPACE_SUFFIX}`;
		// Names that the file system reserves, such as `CON` on Windows
		return sanitized && isValidBasename(fileName, isWindowsOS) ? fileName : `workspace${WORKSPACE_SUFFIX}`;
	}

	/** The file name of a `.code-workspace` file without its suffix. */
	getBasename(uri: URI): string {
		const name = basename(uri);
		return name.endsWith(WORKSPACE_SUFFIX) ? name.slice(0, -WORKSPACE_SUFFIX.length) : name;
	}

	/**
	 * Parses a `.code-workspace` file, throwing when it is not a valid workspace file. Invalid folder entries are skipped, and
	 * so are folder paths in a local file of a remote workspace, which are paths on the remote and not on this computer.
	 */
	parse(content: string, uri: URI, options?: { readonly remoteAuthority?: string }): ISessionWorkspaceFileContent {
		const { stored, folders, skipped } = this._readWorkspaceFile(content, uri, options?.remoteAuthority);
		return { ...this._readWorkspaceFileMetadata(stored, uri), folders: toWorkspaceFolders(folders, uri, this.extUri).map(folder => folder.uri), hasErrors: skipped.length > 0 };
	}

	/**
	 * Applies `edit`, preserving comments and other properties, and keeping unread folder entries after the written ones.
	 * Folder paths are relative unless `forceAbsolute` is set. Throws for invalid existing content or results.
	 * Local files use URIs for remote folders. `remoteAuthority`, when set, is the remote VS Code opened the file in
	 * and takes precedence over the file's own `remoteAuthority`.
	 */
	stringify(uri: URI, edit: ISessionWorkspaceFileEdit, options?: { readonly existing?: string; readonly forceAbsolute?: boolean; readonly remoteAuthority?: string }): string {
		const existing = options?.existing !== undefined ? this._readWorkspaceFile(options.existing, uri, options.remoteAuthority) : undefined;
		let content = options?.existing ?? '{}';
		if (edit.folders) {
			const configFolder = dirname(uri);
			// Folders keep the names given to them in the file, which `${workspaceFolder:name}` variables refer to
			const names = new Map<string, string>();
			for (const folder of existing ? toWorkspaceFolders(existing.folders, uri, this.extUri) : []) {
				if (folder.raw?.name) {
					names.set(this.extUri.getComparisonKey(folder.uri), folder.raw.name);
				}
			}
			const folders: unknown[] = [
				...edit.folders.map(folder => {
					const name = names.get(this.extUri.getComparisonKey(folder));
					return existing?.remotePaths || (!existing && uri.scheme === Schemas.file && options?.remoteAuthority)
						? { ...(name ? { name } : {}), uri: folder.toString(true) }
						: getStoredWorkspaceFolder(folder, !!options?.forceAbsolute, name, configFolder, this.extUri);
				}),
				...existing?.skipped ?? [],
			];
			content = applyEdits(content, setProperty(content, [FOLDERS_PROPERTY], folders, formattingOptions));
		}
		if (edit.name !== undefined) {
			content = applyEdits(content, setProperty(content, [NAME_PROPERTY], edit.name, formattingOptions));
		}
		if (edit.icon !== undefined) {
			content = applyEdits(content, setProperty(content, [ICON_PROPERTY], edit.icon ?? undefined, formattingOptions));
		}
		if (edit.color !== undefined) {
			content = applyEdits(content, setProperty(content, [COLOR_PROPERTY], edit.color ?? undefined, formattingOptions));
		}
		if (edit.description !== undefined) {
			// An empty description is no description
			content = applyEdits(content, setProperty(content, [DESCRIPTION_PROPERTY], edit.description?.trim() || undefined, formattingOptions));
		}
		content = content.endsWith('\n') ? content : `${content}\n`;
		this.parse(content, uri);
		return content;
	}

	/**
	 * Whether a local `.code-workspace` file has folder paths without saying which computer they are on: they are paths on a
	 * remote when VS Code opened the file in one, so only VS Code's recently opened list tells.
	 */
	hasAmbiguousFolderPaths(content: string, uri: URI): boolean {
		const { folders, remotePaths } = this._readWorkspaceFile(content, uri, undefined);
		return uri.scheme === Schemas.file && !remotePaths && folders.some(folder => hasKey(folder, { path: true }));
	}

	private _readWorkspaceFile(content: string, uri: URI, remoteAuthorityOverride: string | undefined): IParsedWorkspaceFile {
		const invalid = () => new Error(localize('invalidWorkspaceFile', "'{0}' is not a valid workspace file.", basename(uri)));
		const errors: ParseError[] = [];
		const stored: { folders?: unknown; remoteAuthority?: unknown; name?: unknown; icon?: unknown; color?: unknown; description?: unknown } | undefined = parse(content, errors);
		if (errors.length || !isObject(stored) || !Array.isArray(stored.folders)) {
			throw invalid();
		}
		const remoteAuthority = remoteAuthorityOverride || (typeof stored.remoteAuthority === 'string' ? stored.remoteAuthority : undefined);
		const remotePaths = uri.scheme === Schemas.file && !!remoteAuthority;
		const folders: IStoredWorkspaceFolder[] = [];
		const skipped: unknown[] = [];
		for (const folder of stored.folders) {
			if (!isStoredWorkspaceFolder(folder) || (remotePaths && hasKey(folder, { path: true }))) {
				skipped.push(folder);
				continue;
			}
			if (hasKey(folder, { uri: true })) {
				try {
					URI.parse(folder.uri, true);
				} catch {
					throw invalid();
				}
			}
			folders.push(folder);
		}
		return { stored, folders, skipped, remotePaths };
	}

	/** Reads the name, icon, color and description of a parsed `.code-workspace` file. */
	private _readWorkspaceFileMetadata(stored: IParsedWorkspaceFile['stored'], uri: URI): ISessionWorkspaceFileMetadata {
		const icon = this._readStringProperty(stored.icon);
		const color = this._readStringProperty(stored.color);
		const description = this._readStringProperty(stored.description)?.slice(0, SESSION_WORKSPACE_DESCRIPTION_MAX_LENGTH);
		return { name: this._readStringProperty(stored.name) ?? this.getBasename(uri), ...(icon ? { icon } : {}), ...(color ? { color } : {}), ...(description ? { description } : {}) };
	}

	private _readStringProperty(value: unknown): string | undefined {
		return typeof value === 'string' && value.trim() ? value.trim() : undefined;
	}
}
