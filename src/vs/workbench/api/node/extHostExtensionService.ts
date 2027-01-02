/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as performance from '../../../base/common/performance.js';
import type * as vscode from 'vscode';
import { createApiFactoryAndRegisterActors } from '../common/extHost.api.impl.js';
import { INodeModuleFactory, RequireInterceptor } from '../common/extHostRequireInterceptor.js';
import { ExtensionActivationTimesBuilder } from '../common/extHostExtensionActivator.js';
import { connectProxyResolver } from './proxyResolver.js';
import { AbstractExtHostExtensionService } from '../common/extHostExtensionService.js';
import { ExtHostDownloadService } from './extHostDownloadService.js';
import { URI } from '../../../base/common/uri.js';
import { Schemas } from '../../../base/common/network.js';
import { IExtensionDescription } from '../../../platform/extensions/common/extensions.js';
import { ExtensionRuntime } from '../common/extHostTypes.js';
import { CLIServer } from './extHostCLIServer.js';
import { realpathSync } from '../../../base/node/pfs.js';
import { ExtHostConsoleForwarder } from './extHostConsoleForwarder.js';
import { ExtHostDiskFileSystemProvider } from './extHostDiskFileSystemProvider.js';
import nodeModule from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertType } from '../../../base/common/types.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { BidirectionalMap } from '../../../base/common/map.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { markNodeCompileCacheReady } from '../../../base/node/nodeCompileCache.js';
const require = nodeModule.createRequire(import.meta.url);

class NodeModuleRequireInterceptor extends RequireInterceptor {

	private static _createDataUri(scriptContent: string): string {
		return `data:text/javascript;base64,${Buffer.from(scriptContent).toString('base64')}`;
	}

	private static _vscodeImportFnName = `_VSCODE_IMPORT_VSCODE_API`;

	private readonly _store = new DisposableStore();

	dispose(): void {
		this._store.dispose();
	}

