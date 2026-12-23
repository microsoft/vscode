/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError, raceTimeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { IDefaultAccount, IGitHubDefaultAccount } from '../../../../../base/common/defaultAccount.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { CopilotSeatOrganization, IOrganizationsClient } from '../../../../../platform/github/common/core/organizations.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ChatEntitlement, getChatEntitlement } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchGitHubService } from '../../../../services/github/common/githubService.js';

const seatRequestStoragePrefix = 'chat.planAwareness.seatRequests.';
const pendingCheckInterval = 30 * 60_000;
const eligibilityInterval = 24 * 60 * 60_000;
const retryDelay = 5 * 60_000;
const lookupTimeout = 5_000;

export function getSeatRequestKey(account: IGitHubDefaultAccount, accounts: IDefaultAccountService): string | undefined {
	const host = account.enterprise ? accounts.resolveGitHubUrl('') : 'github.com';
	return host && account.accountId ? `${seatRequestStoragePrefix}${host}/${account.accountId}` : undefined;
}

export function isUnpaidCopilotUser(entitlement: ChatEntitlement): boolean {
	return entitlement === ChatEntitlement.Free || entitlement === ChatEntitlement.Available || entitlement === ChatEntitlement.Unavailable;
}

export function getAccountEntitlement(account: IDefaultAccount | null): ChatEntitlement | undefined {
	return account?.entitlementsData ? getChatEntitlement(account.entitlementsData) : undefined;
}

class MissingSeatGrantError extends Error { }

/** Only use an existing grant for the selected account on the same GitHub server. */
async function getSeatRequestSession(authenticationService: IAuthenticationService, account: IGitHubDefaultAccount): Promise<AuthenticationSession | undefined> {
	const sessions = await authenticationService.getSessions(account.authenticationProvider.id, undefined, { silent: true }, true);
	const selected = sessions.find(session => session.id === account.sessionId && session.account.id === account.accountId);
	return selected && sessions.find(session => session.account.id === selected.account.id
		&& isEqual(session.authorizationServer, selected.authorizationServer)
		&& session.scopes.some(scope => ['read:org', 'write:org', 'admin:org', 'repo', 'user'].includes(scope)));
}

export interface ISeatAccount {
	readonly storageKey: string;
	readonly github: IGitHubDefaultAccount;
	readonly token: CancellationToken;
	readonly deadline?: number;
}

/** Acquire only for a real API call, not for cache hits. Dispose late arrivals even if acquisition ignores cancellation. */
export async function withSeatClient<T>(authenticationService: IAuthenticationService, gitHubService: IWorkbenchGitHubService, account: ISeatAccount, operation: (client: IOrganizationsClient, token: CancellationToken) => Promise<T>, timeout = lookupTimeout): Promise<T> {
	const source = new CancellationTokenSource(account.token);
	const token = source.token;
	const run = async () => {
		const grant = await getSeatRequestSession(authenticationService, account.github);
		CancellationToken.throwIfCanceled(token);
		if (!grant) {
			throw new MissingSeatGrantError('No GitHub grant for Copilot seat requests');
		}
		const client = await gitHubService.acquireAccountApiClient(account.github.authenticationProvider.id, grant, token);
		try {
			CancellationToken.throwIfCanceled(token);
			const invalidated = client.onDidInvalidate(() => source.cancel());
			try {
				return await raceCancellationError(operation(client.organizations, token), token);
			} finally {
				invalidated.dispose();
			}
		} finally {
			client.dispose();
		}
	};
	try {
		const result = await raceTimeout(raceCancellationError(run(), token), timeout);
		if (result === undefined) {
			throw new Error('Copilot seat request timed out');
		}
		return result;
	} finally {
		source.dispose(true);
	}
}

export async function listSeatRequests(client: IOrganizationsClient, token: CancellationToken): Promise<readonly CopilotSeatOrganization[]> {
	const result = await client.listCopilotSeatRequests(token, {
		caller: 'chatSeatRequest', priority: 'background', noCache: true, query: { per_page: 100 }, maxPages: 10,
	});
	return result.organizations;
}

export interface ISeatCheck {
	readonly at: number;
	readonly paid: boolean;
	readonly organizations: readonly CopilotSeatOrganization[];
	readonly hasSeat?: boolean;
	readonly failure?: 'retry' | 'stop' | 'cancelled' | 'noGrant';
	readonly loading?: boolean;
}

function readCheck(raw: string | undefined, logService: ILogService): ISeatCheck | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const check: ISeatCheck = JSON.parse(raw);
		if (Number.isFinite(check?.at) && typeof check.paid === 'boolean' && Array.isArray(check.organizations)
			&& check.organizations.every(org => org && Number.isSafeInteger(org.id) && typeof org.login === 'string' && typeof org.name === 'string'
				&& ['requestable', 'requested', 'denied', 'has_seat'].includes(org.copilot_seat_status)
				&& (org.requested_at === null || typeof org.requested_at === 'string' && Number.isFinite(Date.parse(org.requested_at))))) {
			return check;
		}
		logService.warn('[chatSeatRequest] Invalid cached seat check');
	} catch (error) {
		logService.warn('[chatSeatRequest] Could not read cached seat check', error);
	}
	return undefined;
}

export async function readSeatCheck(storage: IStorageService, logService: ILogService, key: string): Promise<ISeatCheck | undefined> {
	return readCheck(await storage.readApplicationSharedValue(key), logService);
}

