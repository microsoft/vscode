/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ChatEntitlement } from '../../../../services/chat/common/chatEntitlementService.js';
import { getBranchTool, getCommitAttributionTools, getLaunchEnvironmentTools, getWorktreeTool } from '../../common/aiToolFingerprints.js';
import { AiTool, AiToolSignal, AiToolWorkflow, IAiToolUsageObservations } from '../../common/aiToolUsage.js';
import { classifyAiToolUsage, toAiToolUsageTelemetryEvent, toCopilotPlan } from '../../common/aiToolUsageClassifier.js';
import { AiToolUsagePeriod, isAiToolUsageReportDue } from '../../common/aiToolUsagePeriod.js';

const HOUR = 60 * 60 * 1000;

function observations(overrides: Partial<IAiToolUsageObservations>): IAiToolUsageObservations {
	return {
		start: 0,
		end: 26 * HOUR,
		evidence: {},
		sessions: {},
		authoredCharacters: { user: 0, ai: 0, external: 0 },
		externalChangeBursts: 0,
		diffViews: 0,
		...overrides,
	};
}

suite('AI Tool Usage', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('recognizes tools from commit attribution, branches, worktrees and launch environments', () => {
		assert.deepStrictEqual({
			claudeTrailer: getCommitAttributionTools({ message: 'Fix bug\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>' }),
			claudePullRequestMarker: getCommitAttributionTools({ message: 'Fix bug\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' }),
			codexTrailer: getCommitAttributionTools({ message: 'Fix bug\n\nCo-authored-by: Codex <noreply@openai.com>' }),
			copilotTrailer: getCommitAttributionTools({ message: 'Fix bug\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>' }),
			aiderTrailer: getCommitAttributionTools({ message: 'Fix bug\n\nCo-authored-by: aider (gpt-5) <aider@aider.chat>' }),
			aiderAuthor: getCommitAttributionTools({ message: 'Fix bug', author: 'Jane (aider)' }),
			humanMentioningTools: getCommitAttributionTools({ message: 'Compare Claude Code and Codex output', author: 'Jane' }),
			branches: ['claude/fix-bug', 'Codex/refactor', 'copilot/fix-123', 'cursor/agent-x', 'main', 'feature/claude-support'].map(getBranchTool),
			worktrees: ['/Users/me/repo/.claude/worktrees/bright-fox', '/Users/me/.codex/worktrees/a1b2/repo', '/Users/me/.cursor/worktrees/repo/x', '/Users/me/repo'].map(getWorktreeTool),
			launchEnvironment: getLaunchEnvironmentTools({ CLAUDECODE: '1', CODEX_THREAD_ID: '', GEMINI_CLI: '1', PATH: '/usr/bin' }),
		}, {
			claudeTrailer: [AiTool.ClaudeCode],
			claudePullRequestMarker: [AiTool.ClaudeCode],
			codexTrailer: [AiTool.Codex],
			copilotTrailer: [AiTool.Copilot],
			aiderTrailer: [AiTool.Aider],
			aiderAuthor: [AiTool.Aider],
			humanMentioningTools: [],
			branches: [AiTool.ClaudeCode, AiTool.Codex, AiTool.Copilot, AiTool.Cursor, undefined, undefined],
			worktrees: [AiTool.ClaudeCode, AiTool.Codex, AiTool.Cursor, undefined],
			launchEnvironment: [AiTool.ClaudeCode, AiTool.Gemini],
		});
	});

	test('picks the tool with the strongest evidence and reports only identifiers and counts', () => {
		const profile = classifyAiToolUsage(observations({
			evidence: {
				[AiTool.ClaudeCode]: { [AiToolSignal.Terminal]: 3, [AiToolSignal.ExternalSessions]: 12, [AiToolSignal.CommitAttribution]: 2, [AiToolSignal.ProjectConfig]: 1 },
				[AiTool.Copilot]: { [AiToolSignal.VSCodeSessions]: 2, [AiToolSignal.ProjectConfig]: 1 },
				[AiTool.Cursor]: { [AiToolSignal.ProjectConfig]: 1 },
			},
			sessions: {
				[AiTool.ClaudeCode]: { created7d: 9, active1d: 4, active7d: 14, external7d: 12 },
				[AiTool.Copilot]: { created7d: 2, active1d: 1, active7d: 2, external7d: 0 },
			},
			authoredCharacters: { user: 200, ai: 100, external: 1700 },
			externalChangeBursts: 6,
			diffViews: 11,
		}), toCopilotPlan(ChatEntitlement.Business));

		assert.deepStrictEqual(toAiToolUsageTelemetryEvent(profile), {
			schemaVersion: 1,
			periodHours: 26,
			primaryTool: 'claudeCode',
			confidence: 'high',
			detectedTools: 'claudeCode,copilot',
			workflow: 'externalAgent',
			externalSharePercent: 85,
			inEditorAiSharePercent: 5,
			externalChangeBursts: 6,
			diffViews: 11,
			copilotPlan: 'business',

			claudeCodeScore: 100,
			claudeCodeSignals: 'externalSessions=12,terminal=3,commitAttribution=2,projectConfig=1',
			codexScore: 0,
			codexSignals: '',
			copilotScore: 22,
			copilotSignals: 'vscodeSessions=2,projectConfig=1',
			geminiScore: 0,
			geminiSignals: '',
			cursorScore: 5,
			cursorSignals: 'projectConfig=1',
			aiderScore: 0,
			aiderSignals: '',

			claudeCodeSessionsCreated7d: 9,
			claudeCodeSessionsActive1d: 4,
			claudeCodeSessionsActive7d: 14,
			claudeCodeExternalSessions7d: 12,
			codexSessionsCreated7d: 0,
			codexSessionsActive1d: 0,
			codexSessionsActive7d: 0,
			codexExternalSessions7d: 0,
			copilotSessionsCreated7d: 2,
			copilotSessionsActive1d: 1,
			copilotSessionsActive7d: 2,
			copilotExternalSessions7d: 0,
		});
	});

	test('classifies the workflow from who wrote the code', () => {
		const workflow = (user: number, ai: number, external: number, externalChangeBursts = 0) =>
			classifyAiToolUsage(observations({ authoredCharacters: { user, ai, external }, externalChangeBursts }), 'free').workflow;

		assert.deepStrictEqual([
			workflow(100, 100, 100),
			workflow(100, 100, 100, 3),
			workflow(200, 100, 1700),
			workflow(200, 1500, 300),
			workflow(1500, 200, 300),
			workflow(800, 600, 600),
		], [
			AiToolWorkflow.Unknown,
			AiToolWorkflow.ExternalAgent,
			AiToolWorkflow.ExternalAgent,
			AiToolWorkflow.InEditorAi,
			AiToolWorkflow.Manual,
			AiToolWorkflow.Mixed,
		]);
	});

	test('merges concurrent observations of all windows and lets only one window end a due period', async () => {
		const storage = store.add(new InMemoryStorageService());
		let now = 1000;
		const window1 = store.add(new AiToolUsagePeriod(() => now, storage));
		const window2 = store.add(new AiToolUsagePeriod(() => now, storage));
		await Promise.all([window1.setRecording(true), window2.setRecording(true)]);

		window1.addEvidence([{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Terminal, strength: 1 }, { tool: AiTool.ClaudeCode, signal: AiToolSignal.CommitAttribution, strength: 4 }]);
		window1.addAuthoredCharacters({ user: 10, ai: 0, external: 90 });
		window2.addEvidence([{ tool: AiTool.ClaudeCode, signal: AiToolSignal.Terminal, strength: 1 }, { tool: AiTool.ClaudeCode, signal: AiToolSignal.CommitAttribution, strength: 2 }]);
		window2.addExternalChangeBurst([AiTool.ClaudeCode], [URI.file('/work/search.ts')], now);
		window2.addDiffView([URI.file('/work/search.ts')]);
		// Both windows read the same stored value before either writes.
		await Promise.all([window1.flush(), window2.flush()]);

		now = 1000 + 24 * HOUR;
		const reports = await Promise.all([window1.takeDueReport(), window2.takeDueReport()]);
		const afterReport = await window2.read();

		assert.deepStrictEqual({ reports, afterReport }, {
			reports: [{
				start: 1000,
				end: 1000 + 24 * HOUR,
				evidence: { [AiTool.ClaudeCode]: { [AiToolSignal.Terminal]: 2, [AiToolSignal.CommitAttribution]: 4, [AiToolSignal.ExternalChanges]: 1 } },
				sessions: {},
				authoredCharacters: { user: 10, ai: 0, external: 90 },
				externalChangeBursts: 1,
				diffViews: 1,
			}, undefined],
			afterReport: {
				start: 1000 + 24 * HOUR,
				end: 1000 + 24 * HOUR,
				evidence: {},
				sessions: {},
				authoredCharacters: { user: 0, ai: 0, external: 0 },
				externalChangeBursts: 0,
				diffViews: 0,
			},
		});
	});

	test('keeps observations for the next merge when reading shared storage fails', async () => {
		class FailingReadStorageService extends InMemoryStorageService {
			failNextRead = false;
			override async readApplicationSharedValue(key: string): Promise<string | undefined> {
				if (this.failNextRead) {
					this.failNextRead = false;
					throw new Error('read failed');
				}
				return super.readApplicationSharedValue(key);
			}
		}
		const storage = store.add(new FailingReadStorageService());
		const period = store.add(new AiToolUsagePeriod(() => 1000, storage));
		await period.setRecording(true);
		storage.failNextRead = true;
		period.addDiffView([URI.file('/work/search.ts')]);

		const failed = await period.flush().then(() => false, () => true);
		const { diffViews } = await period.read();

		assert.deepStrictEqual({ failed, diffViews }, { failed: true, diffViews: 1 });
	});

	test('counts a burst that several windows observe once', async () => {
		const storage = store.add(new InMemoryStorageService());
		const now = 1000;
		const window1 = store.add(new AiToolUsagePeriod(() => now, storage));
		const window2 = store.add(new AiToolUsagePeriod(() => now, storage));
		await Promise.all([window1.setRecording(true), window2.setRecording(true)]);
		const search = URI.file('/work/search.ts');
		const readme = URI.file('/work/README.md');

		// Both windows watch the workspace and see the same agent edit; each window's later edits are new bursts.
		window1.addExternalChangeBurst([AiTool.ClaudeCode], [search, readme], now);
		window1.addExternalChangeBurst([AiTool.ClaudeCode], [search], now + 6000);
		await window1.flush();
		window2.addExternalChangeBurst([AiTool.ClaudeCode], [search], now + 300);
		window2.addExternalChangeBurst([AiTool.ClaudeCode], [search], now + 20_000);
		const { externalChangeBursts, evidence } = await window2.read();

		assert.deepStrictEqual({ externalChangeBursts, evidence }, {
			externalChangeBursts: 3,
			evidence: { [AiTool.ClaudeCode]: { [AiToolSignal.ExternalChanges]: 3 } },
		});
	});

	test('counts viewing the same diff once a day, across windows and daily reports', async () => {
		const storage = store.add(new InMemoryStorageService());
		let now = 1000;
		const window1 = store.add(new AiToolUsagePeriod(() => now, storage));
		const window2 = store.add(new AiToolUsagePeriod(() => now, storage));
		await Promise.all([window1.setRecording(true), window2.setRecording(true)]);
		const diff = (name: string) => [URI.from({ scheme: 'git', path: `/work/${name}`, query: 'HEAD' }), URI.file(`/work/${name}`)];

		// Switching back to a diff tab, or viewing it in another window, does not count it again.
		window1.addDiffView(diff('search.ts'));
		window1.addDiffView(diff('README.md'));
		window1.addDiffView(diff('search.ts'));
		await window1.flush();
		window2.addDiffView(diff('search.ts'));
		now += 23 * HOUR;
		window2.addDiffView(diff('search.test.ts'));
		await window2.flush();
		now += HOUR;
		const report = await window1.takeDueReport();
		// A day after a diff was counted, viewing it counts again, even right after a report.
		now += HOUR;
		window2.addDiffView(diff('search.test.ts'));
		window2.addDiffView(diff('search.ts'));
		const { diffViews } = await window2.read();

		assert.deepStrictEqual({ reported: report?.diffViews, afterReport: diffViews }, { reported: 3, afterReport: 1 });
	});

	test('reports nothing observed before or while usage telemetry was off', async () => {
		const storage = store.add(new InMemoryStorageService());
		let now = 1000;
		const period = store.add(new AiToolUsagePeriod(() => now, storage));
		await period.setRecording(true);
		period.addDiffView([URI.file('/work/search.ts')]);
		await period.flush();

		// The user turns usage telemetry off, keeps working for two days and turns it on again.
		await period.setRecording(false);
		period.addDiffView([URI.file('/work/README.md')]);
		now += 48 * HOUR;
		const dueWhileOff = await period.isReportDue();
		await period.setRecording(true);

		assert.deepStrictEqual({
			dueWhileOff,
			dueAfterTurningOn: await period.isReportDue(),
			since: await period.readReportableSince(),
			observations: await period.read(),
		}, {
			dueWhileOff: false,
			dueAfterTurningOn: false,
			since: now,
			observations: { start: now, end: now, evidence: {}, sessions: {}, authoredCharacters: { user: 0, ai: 0, external: 0 }, externalChangeBursts: 0, diffViews: 0 },
		});
	});

	test('reports a full day of observations', () => {
		const day = 24 * HOUR;
		assert.deepStrictEqual([
			isAiToolUsageReportDue(day - 1, 0),
			isAiToolUsageReportDue(day, 0),
			isAiToolUsageReportDue(day + HOUR, 2 * HOUR),
		], [false, true, false]);
	});
});
