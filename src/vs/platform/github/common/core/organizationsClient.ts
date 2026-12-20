/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { mergeArrayPages } from '../client/pagination.js';
import { ApiPaginationOptions, ApiRequestOptions } from '../client/request.js';
import { pathSegment, withQuery } from '../client/routing.js';
import { parse } from '../client/schema.js';
import { PageOptions } from '../client/types.js';
import { RequestError } from '../types.js';
import { Account } from './core.js';
import { CoreClient, parseAccount, parseTeam, teamSchema } from './coreClient.js';
import { CopilotSeatOrganization, CopilotSeatRequests, IOrganizationsClient, ListTeamMembersOptions, Organization, OrganizationMembership, OrganizationSummary, TeamDetails, UserTeam } from './organizations.js';

export class OrganizationsClient implements IOrganizationsClient {
	constructor(private readonly _client: CoreClient) { }

	async get(org: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<Organization> {
		return this._client.request({
			domain: 'organizations',
			method: 'GET',
			path: `/orgs/${pathSegment(org)}`,
			authentication: 'optional',
			expectedStatus: 200,
			options
		}, cancellationToken, parseOrganization);
	}

	async listForAuthenticatedUser(cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<readonly OrganizationSummary[]> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery('/user/orgs', { ...query }),
			authentication: 'required',
			expectedStatus: 200,
			options: requestOptions
		}, cancellationToken, parseOrganizations, mergeArrayPages);
	}

	async listCopilotSeatRequests(cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<CopilotSeatRequests> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery('/user/copilot/seat_requests', { ...query }),
			authentication: 'required',
			expectedStatus: 200,
			policy: { retry: false },
			options: requestOptions,
		}, cancellationToken, parseCopilotSeatRequests, pages => ({
			total_count: pages[pages.length - 1].total_count,
			organizations: pages.flatMap(page => page.organizations),
		}));
	}

	async requestCopilotSeat(org: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<'created' | 'alreadyPending'> {
		try {
			await this._client.request({
				domain: 'organizations',
				method: 'POST',
				path: `/orgs/${pathSegment(org)}/copilot/seat_requests`,
				body: { source: 'vscode' },
				authentication: 'required',
				redirect: 'manual',
				expectedStatus: 201,
				responseBody: 'none',
				options,
			}, cancellationToken);
			return 'created';
		} catch (error) {
			// The transport rejects non-2xx statuses. A 303 points to an already pending request.
			if (error instanceof RequestError && error.statusCode === 303) {
				return 'alreadyPending';
			}
			throw error;
		}
	}

	async listForUser(username: string, cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<readonly OrganizationSummary[]> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery(`/users/${pathSegment(username)}/orgs`, { ...query }),
			authentication: 'optional',
			expectedStatus: 200,
			options: requestOptions
		}, cancellationToken, parseOrganizations, mergeArrayPages);
	}

	async getAuthenticatedMembership(org: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<OrganizationMembership> {
		return this._client.request({
			domain: 'organizations',
			method: 'GET',
			path: `/user/memberships/orgs/${pathSegment(org)}`,
			authentication: 'required',
			expectedStatus: 200,
			options
		}, cancellationToken, parseMembership);
	}

	async getMembership(org: string, username: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<OrganizationMembership> {
		return this._client.request({
			domain: 'organizations',
			method: 'GET',
			path: `/orgs/${pathSegment(org)}/memberships/${pathSegment(username)}`,
			authentication: 'required',
			expectedStatus: 200,
			options
		}, cancellationToken, parseMembership);
	}

	async listTeams(org: string, cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<readonly TeamDetails[]> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery(`/orgs/${pathSegment(org)}/teams`, { ...query }),
			authentication: 'required',
			expectedStatus: 200,
			options: requestOptions
		}, cancellationToken, parseTeams, mergeArrayPages);
	}

	async getTeam(org: string, teamSlug: string, cancellationToken: CancellationToken, options?: ApiRequestOptions): Promise<TeamDetails> {
		return this._client.request({
			domain: 'organizations',
			method: 'GET',
			path: teamPath(org, teamSlug),
			authentication: 'required',
			expectedStatus: 200,
			options
		}, cancellationToken, parseTeamDetails);
	}

	async listTeamsForAuthenticatedUser(cancellationToken: CancellationToken, options?: ApiPaginationOptions<PageOptions>): Promise<readonly UserTeam[]> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery('/user/teams', { ...query }),
			authentication: 'required',
			expectedStatus: 200,
			options: requestOptions
		}, cancellationToken, parseUserTeams, mergeArrayPages);
	}

	async listTeamMembers(org: string, teamSlug: string, cancellationToken: CancellationToken, options?: ListTeamMembersOptions): Promise<readonly Account[]> {
		const { query, ...requestOptions } = options ?? {};
		return this._client.requestPages({
			domain: 'organizations',
			method: 'GET',
			path: withQuery(`${teamPath(org, teamSlug)}/members`, { ...query }),
			authentication: 'required',
			expectedStatus: 200,
			options: requestOptions
		}, cancellationToken, parseMembers, mergeArrayPages);
	}
}

function teamPath(org: string, teamSlug: string): string {
	return `/orgs/${pathSegment(org)}/teams/${pathSegment(teamSlug)}`;
}

const summarySchema: parse.ObjectSchema<OrganizationSummary> = {
	id: parse.positiveInteger,
	node_id: parse.nonEmptyString,
	login: parse.nonEmptyString,
	url: parse.nonEmptyString,
	avatar_url: parse.string,
	description: parse.nullable(parse.string),
};

const parseOrganizationSummary = parse.object<OrganizationSummary>(summarySchema);
const parseOrganizations = parse.arrayOf(parseOrganizationSummary);

const parseCopilotSeatRequests = parse.object<CopilotSeatRequests>({
	total_count: parse.nonNegativeInteger,
	organizations: parse.arrayOf(parse.object<CopilotSeatOrganization>({
		id: parse.positiveInteger,
		login: parse.nonEmptyString,
		name: parse.string,
		copilot_seat_status: parse.oneOf('has_seat', 'requested', 'denied', 'requestable', 'no_copilot', 'cannot_request'),
		requested_at: parse.nullable(parse.dateTime),
	})),
});

const parseOrganization = parse.object<Organization>({
	...summarySchema,
	html_url: parse.nonEmptyString,
	name: parse.optional(parse.nullable(parse.string)),
});

const parseMembership = parse.object<OrganizationMembership>({
	state: parse.oneOf('active', 'pending'),
	role: parse.oneOf('admin', 'member', 'billing_manager'),
	organization: parseOrganizationSummary,
	user: parse.nullable(parseAccount),
});

const parseTeamDetails = parse.object<TeamDetails>({
	...teamSchema,
	permission: parse.string,
	parent: parse.nullable(parseTeam),
});

const parseTeams = parse.arrayOf(parseTeamDetails);

const parseUserTeams = parse.arrayOf(parse.object<UserTeam>({
	...teamSchema,
	organization: parseOrganizationSummary,
}));

const parseMembers = parse.arrayOf(parseAccount);