	protected _installInterceptor(): void {
		const that = this;
		const node_module = require('module');
		interface IModuleLike {
			readonly filename: string;
			readonly parent?: IModuleLike | null;
		}
		const toFileUri = (filename: string): URI | undefined => {
			try {
				return URI.file(realpathSync(filename));
			} catch {
				return undefined;
			}
		};
		const urlToFileUri = (url: string): URI | undefined => {
			try {
				return url.startsWith('file:') ? URI.file(realpathSync(fileURLToPath(url))) : undefined;
			} catch {
				return undefined;
			}
		};
		const esmParents = new Map<string, string[]>();
		const addEsmParent = (url: string, parentURL: string): void => {
			const parents = esmParents.get(url);
			if (!parents) {
				esmParents.set(url, [parentURL]);
			} else if (!parents.includes(parentURL)) {
				parents.push(parentURL);
			}
		};
		const getEsmAncestors = (url: string): URI[] => {
			const ancestors: URI[] = [];
			const pending = [url];
			const seen = new Set<string>();
			while (pending.length > 0) {
				const currentURL = pending.shift()!;
				for (const parentURL of esmParents.get(currentURL) ?? []) {
					if (seen.has(parentURL)) {
						continue;
					}
					seen.add(parentURL);
					const uri = urlToFileUri(parentURL);
					if (uri) {
						ancestors.push(uri);
					}
					pending.push(parentURL);
				}
			}
			return ancestors;
		};
		const moduleAncestors = new WeakMap<IModuleLike, URI[]>();
		const getModuleAncestors = (parentModule: IModuleLike): URI[] => {
			const cached = moduleAncestors.get(parentModule);
			if (cached) {
				return cached;
			}
			const ancestors: URI[] = [];
			const seenURIs = new Set<string>();
			const addAncestor = (uri: URI | undefined): void => {
				if (uri && !seenURIs.has(uri.toString())) {
					seenURIs.add(uri.toString());
					ancestors.push(uri);
				}
			};
			const seenModules = new Set<IModuleLike>();
			let current = parentModule.parent ?? undefined;
			while (current && !seenModules.has(current)) {
				seenModules.add(current);
				addAncestor(toFileUri(current.filename));
				current = current.parent ?? undefined;
			}

			// A CommonJS module imported from ESM has no Module.parent, so also bridge
			// through the ESM parent graph recorded by the resolve hook below.
			const moduleURLs = new Set<string>();
			try {
				moduleURLs.add(pathToFileURL(parentModule.filename).href);
			} catch { }
			try {
				moduleURLs.add(pathToFileURL(realpathSync(parentModule.filename)).href);
			} catch { }
			for (const moduleURL of moduleURLs) {
				for (const uri of getEsmAncestors(moduleURL)) {
					addAncestor(uri);
				}
			}

			moduleAncestors.set(parentModule, ancestors);
			return ancestors;
		};

		const originalLoad = node_module._load;
		node_module._load = function load(request: string, parent: { filename: string }, isMain: boolean) {
			request = applyAlternatives(request);
			if (!that._factories.has(request)) {
				return originalLoad.apply(this, arguments);
			}
			return that._factories.get(request)!.load(
				request,
				URI.file(realpathSync(parent.filename)),
				request => originalLoad.apply(this, [request, parent, isMain]),
				getModuleAncestors(parent as IModuleLike)
			);
		};

		const originalLookup = node_module._resolveLookupPaths;
		node_module._resolveLookupPaths = (request: string, parent: unknown) => {
			return originalLookup.call(this, applyAlternatives(request), parent);
		};

		const originalResolveFilename = node_module._resolveFilename;
		node_module._resolveFilename = function resolveFilename(request: string, parent: unknown, isMain: boolean, options?: { paths?: string[] }) {
			if (request === 'vsda' && Array.isArray(options?.paths) && options.paths.length === 0) {
				// ESM: ever since we moved to ESM, `require.main` will be `undefined` for extensions
				// Some extensions have been using `require.resolve('vsda', { paths: require.main.paths })`
				// to find the `vsda` module in our app root. To be backwards compatible with this pattern,
				// we help by filling in the `paths` array with the node modules paths of the current module.
				options.paths = node_module._nodeModulePaths(import.meta.dirname);
			}
			return originalResolveFilename.call(this, request, parent, isMain, options);
		};

		const applyAlternatives = (request: string) => {
			for (const alternativeModuleName of that._alternatives) {
				const alternative = alternativeModuleName(request);
				if (alternative) {
					request = alternative;
					break;
				}
			}
			return request;
		};

		const apiInstances = new BidirectionalMap<typeof vscode, string>();
		const apiImportDataUrl = new Map<string, string>();

		// define a global function that can be used to get API instances given a random key
		Object.defineProperty(globalThis, NodeModuleRequireInterceptor._vscodeImportFnName, {
			enumerable: false,
			configurable: false,
			writable: false,
			value: (key: string) => {
				return apiInstances.getKey(key);
			}
		});

		let apiModuleFactory: INodeModuleFactory | undefined;

		const lookup = (url: string, ancestors?: readonly URI[]): string => {
			// Get the vscode-module factory - which is the same logic that's also used by
			// the CommonJS require interceptor
			if (!apiModuleFactory) {
				apiModuleFactory = this._factories.get('vscode');
				assertType(apiModuleFactory);
			}

			const uri = URI.parse(url);

			// Get or create the API instance. The interface is per extension and extensions are
			// looked up by the uri (e.data.url) and path containment.
			const apiInstance = apiModuleFactory.load('_not_used', uri, () => { throw new Error('CANNOT LOAD MODULE from here.'); }, ancestors);
			let key = apiInstances.get(apiInstance);
			if (!key) {
				key = generateUuid();
				apiInstances.set(apiInstance, key);
			}

			// Create and cache a data-url which is the import script for the API instance
			let scriptDataUrlSrc = apiImportDataUrl.get(key);
			if (!scriptDataUrlSrc) {
				const jsCode = `const _vscodeInstance = globalThis.${NodeModuleRequireInterceptor._vscodeImportFnName}('${key}');\n\n${Object.keys(apiInstance).map((name => `export const ${name} = _vscodeInstance['${name}'];`)).join('\n')}`;
				scriptDataUrlSrc = NodeModuleRequireInterceptor._createDataUri(jsCode);
				apiImportDataUrl.set(key, scriptDataUrlSrc);
			}
			return scriptDataUrlSrc;
		};
		const hooks = nodeModule.registerHooks({
			resolve: (specifier, context, nextResolve) => {
				if (specifier === 'vscode' && context.parentURL) {
					const otherUrl = lookup(context.parentURL, getEsmAncestors(context.parentURL));
					return {
						url: otherUrl,
						shortCircuit: true,
					};
				}
				const result = nextResolve(specifier, context);
				if (context.parentURL && typeof result.url === 'string') {
					addEsmParent(result.url, context.parentURL);
				}
				return result;
			},
		});
		this._store.add(toDisposable(() => hooks.deregister()));
	}
}

