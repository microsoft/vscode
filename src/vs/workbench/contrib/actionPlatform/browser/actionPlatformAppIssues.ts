/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { appIssuesArgv, githubRepository, IAppIssue, parseAppIssues } from '../common/actionPlatformAppIssues.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const IActionPlatformAppIssues = createDecorator<IActionPlatformAppIssues>('actionPlatformAppIssues');

export interface IAppIssuesResult {
	readonly issues: readonly IAppIssue[];
	readonly error?: string;
}

/**
 * Open issues of an app, read from its code host with the gh CLI.
 */
export interface IActionPlatformAppIssues {
	readonly _serviceBrand: undefined;

	readonly onDidChange: Event<void>;

	list(app: IWorkspaceApp, token: CancellationToken): Promise<IAppIssuesResult>;

	refresh(): void;
}

const CACHE_MS = 60_000;

interface ICacheEntry {
	readonly at: number;
	readonly result: IAppIssuesResult;
}

class ActionPlatformAppIssues extends Disposable implements IActionPlatformAppIssues {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly cache = new Map<string, ICacheEntry>();
	private readonly pending = new Map<string, Promise<IAppIssuesResult>>();

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
	) {
		super();
	}

	async list(app: IWorkspaceApp, token: CancellationToken): Promise<IAppIssuesResult> {
		const cached = this.cache.get(app.key);

		if (cached && Date.now() - cached.at < CACHE_MS) {
			return cached.result;
		}

		let request = this.pending.get(app.key);

		if (!request) {
			request = this.fetch(app).finally(() => this.pending.delete(app.key));
			this.pending.set(app.key, request);
		}

		const result = await request;

		if (token.isCancellationRequested) {
			return { issues: [] };
		}

		return result;
	}

	refresh(): void {
		this.cache.clear();
		this._onDidChange.fire();
	}

	private async fetch(app: IWorkspaceApp): Promise<IAppIssuesResult> {
		const result = await this.run(app);

		this.cache.set(app.key, { at: Date.now(), result });

		return result;
	}

	private async run(app: IWorkspaceApp): Promise<IAppIssuesResult> {
		const repository = githubRepository(app.app.url);

		if (!repository) {
			return { issues: [] };
		}

		try {
			const run = await this.platform.runCommand({ cwd: this.workspaces.isCloned(app) ? app.folder.fsPath : '/', argv: appIssuesArgv(repository), timeoutMs: 30_000 });

			if (run.timedOut) {
				return unavailable(localize('actionPlatform.issues.timedOut', "timed out"));
			}

			if (run.code !== 0) {
				return unavailable(firstLine(run.output));
			}

			const parsed = parseAppIssues(run.output);

			return parsed.error ? unavailable(parsed.error) : { issues: parsed.issues };
		} catch (err) {
			return unavailable(toErrorMessage(err));
		}
	}
}

function unavailable(reason: string): IAppIssuesResult {
	return { issues: [], error: localize('actionPlatform.issues.unavailable', "gh unavailable: {0}", reason) };
}

function firstLine(output: string): string {
	return output.trim().split('\n')[0] || localize('actionPlatform.issues.noOutput', "no output");
}

registerSingleton(IActionPlatformAppIssues, ActionPlatformAppIssues, InstantiationType.Delayed);
