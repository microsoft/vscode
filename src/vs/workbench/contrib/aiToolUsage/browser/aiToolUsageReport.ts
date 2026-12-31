/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AiTool, AiToolWorkflow, IAiToolUsageProfile } from '../common/aiToolUsage.js';
import { isCopilotPlanPaidByOrganization, toAiToolUsageTelemetryEvent } from '../common/aiToolUsageClassifier.js';
import { AI_TOOL_USAGE_TELEMETRY_EVENT } from './aiToolUsageService.js';

const toolNames: { readonly [T in AiTool]: string } = {
	[AiTool.ClaudeCode]: 'Claude Code',
	[AiTool.Codex]: 'Codex',
	[AiTool.Copilot]: 'GitHub Copilot',
	[AiTool.Gemini]: 'Gemini',
	[AiTool.Cursor]: 'Cursor',
	[AiTool.Aider]: 'Aider',
};

/**
 * A developer-facing Markdown explanation of a profile and the telemetry event it produces.
 */
export function renderAiToolUsageReport(profile: IAiToolUsageProfile): string {
	const lines: string[] = [];
	lines.push('# AI Tool Usage Profile', '');
	lines.push(`Inferred from signals observed on this machine over the last ${profile.periodHours} hours, while usage telemetry was on. Only the telemetry event at the end leaves the machine, at most once a day.`, '');

	const primary = profile.primaryTool ? `**${toolNames[profile.primaryTool]}** (${profile.confidence} confidence)` : '**none detected**';
	lines.push(`- Primary tool: ${primary}`);
	const shares = profile.externalSharePercent !== undefined
		? `${profile.externalSharePercent}% of retained edited characters changed outside VS Code, ${profile.inEditorAiSharePercent}% were written by AI in VS Code`
		: profile.workflow === AiToolWorkflow.ExternalAgent
			? `from ${profile.externalChangeBursts} bursts of external changes; not enough edits for a character split yet`
			: 'not enough edits yet';
	lines.push(`- Workflow: **${profile.workflow}** (${shares})`);
	lines.push(`- External change bursts: ${profile.externalChangeBursts}, diff views: ${profile.diffViews}`);
	lines.push(`- Copilot plan: **${profile.copilotPlan}**${isCopilotPlanPaidByOrganization(profile.copilotPlan) ? ' (paid by an organization)' : ''}`, '');

	lines.push('## Tools', '');
	if (profile.tools.length === 0) {
		lines.push('No evidence for any tool yet.', '');
	} else {
		lines.push('| Tool | Score | Confidence | Signals (strength, points) |', '| --- | ---: | --- | --- |');
		for (const assessment of profile.tools) {
			const signals = assessment.signals.map(s => `${s.signal} ×${s.strength} (+${s.points})`).join(', ');
			lines.push(`| ${toolNames[assessment.tool]} | ${assessment.score} | ${assessment.confidence} | ${signals} |`);
		}
		lines.push('');
	}

	const sessions = Object.entries(profile.sessions) as [AiTool, NonNullable<IAiToolUsageProfile['sessions'][AiTool]>][];
	lines.push('## Agent sessions known to the agent host', '');
	if (sessions.length === 0) {
		lines.push('No agent sessions were created or active in the last 7 days.', '');
	} else {
		lines.push('| Tool | Created (7 days) | Active (1 day) | Active (7 days) | Created outside VS Code (active, 7 days) |', '| --- | ---: | ---: | ---: | ---: |');
		for (const [tool, activity] of sessions) {
			lines.push(`| ${toolNames[tool]} | ${activity.created7d} | ${activity.active1d} | ${activity.active7d} | ${activity.external7d} |`);
		}
		lines.push('');
	}

	lines.push(`## Telemetry event \`${AI_TOOL_USAGE_TELEMETRY_EVENT}\``, '');
	lines.push('```json', JSON.stringify(toAiToolUsageTelemetryEvent(profile), undefined, '\t'), '```', '');
	return lines.join('\n');
}
