/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { createDecorator, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IsSessionsWindowContext, WorkbenchModeContext } from '../../../../common/contextkeys.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { Menus } from '../menus.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionSection, NEW_SESSION_FOR_WORKSPACE_ACTION_ID, NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, SessionSectionHasNonCloudRepositoryContext, SessionSectionHasSessionsContext, SessionSectionToolbarMenuId, SessionSectionTypeContext } from './sessionsListCommon.js';
import { canStartNewSessionLike, getNewSessionSources } from './sessionsListHelpers.js';

/**
 * What starts a new session from a section of the Sessions list, each window in its own way.
 */
export interface ISessionSectionNewSessionOpener {
	readonly _serviceBrand: undefined;

	/**
	 * Opens a new session that starts in the workspace and environment of `session`, or in the composer's own choice of
	 * workspace without one. With `environmentOnly`, it starts in the environment of `session` only.
	 */
	open(session: ISession | undefined, environmentOnly: boolean): Promise<void>;
}

export const ISessionSectionNewSessionOpener = createDecorator<ISessionSectionNewSessionOpener>('sessionSectionNewSessionOpener');

// A section of the grouping with sessions to start a new one like; the row of a workspace without any has none
const SessionGroupingSectionContext = ContextKeyExpr.and(
	ContextKeyExpr.or(
		ContextKeyExpr.equals(SessionSectionTypeContext.key, 'workspace'),
		ContextKeyExpr.equals(SessionSectionTypeContext.key, 'repository'),
		ContextKeyExpr.equals(SessionSectionTypeContext.key, 'environment'),
	),
	SessionSectionHasSessionsContext,
);

// The Agents window, or an editor window in the Agents mode
const AgentsExperienceContext = ContextKeyExpr.or(IsSessionsWindowContext, WorkbenchModeContext.isEqualTo('agents'));

/**
 * Registers the New Session action of the sections of the Sessions list and its command for one environment of a
 * section, until the returned disposable is disposed. Both open the new session with {@link ISessionSectionNewSessionOpener}.
 */
export function registerSessionSectionNewSessionActions(): IDisposable {
	const store = new DisposableStore();

	store.add(registerAction2(class NewSessionForWorkspaceAction extends Action2 {
		constructor() {
			super({
				id: NEW_SESSION_FOR_WORKSPACE_ACTION_ID,
				title: localize2('newSessionForWorkspace', "New Session"),
				icon: Codicon.plus,
				menu: [SessionSectionToolbarMenuId, Menus.SessionSectionContext].flatMap(id => [
					{
						id,
						group: 'navigation',
						order: 0,
						when: ContextKeyExpr.and(
							AgentsExperienceContext,
							ChatContextKeys.enabled,
							SessionSectionHasNonCloudRepositoryContext,
							SessionGroupingSectionContext)
					},
					{
						id,
						group: 'navigation',
						order: 0,
						when: ContextKeyExpr.and(
							AgentsExperienceContext,
							SessionGroupingSectionContext,
							ContextKeyExpr.or(
								ChatContextKeys.enabled.negate(),
								SessionSectionHasNonCloudRepositoryContext.negate()),
						),
					},
				])
			});
		}
		async run(accessor: ServicesAccessor, context?: ISessionSection): Promise<void> {
			if (!context || !context.sessions || context.sessions.length === 0) {
				return;
			}
			const sessionsManagementService = accessor.get(ISessionsManagementService);
			const latest = (sessions: readonly ISession[]) => sessions.reduce<ISession | undefined>((latest, session) => !latest || session.createdAt.getTime() > latest.createdAt.getTime() ? session : latest, undefined);
			// Sections spanning workspaces start like their most recently created available session.
			const source = context.repository || context.environment
				? latest(getNewSessionSources(context.sessions, accessor.get(ISessionsProvidersService), sessionsManagementService).map(({ session }) => session))
				: undefined;
			const like = source ?? context.sessions.find(session => canStartNewSessionLike(session, sessionsManagementService));
			// A workspace or environment section whose sessions have no workspace to start in, such as those of an extension's
			// host of jobs, still starts in their environment. A repository section spans environments, so it keeps the composer's.
			const opener = accessor.get(ISessionSectionNewSessionOpener);
			return like || context.repository ? opener.open(like, false) : opener.open(latest(context.sessions), true);
		}
	}));

	store.add(CommandsRegistry.registerCommand(NEW_SESSION_IN_ENVIRONMENT_ACTION_ID, (accessor, section: ISessionSection, environment: string) => {
		const source = getNewSessionSources(section.sessions, accessor.get(ISessionsProvidersService), accessor.get(ISessionsManagementService)).find(source => source.environment.id === environment);
		return source ? accessor.get(ISessionSectionNewSessionOpener).open(source.session, false) : undefined;
	}));

	return store;
}
