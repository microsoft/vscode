/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { basename, dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileType, IStat } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { readDisabledPromptFiles, storeDisabledPromptFiles } from '../../../chat/common/promptSyntax/service/disabledPromptFilesStorage.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../chat/common/automations/automationsEnabled.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AGENT_SESSIONS_APPEARANCE_TOOLS_ENABLED_SETTING, EDITOR_WINDOW_AGENT_FEEDBACK_SETTING } from '../../common/chatConstants.js';
import { DevContainerAgentHostEnabledSettingId, DevContainerEnvironmentsEnabledSettingId, DevContainerHandoffEnabledSettingId } from '../../common/devContainerAgentHostService.js';
import { AgenticSkillsService, BUILTIN_SKILLS_URI } from '../../browser/agenticSkillsService.js';

const agentsWindow = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true });
const editorWindow = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false });

suite('AgenticSkillsService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function createFiles(skills: Record<string, string>, provider = new InMemoryFileSystemProvider()): Promise<FileService> {
		const files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(BUILTIN_SKILLS_URI.scheme, disposables.add(provider)));
		if (/^\/[a-z]:\//i.test(BUILTIN_SKILLS_URI.path)) {
			await provider.mkdir(BUILTIN_SKILLS_URI.with({ scheme: Schemas.inMemory, path: BUILTIN_SKILLS_URI.path.slice(0, 3) }));
		}
		for (const [name, description] of Object.entries(skills)) {
			await files.writeFile(joinPath(BUILTIN_SKILLS_URI, name, 'SKILL.md'), VSBuffer.fromString(`---\nname: ${name}\ndescription: ${description}\n---\nInstructions.`));
		}
		return files;
	}

	test('moves disabled built-in skills from the legacy key before the first read', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const builtinSkill = joinPath(BUILTIN_SKILLS_URI, 'create-pr', 'SKILL.md');
		const localSkill = URI.file('/workspace/.github/skills/local/SKILL.md');
		storeDisabledPromptFiles(storage, 'chat.disabledPromptFiles.skill', [builtinSkill, localSkill]);

		const service = disposables.add(new AgenticSkillsService(disposables.add(new FileService(new NullLogService())), new TestConfigurationService(), storage, new NullLogService(), agentsWindow));

		assert.deepStrictEqual({
			builtin: [...service.getDisabledSkills()].map(uri => uri.toString()),
			legacy: [...readDisabledPromptFiles(storage, 'chat.disabledPromptFiles.skill')].map(uri => uri.toString()),
		}, {
			builtin: [builtinSkill.toString()],
			legacy: [localSkill.toString()],
		});
	});

	test('strips tags from a built-in skill description until none remain', async () => {
		const files = await createFiles({ commit: 'Commits <<b>script>alert(1)<</b>/script> changes.' });
		const storage = disposables.add(new InMemoryStorageService());

		const service = disposables.add(new AgenticSkillsService(files, new TestConfigurationService(), storage, new NullLogService(), agentsWindow));

		assert.deepStrictEqual((await service.getSkills()).map(skill => skill.description), ['Commits script>alert(1)/script> changes.']);
	});

	test('offers in an editor window the skills that work there, and those about comments while it offers agent feedback', async () => {
		const names = ['act-on-feedback', 'automate', 'code-review', 'commit', 'create-pr', 'dev-container-handoff', 'generate-chat-background', 'generate-run-commands', 'html-preview', 'update-skills'];
		const files = await createFiles(Object.fromEntries(names.map(name => [name, 'A test skill.'])));
		const available = async (environment: IWorkbenchEnvironmentService, agentFeedback: boolean) => {
			const configuration = new TestConfigurationService({
				[EDITOR_WINDOW_AGENT_FEEDBACK_SETTING]: agentFeedback,
				[AGENT_SESSIONS_APPEARANCE_TOOLS_ENABLED_SETTING]: true,
				[CHAT_AUTOMATIONS_ENABLED_SETTING]: true,
				[ChatConfiguration.HtmlPreviewEnabled]: true,
				[DevContainerAgentHostEnabledSettingId]: true,
				[DevContainerEnvironmentsEnabledSettingId]: true,
				[DevContainerHandoffEnabledSettingId]: true,
				[RemoteAgentHostsEnabledSettingId]: true,
			});
			const service = disposables.add(new AgenticSkillsService(files, configuration, disposables.add(new InMemoryStorageService()), new NullLogService(), environment));
			return (await service.getSkills()).map(skill => skill.name).sort();
		};

		assert.deepStrictEqual({
			agentsWindow: await available(agentsWindow, false),
			editorWindow: await available(editorWindow, false),
			editorWindowWithFeedback: await available(editorWindow, true),
			remoteEditorWindowWithFeedback: await available(upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: false, remoteAuthority: 'ssh-remote+host' }), true),
		}, {
			agentsWindow: names,
			editorWindow: ['automate', 'commit', 'create-pr', 'update-skills'],
			editorWindowWithFeedback: ['act-on-feedback', 'automate', 'code-review', 'commit', 'create-pr', 'update-skills'],
			remoteEditorWindowWithFeedback: ['automate', 'commit', 'create-pr', 'update-skills'],
		});
	});

	test('finds the skills where folders cannot be listed, as a browser window reads the app over HTTP', async () => {
		const provider = new class extends InMemoryFileSystemProvider {
			listable = true;
			override async stat(resource: URI): Promise<IStat> {
				return this.listable ? super.stat(resource) : { type: FileType.File, size: 0, mtime: 0, ctime: 0 };
			}
			override async readdir(resource: URI): Promise<[string, FileType][]> {
				if (!this.listable) {
					throw new Error('Not supported');
				}
				return super.readdir(resource);
			}
		}();
		const files = await createFiles({ commit: 'Commits.', merge: 'Merges.' }, provider);
		provider.listable = false;

		const service = disposables.add(new AgenticSkillsService(files, new TestConfigurationService(), disposables.add(new InMemoryStorageService()), new NullLogService(), editorWindow));

		assert.deepStrictEqual((await service.getSkills()).map(skill => skill.name), ['commit', 'merge']);
	});

	test('keeps skills disabled that were stored at the folder they shipped in before, also by the version updated from, but not skills of the user at a path like it', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const skillPath = (name: string) => `/out/vs/sessions/skills/${name}/SKILL.md`;
		const userSkill = URI.file(`/home/user/project${skillPath('merge')}`);
		storeDisabledPromptFiles(storage, 'chat.agenticSkills.disabled', [URI.file(`/app${skillPath('create-pr')}`), URI.file('/former-version/out/vs/workbench/contrib/chat/skills/automate/SKILL.md')]);
		storeDisabledPromptFiles(storage, 'chat.disabledPromptFiles.skill', [
			FileAccess.asFileUri('vs/sessions/skills/commit/SKILL.md'),
			URI.file(`/snap/code/191/usr/share/code/resources/app${skillPath('sync')}`),
			URI.file(`/Applications/Code.app/Contents/Resources/app${skillPath('fix-ci')}`),
			URI.parse(`https://host/stable-0123456789/static${skillPath('update-pr')}`),
			userSkill,
		]);

		const service = disposables.add(new AgenticSkillsService(disposables.add(new FileService(new NullLogService())), new TestConfigurationService(), storage, new NullLogService(), editorWindow));

		assert.deepStrictEqual({
			builtin: [...service.getDisabledSkills()].map(uri => uri.toString()),
			legacy: [...readDisabledPromptFiles(storage, 'chat.disabledPromptFiles.skill')].map(uri => uri.toString()),
		}, {
			builtin: ['create-pr', 'automate', 'commit', 'sync', 'fix-ci', 'update-pr'].map(name => joinPath(BUILTIN_SKILLS_URI, name, 'SKILL.md').toString()),
			legacy: [userSkill.toString()],
		});
	});

	test('tells once as skills are disabled, by itself or by another window of the profile', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const service = disposables.add(new AgenticSkillsService(disposables.add(new FileService(new NullLogService())), new TestConfigurationService(), storage, new NullLogService(), editorWindow));
		const uri = (name: string) => joinPath(BUILTIN_SKILLS_URI, name, 'SKILL.md');
		const seen: string[][] = [];
		disposables.add(service.onDidChange(() => seen.push([...service.getDisabledSkills()].map(uri => basename(dirname(uri))))));

		service.setDisabledSkills(new ResourceSet([uri('commit')]));
		storage.store('chat.agenticSkills.disabled', JSON.stringify([uri('merge').toJSON()]), StorageScope.PROFILE, StorageTarget.USER, true);

		assert.deepStrictEqual(seen, [['commit'], ['merge']]);
	});

	test('reads a skill again that could not be read, and no other', async () => {
		const reads: string[] = [];
		const provider = new class extends InMemoryFileSystemProvider {
			failing = true;
			override async readFile(resource: URI): Promise<Uint8Array> {
				const name = basename(dirname(resource));
				if (name === 'commit' || name === 'merge') {
					reads.push(name);
				}
				if (this.failing && name === 'merge') {
					throw new Error('Network error');
				}
				return super.readFile(resource);
			}
		}();
		const files = await createFiles({ commit: 'Commits.', merge: 'Merges.' }, provider);
		const service = disposables.add(new AgenticSkillsService(files, new TestConfigurationService(), disposables.add(new InMemoryStorageService()), new NullLogService(), editorWindow));
		const names = async () => (await service.getSkills()).map(skill => skill.name);

		const whileFailing = await names();
		provider.failing = false;

		assert.deepStrictEqual({ whileFailing, after: await names(), again: await names(), reads }, {
			whileFailing: ['commit'], after: ['commit', 'merge'], again: ['commit', 'merge'], reads: ['commit', 'merge', 'merge'],
		});
	});
});