export function seatCheckSchedule(check: ISeatCheck, daily = false): { at: number; automatic: boolean } {
	const pending = !daily && check.organizations.some(org => org.copilot_seat_status === 'requested');
	if (check.failure) {
		const automatic = check.failure === 'retry' || check.failure === 'cancelled';
		return { at: check.at + (check.failure === 'stop' ? eligibilityInterval : retryDelay), automatic };
	}
	return { at: check.at + (pending ? pendingCheckInterval : eligibilityInterval), automatic: pending };
}

function reconcile(previous: ISeatCheck | undefined, result: readonly CopilotSeatOrganization[], paid: boolean): ISeatCheck {
	const byId = new Map(previous?.organizations.map(org => [org.id, org]));
	const hasSeat = result.some(org => org.copilot_seat_status === 'has_seat');
	const organizations: CopilotSeatOrganization[] = [];
	for (const org of result) {
		const request = byId.get(org.id);
		switch (org.copilot_seat_status) {
			case 'has_seat':
				// An unrelated assignment excludes the offer but is not an approval.
				if (request?.copilot_seat_status === 'requested' || request?.copilot_seat_status === 'has_seat') {
					organizations.push({ ...org, requested_at: request.requested_at });
				}
				break;
			case 'requested':
			case 'denied':
				organizations.push({ ...org, requested_at: org.requested_at ?? request?.requested_at ?? null });
				break;
			case 'requestable':
				// A replica can still report the offer immediately after submission.
				if (request?.copilot_seat_status === 'requested' && request.requested_at && Date.now() - Date.parse(request.requested_at) < pendingCheckInterval) {
					organizations.push(request);
				} else if (!hasSeat) {
					organizations.push(org);
				}
				break;
		}
	}
	return { at: Date.now(), paid, organizations, hasSeat };
}

/** Claim before resolving the session so all stages, windows and daily reporting share one retry. */
export async function checkSeatRequests(storage: IStorageService, logService: ILogService, authenticationService: IAuthenticationService, gitHubService: IWorkbenchGitHubService, account: ISeatAccount, reason: 'chat' | 'paid' | 'daily'): Promise<ISeatCheck> {
	const { storageKey: key, token } = account;
	const paid = reason === 'paid';
	const lifetime = new DisposableStore();
	try {
		const changed = storage.onDidChangeValue(StorageScope.APPLICATION_SHARED, key, lifetime);
		while (true) {
			const notification = Event.toPromise(changed, lifetime);
			const raw = await storage.readApplicationSharedValue(key);
			CancellationToken.throwIfCanceled(token);
			const previous = readCheck(raw, logService);
			const now = Date.now();
			if (previous?.loading && now < previous.at + lookupTimeout) {
				await raceTimeout(raceCancellationError(notification, token), previous.at + lookupTimeout - now);
				continue;
			}
			const paidTransition = paid && previous && !previous.paid && (!previous.failure || previous.failure === 'cancelled');
			if (previous && !paidTransition && now < seatCheckSchedule(previous, reason === 'daily').at) {
				return previous;
			}
			const retrying = (previous?.failure === 'retry' || previous?.failure === 'noGrant') && now < previous.at + eligibilityInterval;
			const failure = retrying ? 'stop' : 'retry';
			const attempt: ISeatCheck = { ...previous, at: now, paid, organizations: previous?.organizations ?? [], failure };
			const claim = JSON.stringify({ ...attempt, loading: true });
			if (!(await storage.compareAndSwapApplicationSharedValue(key, raw, claim)).swapped) {
				continue;
			}
			let result: ISeatCheck;
			try {
				CancellationToken.throwIfCanceled(token);
				result = reconcile(previous, await withSeatClient(authenticationService, gitHubService, account, listSeatRequests), paid);
			} catch (error) {
				if (token.isCancellationRequested && (account.deadline === undefined || Date.now() < account.deadline)) {
					// Changing account or plan is not an endpoint failure.
					result = { ...attempt, at: Date.now(), failure: retrying ? previous.failure : 'cancelled' };
				} else if (error instanceof MissingSeatGrantError && failure !== 'stop') {
					// Allow the same single delayed retry, but don't poll for missing permissions.
					result = { ...attempt, at: Date.now(), failure: 'noGrant' };
				} else {
					logService.debug('[chatSeatRequest] Could not check Copilot seat eligibility', error);
					result = { ...attempt, at: Date.now() };
				}
			}
			const { swapped } = await storage.compareAndSwapApplicationSharedValue(key, claim, JSON.stringify(result));
			if (swapped) {
				return result;
			}
		}
	} finally {
		lifetime.dispose();
	}
}

/** Merge only the changed organization on each attempt, including after another window wins the race. */
export async function updateSeatRequests(storage: IStorageService, logService: ILogService, key: string, update: (current: ISeatCheck) => ISeatCheck): Promise<ISeatCheck> {
	let raw = await storage.readApplicationSharedValue(key);
	while (true) {
		const current = readCheck(raw, logService) ?? { at: Date.now(), paid: false, organizations: [] };
		const value = update(current);
		if (value === current) {
			return current;
		}
		const result = await storage.compareAndSwapApplicationSharedValue(key, raw, JSON.stringify(value));
		if (result.swapped) {
			return value;
		}
		raw = result.currentValue;
	}
}

export async function canRequestCopilotSeat(authenticationService: IAuthenticationService, gitHubService: IWorkbenchGitHubService, storage: IStorageService, logService: ILogService, account: ISeatAccount): Promise<boolean | undefined> {
	const check = await checkSeatRequests(storage, logService, authenticationService, gitHubService, account, 'daily');
	return check.failure || check.hasSeat ? undefined : check.organizations.some(org => org.copilot_seat_status === 'requestable');
}
