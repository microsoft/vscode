/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IExpression, parse, ParsedExpression } from '../../../../base/common/glob.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IObservable, IReader, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { Schemas } from '../../../../base/common/network.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { isObject } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { parseChangesetUri } from '../../../../platform/agentHost/common/changesetUri.js';
import { GITHUB_REMOTE_FILE_SCHEME, IChat, ISession, ISessionChangeset, ISessionFileChange, SESSION_CHANGES_CHANGESET_ID } from '../../../services/sessions/common/session.js';
import { DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS, observableSessionChangesTestFilesSeparated, SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING } from '../../sessions/common/changes.js';
import { getChangesEditorFileResource } from './changesEditorLabels.js';

/** Session changes split into regular files and, while separation is enabled, test files. */
export interface ISessionChangesByKind<T = ISessionFileChange> {
	readonly files: readonly T[];
	readonly testFiles: readonly T[];
}

/** Working directories of the active changeset for matching relative test-file glob patterns. */
export function getChangesetWorkingDirectories(
	session: ISession | undefined,
	chat: IChat | undefined,
	changeset: ISessionChangeset | undefined,
	reader: IReader,
): readonly URI[] {
	// A peer chat can publish its own `session` changeset whose resource is owned by the chat (`sessionUri === undefined`),
	// while a session-wide `session` changeset has no chat owner.
	const isSessionOwned = changeset?.id === SESSION_CHANGES_CHANGESET_ID
		&& (!changeset.resource || parseChangesetUri(changeset.resource.toString())?.sessionUri !== undefined);
	const workspace = isSessionOwned
		? session?.workspace?.read(reader)
		: (chat?.workspace?.read(reader) ?? session?.workspace?.read(reader));
	return workspace?.folders.map(folder => folder.workingDirectory) ?? [];
}

/** The enabled patterns of a test file patterns setting value; other values use the default patterns. */
function getTestFileExpression(value: unknown): IExpression {
	const patterns = isObject(value) ? value as Record<string, unknown> : DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS;
	const expression: IExpression = Object.create(null);
	for (const [pattern, enabled] of Object.entries(patterns)) {
		if (enabled === true) {
			expression[pattern] = true;
		}
	}
	return expression;
}

const MAX_CACHED_MATCHERS = 64;

/** Applies the shared test-file separation preference to session changes. */
export class SessionChangesTestFileSeparator extends Disposable {

	private readonly _testFilesSeparated: IObservable<boolean>;
	private readonly _testFilePatternsChanged: IObservable<void>;
	private readonly _matchers = new Map<string, ParsedExpression>();

	constructor(
		private readonly _configurationService: IConfigurationService,
		storageService: IStorageService,
	) {
		super();
		this._testFilesSeparated = observableSessionChangesTestFilesSeparated(this, storageService, this._store);
		const onDidChangeTestFilePatterns = Event.filter(
			_configurationService.onDidChangeConfiguration,
			event => event.affectsConfiguration(SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING),
		);
		this._register(onDidChangeTestFilePatterns(() => this._matchers.clear()));
		this._testFilePatternsChanged = observableSignalFromEvent(this, onDidChangeTestFilePatterns);
	}

	/** Splits `changes`. Patterns match paths relative to whichever of `workingDirectories` contains a file; they are read only while separation is enabled. */
	separate(changes: readonly ISessionFileChange[], workingDirectories: IObservable<readonly URI[]>, reader: IReader): ISessionChangesByKind {
		if (!this._testFilesSeparated.read(reader)) {
			return { files: changes, testFiles: [] };
		}

		this._testFilePatternsChanged.read(reader);
		const directories = workingDirectories.read(reader);
		const files: ISessionFileChange[] = [];
		const testFiles: ISessionFileChange[] = [];
		for (const change of changes) {
			(this._isTestFile(change, directories) ? testFiles : files).push(change);
		}
		return { files, testFiles };
	}

	private _isTestFile(change: ISessionFileChange, workingDirectories: readonly URI[]): boolean {
		const resource = getChangesEditorFileResource(change);
		const configResource = getTestFileConfigResource(resource, workingDirectories);
		const expression = getTestFileExpression(this._configurationService.getValue(SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING, { resource: configResource }));
		const key = JSON.stringify(expression);
		let matcher = this._matchers.get(key);
		if (!matcher) {
			if (this._matchers.size >= MAX_CACHED_MATCHERS) {
				this._matchers.clear();
			}
			matcher = parse(expression);
			this._matchers.set(key, matcher);
		}
		// The expression has no sibling clauses, so it matches synchronously.
		return typeof matcher(getTestFileMatchPath(resource, workingDirectories)) === 'string';
	}
}

/**
 * Resolves the resource used for folder-scoped configuration lookup. PR diffs carry `copilot-pr:` URIs while the
 * repository folder is mounted under `github-remote-file://`, so map them onto that folder to honor repo overrides.
 */
function getTestFileConfigResource(resource: URI, workingDirectories: readonly URI[]): URI {
	if (resource.scheme === Schemas.copilotPr) {
		const remoteRoot = workingDirectories.find(dir => dir.scheme === GITHUB_REMOTE_FILE_SCHEME);
		if (remoteRoot) {
			const relative = resource.path.replace(/^\/+/, '');
			return relative ? extUriBiasedIgnorePathCase.joinPath(remoteRoot, relative) : remoteRoot;
		}
	}
	return resource;
}

/**
 * Like `files.exclude`, patterns match the path relative to the deepest working directory that contains the file, so
 * folders above a checkout (such as a parent named `test`) and nested roots behave predictably regardless of folder order.
 */
function getTestFileMatchPath(resource: URI, workingDirectories: readonly URI[]): string {
	let bestPath: string | undefined;
	for (const workingDirectory of workingDirectories) {
		if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, workingDirectory)) {
			const path = extUriBiasedIgnorePathCase.relativePath(workingDirectory, resource);
			if (path && (bestPath === undefined || path.length < bestPath.length)) {
				bestPath = path;
			}
		}
	}
	if (bestPath !== undefined) {
		return bestPath;
	}
	if (resource.scheme === GITHUB_REMOTE_FILE_SCHEME) {
		// Strip /{owner}/{repo}/{ref}/ so patterns match repo-relative paths.
		const segments = resource.path.split('/').filter(Boolean);
		if (segments.length > 3) {
			return segments.slice(3).join('/');
		}
	}
	return resource.path.replace(/^\/+/, '');
}
