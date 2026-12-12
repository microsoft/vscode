/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../../base/common/types.js';

interface IHasCheckoutOperationMeta {
	readonly _meta?: Record<string, unknown>;
}

const TREEISH_META_KEY = 'treeish';
const PRE_CHECKOUT_ACTION_META_KEY = 'preCheckoutAction';
const PULL_REQUEST_URL_META_KEY = 'vscode.pullRequestUrl';
const DIRTY_WORKING_TREE_ERROR_REASON = 'dirtyWorkingTree';
const BRANCH_CONFLICT_ERROR_REASON = 'branchConflict';
const ERROR_REASON_KEY = 'reason';

export const enum CheckoutOperationPreAction {
	Stash = 'stash',
	Commit = 'commit',
}

/**
 * Creates request metadata for a Checkout changeset operation. With `pullRequestUrl`, `treeish` is the head branch of
 * that pull request: the host fetches it from the remote of the pull request's repository and, when no local branch of
 * that name exists, creates one tracking it before checking it out. A local branch of that name that differs from it
 * fails the operation with {@link checkoutOperationBranchConflictErrorData}.
 */
export function checkoutOperationMeta(treeish: string, preCheckoutAction?: CheckoutOperationPreAction, pullRequestUrl?: string): Record<string, unknown> {
	return {
		[TREEISH_META_KEY]: treeish,
		...(preCheckoutAction
			? { [PRE_CHECKOUT_ACTION_META_KEY]: preCheckoutAction }
			: {}),
		...(pullRequestUrl
			? { [PULL_REQUEST_URL_META_KEY]: pullRequestUrl }
			: {}),
	};
}

/** Reads and validates the treeish requested by a Checkout changeset operation. */
export function readCheckoutOperationTreeish(source: IHasCheckoutOperationMeta): string | undefined {
	const meta = source._meta;
	if (!meta) {
		return undefined;
	}
	const treeish = meta[TREEISH_META_KEY];
	return typeof treeish === 'string' && treeish.length > 0 ? treeish : undefined;
}

/** Reads and validates the action requested before a Checkout changeset operation. */
export function readCheckoutOperationPreAction(source: IHasCheckoutOperationMeta): CheckoutOperationPreAction | undefined {
	const meta = source._meta;
	if (!meta) {
		return undefined;
	}
	const preCheckoutAction = meta[PRE_CHECKOUT_ACTION_META_KEY];
	return preCheckoutAction === CheckoutOperationPreAction.Stash || preCheckoutAction === CheckoutOperationPreAction.Commit
		? preCheckoutAction
		: undefined;
}

/** Reads the pull request whose head branch a Checkout changeset operation checks out, if any. */
export function readCheckoutOperationPullRequestUrl(source: IHasCheckoutOperationMeta): string | undefined {
	const pullRequestUrl = source._meta?.[PULL_REQUEST_URL_META_KEY];
	return typeof pullRequestUrl === 'string' && pullRequestUrl.length > 0 ? pullRequestUrl : undefined;
}

/** Creates structured error data for a Checkout operation blocked by a dirty working tree. */
export function checkoutOperationDirtyWorkingTreeErrorData(): Record<string, unknown> {
	return { [ERROR_REASON_KEY]: DIRTY_WORKING_TREE_ERROR_REASON };
}

function hasErrorReason(data: unknown): data is { readonly reason: unknown } {
	return typeof data === 'object' && data !== null && hasKey(data, { reason: true });
}

/** Returns whether error data identifies a Checkout operation blocked by a dirty working tree. */
export function isCheckoutOperationDirtyWorkingTreeErrorData(data: unknown): boolean {
	return hasErrorReason(data) && data.reason === DIRTY_WORKING_TREE_ERROR_REASON;
}

/** Creates structured error data for a pull request Checkout blocked by a local branch of its head branch's name that differs from it. */
export function checkoutOperationBranchConflictErrorData(): Record<string, unknown> {
	return { [ERROR_REASON_KEY]: BRANCH_CONFLICT_ERROR_REASON };
}

/** Returns whether error data identifies a pull request Checkout blocked by a local branch of the same name that differs from it. */
export function isCheckoutOperationBranchConflictErrorData(data: unknown): boolean {
	return hasErrorReason(data) && data.reason === BRANCH_CONFLICT_ERROR_REASON;
}
