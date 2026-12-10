/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { toAgentMergeMessageMeta } from '../../common/meta/agentMergeMessageMeta.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { buildChatUri, buildDefaultChatUri, MessageKind, ResponsePartKind, SessionLifecycle, SessionStatus, TurnState, withSessionGitState, withSessionWorkspaceless, type ISessionWithDefaultChat, type Turn, requireMaterializedTurn } from '../../common/state/sessionState.js';
import {
	AGENT_MERGE_CHANGESET_ID,
	ChangesetKind,
	buildBranchChangesetUri,
	buildChangesetUri,
	buildCompareTurnsChangesetUri,
	buildCompareTurnsChangesetUriTemplate,
	buildDefaultChangesetCatalog,
	buildSessionChangesetUri,
	buildTurnChangesetUri,
	buildTurnChangesetUriTemplate,
	buildUncommittedChangesetUri,
	buildWorkingSetChangesetUri,
	buildFolderChangesetOwnerUri,
	buildRepositoryChangesetUriTemplate,
	expandRepositoryChangesetUriTemplate,
	formatBranchChangesetDescription,
	parseRepositoryChangesetUri,
	withRepositoryChangesetTemplates,
	isChangesetUri,
	isSessionChangesetUri,
	isUncommittedChangesetUri,
	parseChangesetUri,
	changesetSession,
	parseCompareTurnsChangesetUri,
	parseTurnChangesetUri,
	parseFolderChangesetOwnerUri,
	resolveChangesetUriTemplate,
	resolveChatChangesetCatalogue,
	selectDefaultChangeset,
} from '../../common/changesetUri.js';

