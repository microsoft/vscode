/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ContextSizeConfigKey } from '../../../../../platform/agentHost/common/agentModelConfiguration.js';
import { IAgentModelRouterRoute } from '../../../../../platform/agentHost/common/meta/agentModelMeta.js';
import { getFusionAutoModeTierLabel } from '../../../../../platform/agentHost/common/autoModeTiers.js';
import { editModelRouter, IModelRouter, isRoutableModel, MODEL_ROUTER_FUSION_FALLBACK, ModelRouterFusionFallback, modelRouterFusionFallbacks, ModelRouterContextSize, ModelRouterDiagnosticSeverity, ModelRouterEffortLevel, modelRouterFile, modelRouterNameFromDisplayName, modelRouterNameFromFileName, modelRouterNameFromModelId, ModelRouterSwitching, parseModelRouter, userModelRouterFolder, writeModelRouter } from '../../../../../platform/agentHost/common/modelRouter.js';
import { ReasoningEffortConfigKey, reasoningEffortLevels } from '../../../../../platform/agentHost/common/reasoningEffort.js';
import { FileOperationResult, FileSystemProviderCapabilities, IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../common/languageModels.js';
import { IModelRouterIconService } from '../agentSessions/agentHost/modelRouterIconService.js';

/** A model router as the agent lists it among its models. */
export interface IModelRouterItem {
	readonly id: string;
	readonly name: string;
	/** The name chats know the router by, which its file can set apart from the file's own name. */
	readonly routerName: string | undefined;
	/** What the router is for, or what is wrong with its file. */
	readonly description: string;
	/** Whether the agent warns about the router: its file has errors, or some of its routes are left out. */
	readonly hasWarning: boolean;
	readonly file: URI | undefined;
	readonly routes: readonly IAgentModelRouterRoute[];
	/** Absent when the router has nothing to switch between. */
	readonly switching: ModelRouterSwitching | undefined;
	/** The name of the icon the user gave the router. */
	readonly icon: string | undefined;
}

/** A model a route can run on. */
export interface IRoutableModel {
	/** What a router file writes for the model. */
	readonly reference: string;
	readonly name: string;
	readonly efforts: readonly ModelRouterEffortLevel[];
	/** The model's larger context window, in tokens, when it has one beside its default. */
	readonly longContextTokens?: number;
}

/** Copilot Fusion as a router can fall back to it. */
export interface IModelRouterFusion {
	/** The name the agent lists it by. */
	readonly name: string;
	/** The levels the account can run it at, lowest first, as a router file names them. */
	readonly levels: readonly IModelRouterFusionLevel[];
}

export interface IModelRouterFusionLevel {
	readonly fallback: ModelRouterFusionFallback;
	readonly label: string;
}

function getExistsMessage(name: string): string {
	return localize('modelRouters.error.exists', "A router named {0} already exists.", name);
}

/** A router as the form holds it: what the user typed, and what the form has no field for as it was read. */
interface IModelRouterInput {
	/** As typed, such as "Daily Driver". A new router's file is named after it, and it is the name the router shows. */
	readonly name: string;
	readonly description: string;
	/** The name of the icon the model picker shows the router with, or `undefined` for the one routers have. Left out when the form did not change it. */
	readonly icon?: string;
	/** Whether a chat can move to another route after its first message. */
	readonly switching: ModelRouterSwitching;
	readonly routes: readonly IModelRouterRouteInput[];
	/** What a chat runs on when no route clearly fits: the index of a route, or Copilot Fusion. The first route when left out. */
	readonly fallback?: number | ModelRouterFusionFallback;
}

interface IModelRouterRouteInput {
	readonly name: string;
	/** What the file writes for the route's models, in preference order. The form shows the first. */
	readonly models: readonly string[];
	readonly effort?: ModelRouterEffortLevel;
	readonly contextSize?: ModelRouterContextSize;
	readonly when: string;
	readonly guidance: string;
	/** The index of the route of the file the route was read from. A route without one is new. */
	readonly from?: number;
}

/** Whether a language model is a router the Model Routers editor lists: one of this window's own agent. */
function isListedModelRouter(metadata: ILanguageModelChatMetadata | undefined): metadata is ILanguageModelChatMetadata & { readonly modelRouterRoutes: readonly IAgentModelRouterRoute[] } {
	return !!metadata?.modelRouterRoutes && metadata.targetChatSessionType === SessionType.AgentHostCopilot;
}

/**
 * Whether the Model Routers editor lists the router of `file`. A router another agent host lists is read from a
 * file of this machine too, when this window registered it there, and is only listed when this window's own agent has it.
 */
export function isModelRouterListed(languageModelsService: Pick<ILanguageModelsService, 'getLanguageModelIds' | 'lookupLanguageModel'>, file: URI): boolean {
	return languageModelsService.getLanguageModelIds().some(id => {
		const metadata = languageModelsService.lookupLanguageModel(id);
		return isListedModelRouter(metadata) && !!metadata.detailsResource && isEqual(URI.revive(metadata.detailsResource), file);
	});
}

/**
 * The model a chat about changing the router of `file` starts on: the model of the route the router falls back
 * to. A chat on the router itself would be routed by the router it is asked to change. None when the router is
 * not listed, or its agent does not say which model that route runs on.
 */
export function getModelRouterTuningModel(languageModelsService: Pick<ILanguageModelsService, 'getLanguageModelIds' | 'lookupLanguageModel'>, file: URI): string | undefined {
	const identifiers = languageModelsService.getLanguageModelIds();
	const router = identifiers
		.map(identifier => languageModelsService.lookupLanguageModel(identifier))
		.find((metadata): metadata is ILanguageModelChatMetadata => isListedModelRouter(metadata) && !!metadata.detailsResource && isEqual(URI.revive(metadata.detailsResource), file));
	const modelId = (router?.modelRouterRoutes?.find(route => route.fallback) ?? router?.modelRouterRoutes?.at(0))?.modelId;
	if (!router || modelId === undefined) {
		return undefined;
	}
	return identifiers.find(identifier => {
		const metadata = languageModelsService.lookupLanguageModel(identifier);
		return metadata?.id === modelId && metadata.vendor === router.vendor && metadata.targetChatSessionType === router.targetChatSessionType;
	});
}

/** A router's file as it was read to be changed. */
export interface IOpenedModelRouter {
	readonly file: URI;
	readonly router: IModelRouter;
	/** The file's text when it was read, so that it is not written over once it has changed. */
	readonly content: string;
}

/**
 * The model routers of this window's own Copilot agent, and what can be done with them. The agent reads the
 * router files and lists each one among its models, so a change to a file shows here once the agent has read it.
 */
export class ModelRoutersViewModel extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _routers: readonly IModelRouterItem[] = [];
	get routers(): readonly IModelRouterItem[] { return this._routers; }

	/** Whether router files are on this machine. In a remote window the agent and its files are on the remote. */
	readonly canWriteFiles: boolean;

	/** Changes to router files run one at a time, each on what the one before it wrote. */
	private readonly writes = new Sequencer();

	constructor(
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@ITextFileService private readonly textFileService: ITextFileService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IModelRouterIconService private readonly modelRouterIconService: IModelRouterIconService,
	) {
		super();
		this.canWriteFiles = !environmentService.remoteAuthority;
		this._register(Event.runAndSubscribe(this.languageModelsService.onDidChangeLanguageModels, () => {
			this._routers = this.readRouters();
			this._onDidChange.fire();
		}));
	}

	/** The model a chat about changing `item` starts on, if its agent says which model its fallback route runs on. */
	getTuningModel(item: IModelRouterItem): string | undefined {
		return item.file ? getModelRouterTuningModel(this.languageModelsService, item.file) : undefined;
	}

	private readRouters(): IModelRouterItem[] {
		return this.languageModelsService.getLanguageModelIds().map(id => {
			const metadata = this.languageModelsService.lookupLanguageModel(id);
			if (!isListedModelRouter(metadata)) {
				return undefined;
			}
			return {
				id,
				name: metadata.name,
				routerName: modelRouterNameFromModelId(metadata.id),
				// A router keeps its description beside what the agent warns about, such as the routes it leaves out.
				description: [metadata.tooltip, metadata.warningText?.modelRouter].filter(Boolean).join(' '),
				hasWarning: metadata.statusIcon?.id === Codicon.warning.id,
				file: metadata.detailsResource ? URI.revive(metadata.detailsResource) : undefined,
				routes: metadata.modelRouterRoutes,
				switching: metadata.modelRouterSwitching,
				icon: metadata.modelRouterIcon,
			};
		}).filter(isDefined);
	}

	/** The routers that a search finds, by name, description, file name or anything about a route. */
	search(query: string): readonly IModelRouterItem[] {
		return this._routers.filter(router => customizationSearchMatchesAny(query, [
			router.name,
			router.description,
			router.file ? basename(router.file) : undefined,
			...router.routes.flatMap(route => [route.name, route.model, route.when]),
		]));
	}

	/** Copilot Fusion among this window's own agent's models, when it has it. A router can then fall back to it. */
	getFusion(): IModelRouterFusion | undefined {
		const fusion = this.languageModelsService.getLanguageModelIds()
			.map(id => this.languageModelsService.lookupLanguageModel(id))
			.find(metadata => metadata?.targetChatSessionType === SessionType.AgentHostCopilot && metadata.autoModelFusion && metadata.isUserSelectable !== false);
		if (!fusion) {
			return undefined;
		}
		const settings = Object.values(fusion.configurationSchema?.properties ?? {});
		const levels = modelRouterFusionFallbacks.flatMap(({ fallback, tier }) => {
			const setting = settings.find(candidate => candidate.enum?.includes(tier));
			const index = setting?.enum?.indexOf(tier) ?? -1;
			// A level the account can't run is listed too, turned off.
			return setting && index !== -1 && setting.enumItemDisabled?.[index] !== true ? [{ fallback, label: setting.enumItemLabels?.[index] ?? getFusionAutoModeTierLabel(tier) }] : [];
		});
		// An agent that offers no levels runs it at its own.
		return { name: fusion.name, levels: levels.length ? levels : [{ fallback: MODEL_ROUTER_FUSION_FALLBACK, label: getFusionAutoModeTierLabel(modelRouterFusionFallbacks[0].tier) }] };
	}

	/** The models of the agent that a route can run on. */
	getRoutableModels(): IRoutableModel[] {
		return this.languageModelsService.getLanguageModelIds().map(id => {
			const metadata = this.languageModelsService.lookupLanguageModel(id);
			if (metadata?.targetChatSessionType !== SessionType.AgentHostCopilot || metadata.isUserSelectable === false || !isRoutableModel(metadata)) {
				return undefined;
			}
			const options = metadata.configurationSchema?.properties;
			const efforts = options?.[ReasoningEffortConfigKey]?.enum ?? [];
			const contextSizes = (options?.[ContextSizeConfigKey]?.enum ?? []).filter((size): size is number => typeof size === 'number' && size > 0).sort((a, b) => a - b);
			return {
				reference: metadata.byokModelIdentifier ?? metadata.id,
				name: metadata.name,
				efforts: reasoningEffortLevels.filter(level => efforts.includes(level)),
				...(contextSizes.length > 1 ? { longContextTokens: contextSizes[contextSizes.length - 1] } : {}),
			};
		}).filter(isDefined);
	}

	/** Deletes a router's file, to the trash where there is one. Rejects with what is wrong, in words for the user. */
	async deleteRouter(router: IModelRouterItem): Promise<void> {
		const file = router.file;
		if (!file) {
			return;
		}
		await this.writes.queue(async () => {
			this.assertSaved(file);
			await this.fileService.del(file, { useTrash: this.fileService.hasCapability(file, FileSystemProviderCapabilities.Trash) });
		});
		// A router made later under the same name starts without the icon of this one.
		if (router.routerName) {
			this.modelRouterIconService.setIcon(router.routerName, undefined);
		}
	}

	/** A file with changes that an editor has not saved is left alone: writing it would leave the editor with another version. */
	private assertSaved(file: URI): void {
		if (this.textFileService.isDirty(file)) {
			throw new Error(localize('modelRouters.error.unsaved', "{0} has unsaved changes in an editor. Save or revert them first.", basename(file)));
		}
	}

	/** Whether the router can be changed in the form: its file is on this machine. A file that does not read as a router is found out by {@link readRouter}. */
	canEdit(router: IModelRouterItem): boolean {
		return this.canWriteFiles && !!router.file;
	}

	/** Whether the router's file reads as a router, which the form can show. A router the agent warns about can have a file with errors. */
	async readsAsRouter(router: IModelRouterItem): Promise<boolean> {
		if (!router.file) {
			return false;
		}
		try {
			return !!parseModelRouter((await this.fileService.readFile(router.file)).value.toString(), basename(router.file)).router;
		} catch {
			return false;
		}
	}

	/** Reads a router's file to change it. Rejects when the file does not read as a router. */
	async readRouter(router: IModelRouterItem): Promise<IOpenedModelRouter> {
		const file = router.file;
		if (!file) {
			throw new Error(localize('modelRouters.error.noFile', "{0} has no file to read.", router.name));
		}
		this.assertSaved(file);
		const content = (await this.fileService.readFile(file)).value.toString();
		const parsed = parseModelRouter(content, basename(file));
		if (!parsed.router) {
			throw new Error(parsed.diagnostics.find(diagnostic => diagnostic.severity === ModelRouterDiagnosticSeverity.Error)?.message ?? localize('modelRouters.error.unreadable', "{0} does not read as a model router.", basename(file)));
		}
		return { file, router: parsed.router, content };
	}

	/** The file a new router with the given name is written to, when the name has letters or digits to name a file with. */
	getNewRouterFile(name: string): URI | undefined {
		const fileName = modelRouterNameFromDisplayName(name);
		return fileName ? modelRouterFile(userModelRouterFolder(this.pathService.userHome({ preferLocal: true })), fileName) : undefined;
	}

	/**
	 * What is wrong with a router's name as typed, in words for the user. A router that is changed (`read`) keeps
	 * its file, so its name only has to say something. A new one names its file, which no other router can have.
	 */
	getNameProblem(typed: string, read?: IOpenedModelRouter): string | undefined {
		if (read) {
			return typed.trim() ? undefined : localize('modelRouters.error.displayName', "Give the router a name.");
		}
		const name = modelRouterNameFromDisplayName(typed);
		if (!name) {
			return localize('modelRouters.error.name', "Give the router a name with letters or digits.");
		}
		// A router is known by its name, whichever of the agent's folders its file is in and whatever the file is called.
		return this._routers.some(existing => existing.routerName === name) ? getExistsMessage(name) : undefined;
	}

	getDescriptionProblem(description: string): string | undefined {
		return description.trim() ? undefined : localize('modelRouters.error.description', "Say what the router is for.");
	}

	/** Nothing is decided for a router's only route, so it can leave out when to use it. */
	getWhenProblem(when: string, routeCount: number): string | undefined {
		return routeCount > 1 && !when.trim() ? localize('modelRouters.error.when', "Say when to use this route.") : undefined;
	}

	/** Writes the file of a new router and resolves to it. Rejects with what is wrong, in words for the user. */
	async createRouter(input: IModelRouterInput): Promise<URI> {
		const name = modelRouterNameFromDisplayName(input.name);
		const file = this.getNewRouterFile(input.name);
		const nameProblem = this.getNameProblem(input.name);
		if (!file || nameProblem) {
			throw new Error(nameProblem);
		}
		const exists = getExistsMessage(name);
		const content = this.getContent(input, file, name);
		// An editor can still have the unsaved text of a file by that name that was deleted
		this.assertSaved(file);
		try {
			await this.fileService.createFile(file, VSBuffer.fromString(content));
		} catch (error) {
			throw new Error(toFileOperationResult(error) === FileOperationResult.FILE_MODIFIED_SINCE ? exists : localize('modelRouters.error.write', "The router could not be saved. {0}", getErrorMessage(error)));
		}
		this.modelRouterIconService.setIcon(name, input.icon);
		return file;
	}

	/**
	 * Writes a changed router over its file. The file keeps its name, so the router stays the one chats have chosen.
	 * Rejects with what is wrong, in words for the user, also when the file has changed since it was read.
	 */
	async saveRouter(read: IOpenedModelRouter, input: IModelRouterInput): Promise<void> {
		const nameProblem = this.getNameProblem(input.name, read);
		if (nameProblem) {
			throw new Error(nameProblem);
		}
		const content = this.getContent(input, read.file, read.router.name, read);
		const changed = localize('modelRouters.error.changed', "{0} has changed since it was opened here. Cancel, and edit the router again.", basename(read.file));
		await this.writes.queue(async () => {
			this.assertSaved(read.file);
			let isChanged = false;
			try {
				const { value, etag, mtime } = await this.fileService.readFile(read.file);
				// The text is compared, as the file service lets a change of the same length through.
				isChanged = value.toString() !== read.content;
				if (!isChanged) {
					// An editor can have changed the file while it was read
					this.assertSaved(read.file);
					await this.fileService.writeFile(read.file, VSBuffer.fromString(content), { etag, mtime });
				}
			} catch (error) {
				throw new Error(toFileOperationResult(error) === FileOperationResult.FILE_MODIFIED_SINCE ? changed : localize('modelRouters.error.write', "The router could not be saved. {0}", getErrorMessage(error)));
			}
			if (isChanged) {
				throw new Error(changed);
			}
		});
		// An icon the form did not change stays as it is, which another window can have changed since.
		if (Object.hasOwn(input, 'icon')) {
			this.modelRouterIconService.setIcon(read.router.name, input.icon);
		}
	}

	/** The name of the icon the user gave the router that chats know by `router`. */
	getIcon(router: string): string | undefined {
		return this.modelRouterIconService.getIcon(router);
	}

	/**
	 * The text of the file for what the form holds, checked as the agent will check it. What the form does not
	 * hold comes from the router as it was `read`, and only what changed is written over the file's text, so that
	 * its comments stay. Throws what is wrong, in words for the user.
	 */
	private getContent(input: IModelRouterInput, file: URI, name: string, read?: IOpenedModelRouter): string {
		// Copilot Fusion is one more to route between.
		const routeCount = input.routes.length + (typeof input.fallback === 'string' ? 1 : 0);
		const missing = this.getDescriptionProblem(input.description) ?? input.routes.map(route => this.getWhenProblem(route.when, routeCount)).find(isDefined);
		if (missing) {
			throw new Error(missing);
		}
		const displayName = input.name.trim();
		const routes = input.routes.map(route => ({
			...(modelRouterNameFromDisplayName(route.name) ? { name: modelRouterNameFromDisplayName(route.name) } : {}),
			models: route.models,
			...(route.effort ? { effort: route.effort } : {}),
			...(route.contextSize ? { contextSize: route.contextSize } : {}),
			when: route.when.trim(),
			...(route.guidance.trim() ? { mainAgentGuidance: route.guidance.trim() } : {}),
			...(route.from !== undefined ? { from: route.from } : {}),
		}));
		const draft = {
			...(read ? { effort: read.router.effort, contextSize: read.router.contextSize, guidance: read.router.guidance } : {}),
			switching: input.switching,
			// A router named in its file keeps that name, which the chats that chose it know it by.
			...(name !== modelRouterNameFromFileName(basename(file)) ? { name } : {}),
			// A display name the file gives is kept, even one that is the router's name.
			...(displayName !== name || read?.router.displayName === displayName ? { displayName } : {}),
			description: input.description.trim(),
			// The first route is the fallback of a file that names none.
			...(input.fallback ? { fallback: input.fallback } : {}),
			routes,
		};
		const content = read ? editModelRouter(read.content, basename(file), draft) : writeModelRouter(draft);
		const problem = parseModelRouter(content, basename(file)).diagnostics.find(diagnostic => diagnostic.severity === ModelRouterDiagnosticSeverity.Error);
		if (problem) {
			throw new Error(problem.message);
		}
		return content;
	}
}
