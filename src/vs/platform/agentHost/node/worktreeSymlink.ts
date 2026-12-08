/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs/promises';
import * as path from '../../../base/common/path.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';

/**
 * Validates that `folder` is a strict relative forward-slash path without traversal segments.
 */
function assertSafeRelativeWorktreeFolder(folder: string): string {
	if (!folder || folder.includes('\0') || folder.includes('\\') || folder.startsWith('/') || /^[a-zA-Z]:/.test(folder)) {
		throw new Error(`Cannot create worktree symlink for invalid relative folder '${folder}'.`);
	}
	const segments = folder.split('/');
	if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
		throw new Error(`Cannot create worktree symlink for traversing folder '${folder}'.`);
	}
	return segments.join(path.sep);
}

export async function createWorktreeSymlink(sourceRoot: URI, worktree: URI, folder: string): Promise<boolean> {
	const relativeFolder = assertSafeRelativeWorktreeFolder(folder);
	const sourcePath = path.join(sourceRoot.fsPath, relativeFolder);
	const targetPath = path.join(worktree.fsPath, relativeFolder);
	const targetUri = URI.file(targetPath);
	if (!extUriBiasedIgnorePathCase.isEqualOrParent(targetUri, worktree) || extUriBiasedIgnorePathCase.isEqual(targetUri, worktree)) {
		throw new Error(`Cannot create worktree symlink outside worktree root: '${folder}'.`);
	}
	const [sourceRootRealPath, sourceRealPath, worktreeRealPath] = await Promise.all([
		fs.realpath(sourceRoot.fsPath),
		fs.realpath(sourcePath),
		fs.realpath(worktree.fsPath),
	]);
	const sourceRealUri = URI.file(sourceRealPath);
	const sourceRootRealUri = URI.file(sourceRootRealPath);
	if (!extUriBiasedIgnorePathCase.isEqualOrParent(sourceRealUri, sourceRootRealUri) || extUriBiasedIgnorePathCase.isEqual(sourceRealUri, sourceRootRealUri)) {
		throw new Error(`Cannot create worktree symlink because source '${folder}' resolves outside repository root.`);
	}
	if (extUriBiasedIgnorePathCase.isEqualOrParent(URI.file(worktreeRealPath), sourceRealUri)) {
		return false;
	}

	await assertTargetParentDoesNotContainSymlink(worktree.fsPath, relativeFolder);

	try {
		await fs.lstat(targetPath);
		return false;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	}

	await fs.mkdir(path.dirname(targetPath), { recursive: true });
	await fs.symlink(sourcePath, targetPath, process.platform === 'win32' ? 'junction' : 'dir');
	return true;
}

async function assertTargetParentDoesNotContainSymlink(worktreeRoot: string, folder: string): Promise<void> {
	const parentFolder = path.dirname(folder);
	if (parentFolder === '.') {
		return;
	}

	let currentPath = worktreeRoot;
	for (const pathSegment of parentFolder.split(path.sep)) {
		currentPath = path.join(currentPath, pathSegment);
		try {
			const stat = await fs.lstat(currentPath);
			if (stat.isSymbolicLink()) {
				throw new Error(`Cannot create worktree symlink because target parent '${currentPath}' is a symbolic link.`);
			}
			if (!stat.isDirectory()) {
				throw new Error(`Cannot create worktree symlink because target parent '${currentPath}' is not a directory.`);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return;
			}
			throw error;
		}
	}
}
