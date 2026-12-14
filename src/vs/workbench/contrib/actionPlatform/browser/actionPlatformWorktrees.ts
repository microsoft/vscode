/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IActionPlatformWorktree } from '../common/actionPlatformWorktreesWorkbench.js';

export const IActionPlatformWorktrees = createDecorator<IActionPlatformWorktrees>('actionPlatformWorktrees');

/**
 * Registry of agent worktrees shown in the workbench. The task engine registers worktrees here.
 */
export interface IActionPlatformWorktrees {
	readonly _serviceBrand: undefined;

	readonly onDidChange: Event<void>;

	readonly worktrees: readonly IActionPlatformWorktree[];

	register(worktree: IActionPlatformWorktree): void;

	unregister(path: string): void;

	setLaneWorktrees(worktrees: readonly IActionPlatformWorktree[]): void;

	setWorking(path: string, working: boolean): void;

	isWorking(path: string): boolean;
}

class ActionPlatformWorktrees extends Disposable implements IActionPlatformWorktrees {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly byPath = new Map<string, IActionPlatformWorktree>();
	private readonly lanes = new Map<string, IActionPlatformWorktree>();
	private readonly working = new Set<string>();

	get worktrees(): readonly IActionPlatformWorktree[] {
		const all = new Map(this.lanes);

		for (const [path, worktree] of this.byPath) {
			all.set(path, worktree);
		}

		return [...all.values()];
	}

	register(worktree: IActionPlatformWorktree): void {
		this.byPath.set(worktree.path, worktree);
		this._onDidChange.fire();
	}

	unregister(path: string): void {
		if (this.byPath.delete(path)) {
			if (!this.lanes.has(path)) {
				this.working.delete(path);
			}

			this._onDidChange.fire();
		}
	}

	setLaneWorktrees(worktrees: readonly IActionPlatformWorktree[]): void {
		const next = new Map(worktrees.map(worktree => [worktree.path, worktree]));

		if (sameWorktrees(this.lanes, next)) {
			return;
		}

		this.lanes.clear();

		for (const [path, worktree] of next) {
			this.lanes.set(path, worktree);
		}

		for (const path of [...this.working]) {
			if (!this.byPath.has(path) && !this.lanes.has(path)) {
				this.working.delete(path);
			}
		}

		this._onDidChange.fire();
	}

	setWorking(path: string, working: boolean): void {
		if ((!this.byPath.has(path) && !this.lanes.has(path)) || this.working.has(path) === working) {
			return;
		}

		if (working) {
			this.working.add(path);
		} else {
			this.working.delete(path);
		}

		this._onDidChange.fire();
	}

	isWorking(path: string): boolean {
		return this.working.has(path);
	}
}

function sameWorktrees(a: ReadonlyMap<string, IActionPlatformWorktree>, b: ReadonlyMap<string, IActionPlatformWorktree>): boolean {
	if (a.size !== b.size) {
		return false;
	}

	for (const [path, worktree] of b) {
		const other = a.get(path);

		if (!other || other.app !== worktree.app || other.branch !== worktree.branch || other.taskId !== worktree.taskId || other.provider !== worktree.provider) {
			return false;
		}
	}

	return true;
}

registerSingleton(IActionPlatformWorktrees, ActionPlatformWorktrees, InstantiationType.Delayed);