suite('changesetUri', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const sessionUri = 'copilot:/abc-123';

	test('formats branch descriptions from the explicit base', () => {
		assert.deepStrictEqual({
			persistedBase: formatBranchChangesetDescription('feature', 'origin/release'),
			currentBranchBase: formatBranchChangesetDescription('main', 'origin/main'),
			localBase: formatBranchChangesetDescription('feature', 'main'),
			noBase: formatBranchChangesetDescription('feature', undefined),
			noBranch: formatBranchChangesetDescription(undefined, 'origin/main'),
		}, {
			persistedBase: 'feature → origin/release',
			currentBranchBase: 'main → origin/main',
			localBase: 'feature → main',
			noBase: 'feature',
			noBranch: undefined,
		});
	});

	test('the branch catalogue uses the explicit base, not stale Git-state base or upstream', () => {
		const chat = buildDefaultChatUri(sessionUri);
		const readyState = {
			...state(),
			_meta: withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'stale-base', upstreamBranchName: 'origin/feature' }),
		};
		const description = (baseBranch: string | undefined) => buildDefaultChangesetCatalog(chat, true, false, readyState, chat, undefined, baseBranch)
			.find(changeset => changeset.changeKind === ChangesetKind.Branch)?.description;

		assert.deepStrictEqual({
			resolved: description('origin/release'),
			unresolved: description(undefined),
		}, {
			resolved: 'feature → origin/release',
			unresolved: 'feature',
		});
	});

	function turn(id: string, kind: MessageKind, agentMerge = false): Turn {
		return {
			id,
			message: {
				text: id,
				origin: { kind },
				...(agentMerge ? { _meta: toAgentMergeMessageMeta() } : {}),
			},
			responseParts: [],
			usage: undefined,
			state: TurnState.Complete,
		};
	}

	function state(agentMergeEnabled?: boolean, turns: Turn[] = [], changesets?: ISessionWithDefaultChat['changesets'], workingDirectories?: readonly string[], configValues?: Record<string, unknown>): ISessionWithDefaultChat {
		return {
			provider: 'copilot',
			title: 'Test',
			status: SessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready,
			activeClients: [],
			chats: [],
			...(workingDirectories ? { workingDirectories: [...workingDirectories] } : {}),
			turns,
			changesets,
			...(agentMergeEnabled === undefined && configValues === undefined ? {} : {
				config: {
					schema: { type: 'object', properties: {} },
					values: configValues ?? { [SessionConfigKey.AgentMerge]: { enabled: agentMergeEnabled } },
				},
			}),
		};
	}

	test('builders produce the documented shapes', () => {
		assert.strictEqual(buildSessionChangesetUri(sessionUri), 'copilot:/abc-123/changeset/session');
		assert.strictEqual(buildWorkingSetChangesetUri(sessionUri), 'copilot:/abc-123/changeset/working-set');
		assert.strictEqual(buildUncommittedChangesetUri(sessionUri), 'copilot:/abc-123/changeset/uncommitted');
		assert.strictEqual(buildTurnChangesetUri(sessionUri, 't1'), 'copilot:/abc-123/changeset/turn/t1');
		assert.strictEqual(buildTurnChangesetUriTemplate(sessionUri), 'copilot:/abc-123/changeset/turn/{turnId}');
		assert.strictEqual(buildCompareTurnsChangesetUri(sessionUri, 't1', 't2'), 'copilot:/abc-123/changeset/compare/t1/t2');
		assert.strictEqual(buildCompareTurnsChangesetUriTemplate(sessionUri), 'copilot:/abc-123/changeset/compare/{originalTurnId}/{modifiedTurnId}');
		assert.strictEqual(buildChangesetUri(sessionUri, 'session'), `${sessionUri}/changeset/session`);
		const folderOwner = buildFolderChangesetOwnerUri(sessionUri, 'folder-id');
		assert.ok(folderOwner.startsWith('ahp-folder-changeset://scope/'));
		assert.strictEqual(buildBranchChangesetUri(folderOwner), `${folderOwner}/changeset/branch`);
		assert.deepStrictEqual(parseFolderChangesetOwnerUri(folderOwner), { sessionUri, scopeId: 'folder-id' });
	});

	test('builders reject malformed ids', () => {
		assert.throws(() => buildChangesetUri(sessionUri, ''));
		assert.throws(() => buildChangesetUri(sessionUri, 'with/slash'));
		assert.throws(() => buildTurnChangesetUri(sessionUri, ''));
		assert.throws(() => buildTurnChangesetUri(sessionUri, 'a/b'));
		assert.throws(() => buildCompareTurnsChangesetUri(sessionUri, '', 't2'));
		assert.throws(() => buildCompareTurnsChangesetUri(sessionUri, 't1', ''));
		assert.throws(() => buildCompareTurnsChangesetUri(sessionUri, 'a/b', 't2'));
		assert.throws(() => buildCompareTurnsChangesetUri(sessionUri, 't1', 'a/b'));
		assert.throws(() => buildFolderChangesetOwnerUri(sessionUri, ''));
		assert.throws(() => buildFolderChangesetOwnerUri(sessionUri, 'a/b'));
	});

	test('parseChangesetUri identifies the well-known kinds', () => {
		assert.deepStrictEqual(parseChangesetUri(buildSessionChangesetUri(sessionUri)),
			{ ownerUri: sessionUri, sessionUri, changesetId: 'session', kind: ChangesetKind.Session });
		assert.deepStrictEqual(parseChangesetUri(buildWorkingSetChangesetUri(sessionUri)),
			{ ownerUri: sessionUri, sessionUri, changesetId: 'working-set', kind: ChangesetKind.WorkingSet });
		assert.deepStrictEqual(parseChangesetUri(buildUncommittedChangesetUri(sessionUri)),
			{ ownerUri: sessionUri, sessionUri, changesetId: 'uncommitted', kind: ChangesetKind.Uncommitted });
		assert.deepStrictEqual(parseChangesetUri(buildCompareTurnsChangesetUri(sessionUri, 't1', 't2')),
			{ ownerUri: sessionUri, sessionUri, changesetId: 'compare/t1/t2', kind: ChangesetKind.Compare, originalTurnId: 't1', modifiedTurnId: 't2' });
		assert.deepStrictEqual(parseChangesetUri(buildChangesetUri(sessionUri, 'staged')),
			{ ownerUri: sessionUri, sessionUri, changesetId: 'staged', kind: ChangesetKind.Unknown });
	});

	test('parseChangesetUri requires a chat owner for turns, including opaque chat URIs', () => {
		const shapedChat = buildChatUri(sessionUri, 'peer');
		const opaqueChat = 'ahp-chat:/opaque-peer';
		const turn = (ownerUri: string) => parseChangesetUri(buildTurnChangesetUri(ownerUri, 't1'));
		assert.deepStrictEqual([shapedChat, opaqueChat, sessionUri, buildFolderChangesetOwnerUri(sessionUri, 'folder-id'), 'ahp-chat:/'].map(turn), [
			{ ownerUri: shapedChat, sessionUri: undefined, changesetId: 'turn/t1', kind: ChangesetKind.Turn, turnId: 't1' },
			{ ownerUri: opaqueChat, sessionUri: undefined, changesetId: 'turn/t1', kind: ChangesetKind.Turn, turnId: 't1' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('parseChangesetUri preserves chat ownership and resolves the containing session from the recorded owner', () => {
		const chatUri = buildChatUri(sessionUri, 'peer');
		const recordedOwner = 'copilot:/recorded-owner';
		const parsed = parseChangesetUri(buildSessionChangesetUri(chatUri));
		assert.deepStrictEqual({
			parsed,
			session: parsed && changesetSession(parsed, chat => chat === chatUri ? recordedOwner : undefined),
			unknown: parsed && changesetSession(parsed, () => undefined),
		}, {
			parsed: { ownerUri: chatUri, sessionUri: undefined, changesetId: 'session', kind: ChangesetKind.Session },
			session: recordedOwner,
			unknown: undefined,
		});
	});

	test('parseChangesetUri preserves folder ownership and resolves the containing session', () => {
		const folderOwner = buildFolderChangesetOwnerUri(sessionUri, 'folder-id');
		assert.deepStrictEqual(parseChangesetUri(buildBranchChangesetUri(folderOwner)), {
			ownerUri: folderOwner,
			sessionUri,
			changesetId: 'branch',
			kind: ChangesetKind.Branch,
		});
	});

	test('parseChangesetUri returns undefined for non-changeset / malformed URIs', () => {
		const chatUri = buildDefaultChatUri(sessionUri);
		assert.strictEqual(parseChangesetUri(sessionUri), undefined);
		assert.strictEqual(parseChangesetUri('agenthost:/root'), undefined);
		assert.strictEqual(parseChangesetUri(`${sessionUri}/changeset/foo/bar`), undefined);
		assert.strictEqual(parseChangesetUri(buildTurnChangesetUriTemplate(chatUri)), undefined);
		assert.strictEqual(parseChangesetUri(`${chatUri}/changeset/turn/`), undefined);
		assert.strictEqual(parseChangesetUri(`${chatUri}/changeset/turn/a/b`), undefined);
		assert.strictEqual(parseChangesetUri(buildCompareTurnsChangesetUriTemplate(sessionUri)), undefined);
		assert.strictEqual(parseChangesetUri(`${sessionUri}/changeset/compare/t1`), undefined);
		assert.strictEqual(parseChangesetUri(`${sessionUri}/changeset/compare/t1/t2/t3`), undefined);
		assert.strictEqual(parseChangesetUri(`${sessionUri}/changeset/compare/{originalTurnId}/t2`), undefined);
		assert.strictEqual(parseChangesetUri(`${sessionUri}/changeset/compare/t1/{modifiedTurnId}`), undefined);
	});

	test('parseTurnChangesetUri only matches expanded turn URIs', () => {
		const chatUri = buildDefaultChatUri(sessionUri);
		assert.deepStrictEqual(parseTurnChangesetUri(buildTurnChangesetUri(chatUri, 't42')),
			{ chatUri, turnId: 't42' });
		assert.strictEqual(parseTurnChangesetUri(buildSessionChangesetUri(sessionUri)), undefined);
		assert.strictEqual(parseTurnChangesetUri(buildTurnChangesetUriTemplate(chatUri)), undefined);
		assert.strictEqual(parseTurnChangesetUri(buildCompareTurnsChangesetUri(sessionUri, 't1', 't2')), undefined);
	});

	test('parseCompareTurnsChangesetUri only matches expanded compare URIs', () => {
		assert.deepStrictEqual(parseCompareTurnsChangesetUri(buildCompareTurnsChangesetUri(sessionUri, 't1', 't2')),
			{ ownerUri: sessionUri, originalTurnId: 't1', modifiedTurnId: 't2' });
		assert.strictEqual(parseCompareTurnsChangesetUri(buildSessionChangesetUri(sessionUri)), undefined);
		assert.strictEqual(parseCompareTurnsChangesetUri(buildTurnChangesetUri(sessionUri, 't1')), undefined);
		assert.strictEqual(parseCompareTurnsChangesetUri(buildCompareTurnsChangesetUriTemplate(sessionUri)), undefined);
	});

	test('resolveChangesetUriTemplate joins a relative template onto the session channel', () => {
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, 'changeset/branch'), `${sessionUri}/changeset/branch`);
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, 'changeset/session'), buildSessionChangesetUri(sessionUri));
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, 'changeset/uncommitted'), buildUncommittedChangesetUri(sessionUri));
		// The variable survives resolution.
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, 'changeset/turn/{turnId}'), buildTurnChangesetUriTemplate(sessionUri));
	});

	test('resolveChangesetUriTemplate leaves an already-absolute template alone', () => {
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, buildSessionChangesetUri(sessionUri)), buildSessionChangesetUri(sessionUri));
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, buildTurnChangesetUriTemplate(sessionUri)), buildTurnChangesetUriTemplate(sessionUri));
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, 'copilot:/other/changeset/branch'), 'copilot:/other/changeset/branch');
	});

	test('resolveChangesetUriTemplate does not double up separators', () => {
		assert.strictEqual(resolveChangesetUriTemplate(sessionUri, '/changeset/branch'), `${sessionUri}/changeset/branch`);
		assert.strictEqual(resolveChangesetUriTemplate(`${sessionUri}/`, 'changeset/branch'), `${sessionUri}/changeset/branch`);
	});

	test('selectDefaultChangeset follows the configured kind and falls back to catalogue order', () => {
		const changesets = [
			{ label: 'Session', changeKind: ChangesetKind.Session },
			{ label: 'Branch', changeKind: ChangesetKind.Branch },
		];
		assert.deepStrictEqual({
			implicit: selectDefaultChangeset(changesets)?.label,
			explicit: selectDefaultChangeset(changesets, ChangesetKind.Session)?.label,
			missing: selectDefaultChangeset(changesets, ChangesetKind.Uncommitted)?.label,
		}, {
			implicit: 'Branch',
			explicit: 'Session',
			missing: 'Session',
		});
	});

	test('a repository changeset expands and parses its percent-encoded repository id, and nothing else parses as one', () => {
		const chat = buildDefaultChatUri(sessionUri);
		const template = buildRepositoryChangesetUriTemplate(chat, ChangesetKind.Uncommitted);
		const expanded = expandRepositoryChangesetUriTemplate(template, 'repo 1?#');
		assert.deepStrictEqual({
			template,
			expanded,
			parsed: parseRepositoryChangesetUri(expanded),
			// The generic parser does not take one for an owner's own changeset
			generic: parseChangesetUri(expanded),
			rejected: [template, `${chat}/changeset/branch`, `${chat}/changeset/branch/a/b`, `${chat}/changeset/session/a`, `${chat}/changeset/branch/a%2Fb`].map(parseRepositoryChangesetUri),
		}, {
			template: `${chat}/changeset/uncommitted/{repositoryId}`,
			expanded: `${chat}/changeset/uncommitted/repo%201%3F%23`,
			parsed: { ownerUri: chat, kind: ChangesetKind.Uncommitted, repositoryId: 'repo 1?#' },
			generic: undefined,
			rejected: [undefined, undefined, undefined, undefined, undefined],
		});
	});

	test('a client with repository changesets sees one Branch and Uncommitted template per owner, a session offering both', () => {
		const chat = buildDefaultChatUri(sessionUri);
		const ready = { ...state(), _meta: withSessionGitState(undefined, { branchName: 'feature' }) };
		const describe = (changesets: readonly { readonly changeKind: string; readonly uriTemplate: string }[]) => changesets.map(changeset => `${changeset.changeKind} ${changeset.uriTemplate}`);
		assert.deepStrictEqual({
			chat: describe(withRepositoryChangesetTemplates(chat, buildDefaultChangesetCatalog(chat, true, false, ready, buildFolderChangesetOwnerUri(sessionUri, 'scope')))),
			session: describe(withRepositoryChangesetTemplates(sessionUri, buildDefaultChangesetCatalog(sessionUri, false, false, ready))),
			workspacelessSession: describe(withRepositoryChangesetTemplates(sessionUri, buildDefaultChangesetCatalog(sessionUri, false, true, ready))),
		}, {
			chat: [
				`branch ${chat}/changeset/branch/{repositoryId}`,
				`uncommitted ${chat}/changeset/uncommitted/{repositoryId}`,
				`turn ${chat}/changeset/turn/{turnId}`,
				`compare-turns ${chat}/changeset/compare/{originalTurnId}/{modifiedTurnId}`,
			],
			session: [
				`session ${sessionUri}/changeset/session`,
				`working-set ${sessionUri}/changeset/working-set`,
				`branch ${sessionUri}/changeset/branch/{repositoryId}`,
				`uncommitted ${sessionUri}/changeset/uncommitted/{repositoryId}`,
			],
			workspacelessSession: [],
		});
	});

	test('predicates match the parser semantics', () => {
		assert.strictEqual(isChangesetUri(buildSessionChangesetUri(sessionUri)), true);
		assert.strictEqual(isChangesetUri(buildUncommittedChangesetUri(sessionUri)), true);
		assert.strictEqual(isChangesetUri(buildTurnChangesetUri(buildDefaultChatUri(sessionUri), 't1')), true);
		assert.strictEqual(isChangesetUri(sessionUri), false);
		assert.strictEqual(isSessionChangesetUri(buildSessionChangesetUri(sessionUri)), true);
		assert.strictEqual(isSessionChangesetUri(buildUncommittedChangesetUri(sessionUri)), false);
		assert.strictEqual(isUncommittedChangesetUri(buildUncommittedChangesetUri(sessionUri)), true);
		assert.strictEqual(isUncommittedChangesetUri(buildSessionChangesetUri(sessionUri)), false);
	});

	test('advertises cumulative session changes on the session catalogue and chat-scoped ones on peer chats', () => {
		const creatingState = { ...state(), lifecycle: SessionLifecycle.Creating };
		const readyState = state();
		const defaultChatUri = buildDefaultChatUri(sessionUri);
		const peerChatUri = buildChatUri(sessionUri, 'peer');

		assert.deepStrictEqual({
			creatingSession: buildDefaultChangesetCatalog(sessionUri, false, false, creatingState),
			creatingChat: buildDefaultChangesetCatalog(defaultChatUri, true, false, creatingState),
			readySession: buildDefaultChangesetCatalog(sessionUri, false, false, readyState),
			readyChat: buildDefaultChangesetCatalog(defaultChatUri, true, false, readyState),
			readyPeerChat: buildDefaultChangesetCatalog(peerChatUri, false, false, readyState),
			workspacelessPeerChat: buildDefaultChangesetCatalog(peerChatUri, false, true, { ...readyState, _meta: withSessionWorkspaceless(undefined, true) }).map(changeset => changeset.changeKind),
			foldedPeerChatInWorkspacelessSession: buildDefaultChangesetCatalog(peerChatUri, false, false, { ...readyState, _meta: withSessionWorkspaceless(undefined, true) })
				.map(changeset => changeset.changeKind),
		}, {
			creatingSession: [],
			creatingChat: [{
				label: 'Uncommitted',
				description: 'Show uncommitted changes in this session',
				uriTemplate: buildUncommittedChangesetUri(defaultChatUri),
				changeKind: ChangesetKind.Uncommitted,
			}],
			readySession: [{
				label: 'Session',
				description: 'Show all changes made in this session',
				uriTemplate: buildSessionChangesetUri(sessionUri),
				changeKind: ChangesetKind.Session,
			}, {
				label: 'Working Set',
				description: 'Show changes made in this session that have not been accepted',
				uriTemplate: buildWorkingSetChangesetUri(sessionUri),
				changeKind: ChangesetKind.WorkingSet,
			}],
			readyChat: [{
				label: 'This Turn',
				description: 'Show changes made in this turn',
				uriTemplate: buildTurnChangesetUriTemplate(defaultChatUri),
				changeKind: ChangesetKind.Turn,
			}],
			readyPeerChat: [{
				label: 'Session',
				description: 'Show all changes made in this session',
				uriTemplate: buildSessionChangesetUri(peerChatUri),
				changeKind: ChangesetKind.Session,
			}, {
				label: 'This Turn',
				description: 'Show changes made in this turn',
				uriTemplate: buildTurnChangesetUriTemplate(peerChatUri),
				changeKind: ChangesetKind.Turn,
			}],
			workspacelessPeerChat: [ChangesetKind.Turn],
			foldedPeerChatInWorkspacelessSession: [ChangesetKind.Session, ChangesetKind.Turn],
		});
	});

	test('prefers a chat-owned Session Changes entry over the projected session-owned one', () => {
		const peerChatUri = buildChatUri(sessionUri, 'peer');
		const sessionChangeset = {
			label: 'Session Changes',
			uriTemplate: buildSessionChangesetUri(sessionUri),
			changeKind: ChangesetKind.Session,
		};
		const chatCatalogue = [{
			label: 'Branch Changes',
			uriTemplate: buildBranchChangesetUri(peerChatUri),
			changeKind: ChangesetKind.Branch,
		}, {
			label: 'Session Changes',
			uriTemplate: buildSessionChangesetUri(peerChatUri),
			changeKind: ChangesetKind.Session,
		}, {
			label: 'This Turn',
			uriTemplate: buildTurnChangesetUriTemplate(peerChatUri),
			changeKind: ChangesetKind.Turn,
		}];
		const project = (sessionCatalogue: typeof sessionChangeset[] | undefined) => resolveChatChangesetCatalogue(peerChatUri, chatCatalogue, sessionCatalogue, buildDefaultChatUri(sessionUri))
			?.map(({ changeset, owner }) => ({ kind: changeset.changeKind, uri: changeset.uriTemplate, owner }));

		const expected = [
			{ kind: ChangesetKind.Branch, uri: buildBranchChangesetUri(peerChatUri), owner: 'chat' },
			{ kind: ChangesetKind.Session, uri: buildSessionChangesetUri(peerChatUri), owner: 'chat' },
			{ kind: ChangesetKind.Turn, uri: buildTurnChangesetUriTemplate(peerChatUri), owner: 'chat' },
		];
		assert.deepStrictEqual({
			withSessionCatalogue: project([sessionChangeset]),
			withoutSessionCatalogue: project(undefined),
		}, {
			withSessionCatalogue: expected,
			withoutSessionCatalogue: expected,
		});
	});

	test('projects the session-owned Session Changes entry into every chat catalogue', () => {
		const peerChatUri = buildChatUri(sessionUri, 'peer');
		const sessionChangeset = {
			label: 'Session Changes',
			uriTemplate: buildSessionChangesetUri(sessionUri),
			changeKind: ChangesetKind.Session,
		};
		const resolved = resolveChatChangesetCatalogue(peerChatUri, [{
			label: 'Branch Changes',
			uriTemplate: buildBranchChangesetUri(peerChatUri),
			changeKind: ChangesetKind.Branch,
		}, {
			label: 'This Turn',
			uriTemplate: buildTurnChangesetUriTemplate(peerChatUri),
			changeKind: ChangesetKind.Turn,
		}], [sessionChangeset], buildDefaultChatUri(sessionUri));

		assert.deepStrictEqual(resolved?.map(({ changeset, owner }) => ({
			kind: changeset.changeKind,
			owner,
		})), [
			{ kind: ChangesetKind.Branch, owner: 'chat' },
			{ kind: ChangesetKind.Session, owner: 'session' },
			{ kind: ChangesetKind.Turn, owner: 'chat' },
		]);
	});

	test('does not project the session Working Set entry into chat catalogues', () => {
		const defaultChatUri = buildDefaultChatUri(sessionUri);
		const sessionCatalogue = buildDefaultChangesetCatalog(sessionUri, false, false, state());
		const chatCatalogue = buildDefaultChangesetCatalog(defaultChatUri, true, false, state());
		const project = (chat: typeof chatCatalogue | undefined) => resolveChatChangesetCatalogue(defaultChatUri, chat, sessionCatalogue, defaultChatUri)
			?.map(({ changeset, owner }) => ({ kind: changeset.changeKind, owner }));

		assert.deepStrictEqual({
			sessionCatalogue: sessionCatalogue.map(changeset => changeset.changeKind),
			chatCatalogue: project(chatCatalogue),
			// Without a chat catalogue, only an older host's session catalogue is projected.
			noChatCatalogue: project(undefined),
		}, {
			sessionCatalogue: [ChangesetKind.Session, ChangesetKind.WorkingSet],
			chatCatalogue: [
				{ kind: ChangesetKind.Session, owner: 'session' },
				{ kind: ChangesetKind.Turn, owner: 'chat' },
			],
			noChatCatalogue: undefined,
		});
	});

	test('lists the Uncommitted changes of repositories inside the folders of a chat without Git state of its own, after its checkpoints so its default does not change', () => {
		const defaultChatUri = buildDefaultChatUri(sessionUri);
		const sessionCatalogue = buildDefaultChangesetCatalog(sessionUri, false, false, state());
		const project = (hasNestedRepositories: boolean) => {
			const changesets = resolveChatChangesetCatalogue(defaultChatUri, buildDefaultChangesetCatalog(defaultChatUri, true, false, state(), defaultChatUri, undefined, undefined, hasNestedRepositories), sessionCatalogue, defaultChatUri)
				?.map(({ changeset }) => changeset) ?? [];
			return { kinds: changesets.map(changeset => changeset.changeKind), defaultKind: selectDefaultChangeset(changesets)?.changeKind };
		};

		assert.deepStrictEqual({ withRepositoriesInside: project(true), without: project(false) }, {
			withRepositoriesInside: { kinds: [ChangesetKind.Session, ChangesetKind.Turn, ChangesetKind.Uncommitted], defaultKind: ChangesetKind.Session },
			without: { kinds: [ChangesetKind.Session, ChangesetKind.Turn], defaultKind: ChangesetKind.Session },
		});
	});

	test('allows chat catalogues to share the session branch changeset without sharing chat-scoped changesets', () => {
		const peerChatUri = buildChatUri(sessionUri, 'peer');
		const readyState = {
			...state(),
			_meta: withSessionGitState(undefined, {
				branchName: 'feature',
				baseBranchName: 'main',
			}),
		};
		const catalogue = buildDefaultChangesetCatalog(peerChatUri, false, false, readyState, sessionUri);

		assert.deepStrictEqual(
			catalogue.map(changeset => ({ kind: changeset.changeKind, label: changeset.label, uri: changeset.uriTemplate })),
			[
				{ kind: ChangesetKind.Branch, label: 'Branch', uri: buildBranchChangesetUri(sessionUri) },
				{ kind: ChangesetKind.Uncommitted, label: 'Uncommitted', uri: buildUncommittedChangesetUri(peerChatUri) },
				{ kind: ChangesetKind.Session, label: 'Session', uri: buildSessionChangesetUri(peerChatUri) },
				{ kind: ChangesetKind.Turn, label: 'This Turn', uri: buildTurnChangesetUriTemplate(peerChatUri) },
				{ kind: ChangesetKind.Compare, label: 'Compare Turns', uri: buildCompareTurnsChangesetUriTemplate(peerChatUri) },
			],
		);
	});

	test('uses the advertised default chat when projecting a session-owned catalogue', () => {
		const defaultChat = 'ahp-chat:/primary';
		const catalogue = [
			{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: 'ahp-changeset:/branch' },
			{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'ahp-changeset:/session' },
			{ label: 'This Turn', changeKind: ChangesetKind.Turn, uriTemplate: 'ahp-changeset:/turn/{turnId}' },
		];
		const project = (chat: string) => resolveChatChangesetCatalogue(chat, undefined, catalogue, defaultChat)
			?.map(({ changeset, owner }) => ({ kind: changeset.changeKind, uri: changeset.uriTemplate, owner }));

		assert.deepStrictEqual({
			defaultChat: project(defaultChat),
			peerChat: project('ahp-chat:/peer'),
			formerDefault: project(buildDefaultChatUri(sessionUri)),
		}, {
			defaultChat: [
				{ kind: ChangesetKind.Branch, uri: 'ahp-changeset:/branch', owner: 'session' },
				{ kind: ChangesetKind.Session, uri: 'ahp-changeset:/session', owner: 'session' },
				{ kind: ChangesetKind.Turn, uri: 'ahp-changeset:/turn/{turnId}', owner: 'session' },
			],
			peerChat: [
				{ kind: ChangesetKind.Session, uri: 'ahp-changeset:/session', owner: 'session' },
				{ kind: ChangesetKind.Turn, uri: 'ahp-changeset:/turn/{turnId}', owner: 'session' },
			],
			formerDefault: [
				{ kind: ChangesetKind.Session, uri: 'ahp-changeset:/session', owner: 'session' },
				{ kind: ChangesetKind.Turn, uri: 'ahp-changeset:/turn/{turnId}', owner: 'session' },
			],
		});
	});

	test('advertises Agent Merge changes only on the owning chat when chats share the folder', () => {
		const owner = buildChatUri(sessionUri, 'owner');
		const other = buildChatUri(sessionUri, 'other');
		const peerFolder = 'file:///work/peer';
		const sharedState = state(undefined, [], undefined, [peerFolder], {
			[SessionConfigKey.AgentMergeFolders]: { [peerFolder]: { enabled: true, chat: owner } },
		});
		const resolvedFor: [string, string | undefined][] = [];
		const resolveOwner = (folderKey: string, recordedChat: string | undefined) => {
			resolvedFor.push([folderKey, recordedChat]);
			return owner;
		};
		const hasAgentMerge = (chat: string) => buildDefaultChangesetCatalog(chat, false, false, sharedState, chat, resolveOwner)
			.some(changeset => changeset.changeKind === AGENT_MERGE_CHANGESET_ID);

		assert.deepStrictEqual({ owner: hasAgentMerge(owner), other: hasAgentMerge(other), resolvedFor }, {
			owner: true,
			other: false,
			resolvedFor: [[peerFolder, owner], [peerFolder, owner]],
		});
	});

	test('advertises Agent Merge changes after enablement and preserves them across disable and restore', () => {
		const defaultChatUri = buildDefaultChatUri(sessionUri);
		const peerChatUri = buildChatUri(sessionUri, 'peer');
		const peerFolder = 'file:///work/peer';
		const enabledCatalog = buildDefaultChangesetCatalog(defaultChatUri, true, false, state(true));
		const peerEnabledCatalog = buildDefaultChangesetCatalog(peerChatUri, false, false, state(undefined, [], undefined, [peerFolder], {
			[SessionConfigKey.AgentMergeFolders]: { [peerFolder]: { enabled: true } },
		}));
		const enabledNotice = turn('notice', MessageKind.SystemNotification);
		requireMaterializedTurn(enabledNotice).responseParts.push({
			kind: ResponsePartKind.SystemNotification,
			content: 'Agent Merge enabled',
			_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AgentMergeEnabled }),
		});

		const findAgentMerge = (catalog: ReturnType<typeof buildDefaultChangesetCatalog>) =>
			catalog.find(changeset => changeset.changeKind === AGENT_MERGE_CHANGESET_ID);

		assert.deepStrictEqual({
			session: findAgentMerge(buildDefaultChangesetCatalog(sessionUri, false, false, state(true))),
			peerChat: findAgentMerge(peerEnabledCatalog),
			neverEnabled: findAgentMerge(buildDefaultChangesetCatalog(defaultChatUri, true, false, state())),
			configuredWhileDisabled: findAgentMerge(buildDefaultChangesetCatalog(defaultChatUri, true, false, state(false))),
			enabled: findAgentMerge(enabledCatalog),
			disabledAfterEnable: findAgentMerge(buildDefaultChangesetCatalog(defaultChatUri, true, false, state(false, [], enabledCatalog))),
			restoredFromRepairTurn: findAgentMerge(buildDefaultChangesetCatalog(defaultChatUri, true, false, state(undefined, [turn('repair', MessageKind.SystemNotification, true)]))),
			restoredFromEnabledNotice: findAgentMerge(buildDefaultChangesetCatalog(defaultChatUri, true, false, state(undefined, [enabledNotice]))),
		}, {
			session: undefined,
			peerChat: {
				label: 'Agent Merge',
				description: 'Show changes made by Agent Merge since the last user message',
				uriTemplate: buildCompareTurnsChangesetUriTemplate(peerChatUri),
				changeKind: AGENT_MERGE_CHANGESET_ID,
			},
			neverEnabled: undefined,
			configuredWhileDisabled: undefined,
			enabled: {
				label: 'Agent Merge',
				description: 'Show changes made by Agent Merge since the last user message',
				uriTemplate: buildCompareTurnsChangesetUriTemplate(defaultChatUri),
				changeKind: AGENT_MERGE_CHANGESET_ID,
			},
			disabledAfterEnable: {
				label: 'Agent Merge',
				description: 'Show changes made by Agent Merge since the last user message',
				uriTemplate: buildCompareTurnsChangesetUriTemplate(defaultChatUri),
				changeKind: AGENT_MERGE_CHANGESET_ID,
			},
			restoredFromRepairTurn: {
				label: 'Agent Merge',
				description: 'Show changes made by Agent Merge since the last user message',
				uriTemplate: buildCompareTurnsChangesetUriTemplate(defaultChatUri),
				changeKind: AGENT_MERGE_CHANGESET_ID,
			},
			restoredFromEnabledNotice: {
				label: 'Agent Merge',
				description: 'Show changes made by Agent Merge since the last user message',
				uriTemplate: buildCompareTurnsChangesetUriTemplate(defaultChatUri),
				changeKind: AGENT_MERGE_CHANGESET_ID,
			},
		});
	});
});