export class ExtHostExtensionService extends AbstractExtHostExtensionService {

	readonly extensionRuntime = ExtensionRuntime.Node;

	protected async _beforeAlmostReadyToRunExtensions(): Promise<void> {
		// make sure console.log calls make it to the render
		this._instaService.createInstance(ExtHostConsoleForwarder);

		// initialize API and register actors
		const extensionApiFactory = this._instaService.invokeFunction(createApiFactoryAndRegisterActors);

		// Register Download command
		this._instaService.createInstance(ExtHostDownloadService);

		// Register CLI Server for ipc
		if (this._initData.remote.isRemote && this._initData.remote.authority) {
			const cliServer = this._instaService.createInstance(CLIServer);
			process.env['VSCODE_IPC_HOOK_CLI'] = cliServer.ipcHandlePath;
		}

		// Register local file system shortcut
		this._instaService.createInstance(ExtHostDiskFileSystemProvider);

		// Module loading tricks based on `module._load`.
		// `module._load` intercepts `require(...)`.
		// Module loading tricks based on `module.registerHooks`.
		// `module.registerHooks` is a generic interceptor that intercepts `require(...)`, `import ...`, and `import(...)`.
		await this._store.add(this._instaService.createInstance(NodeModuleRequireInterceptor, extensionApiFactory, { mine: this._myRegistry, all: this._globalRegistry }))
			.install();

		performance.mark('code/extHost/didInitAPI');

		// Do this when extension service exists, but extensions are not being activated yet.
		const configProvider = await this._extHostConfiguration.getConfigProvider();
		await connectProxyResolver(this._extHostWorkspace, configProvider, this, this._logService, this._mainThreadTelemetryProxy, this._initData, this._store);
		performance.mark('code/extHost/didInitProxyResolver');
	}

	protected _getEntryPoint(extensionDescription: IExtensionDescription): string | undefined {
		return extensionDescription.main;
	}

	private async _doLoadModule<T>(extension: IExtensionDescription | null, module: URI, activationTimesBuilder: ExtensionActivationTimesBuilder, mode: 'esm' | 'cjs'): Promise<T> {
		if (module.scheme !== Schemas.file) {
			throw new Error(`Cannot load URI: '${module}', must be of file-scheme`);
		}
		let r: T | null = null;
		activationTimesBuilder.codeLoadingStart();
		this._logService.trace(`ExtensionService#loadModule [${mode}] -> ${module.toString(true)}`);
		this._logService.flush();
		const extensionId = extension?.identifier.value;
		if (extension) {
			await this._extHostLocalizationService.initializeLocalizedMessages(extension);
		}
		try {
			if (extensionId) {
				performance.mark(`code/extHost/willLoadExtensionCode/${extensionId}`);
			}
			if (mode === 'esm') {
				r = <T>await import(module.toString(true));
			} else {
				r = <T>require(module.fsPath);
			}
		} finally {
			if (extensionId) {
				performance.mark(`code/extHost/didLoadExtensionCode/${extensionId}`);
			}
			activationTimesBuilder.codeLoadingStop();
		}
		return r;
	}

	protected async _loadCommonJSModule<T>(extension: IExtensionDescription | null, module: URI, activationTimesBuilder: ExtensionActivationTimesBuilder): Promise<T> {
		return this._doLoadModule<T>(extension, module, activationTimesBuilder, 'cjs');
	}

	protected async _loadESMModule<T>(extension: IExtensionDescription | null, module: URI, activationTimesBuilder: ExtensionActivationTimesBuilder): Promise<T> {
		return this._doLoadModule<T>(extension, module, activationTimesBuilder, 'esm');
	}

	public async $setRemoteEnvironment(env: { [key: string]: string | null }): Promise<void> {
		if (!this._initData.remote.isRemote) {
			return;
		}

		for (const key in env) {
			const value = env[key];
			if (value === null) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	}

	protected override _onEagerExtensionsActivated(): void {
		markNodeCompileCacheReady(message => this._logService.info(message));
	}
}
