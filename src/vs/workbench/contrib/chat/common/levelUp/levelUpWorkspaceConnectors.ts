/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { parse } from '../../../../../base/common/json.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';

/** A Copilot connector that the Connectors topic can suggest. */
export interface ILevelUpConnector {
	/** The name of the connector in the Copilot connectors catalog. */
	readonly name: string;
	readonly displayName: string;
	/** A request that uses the connector, in quotes. */
	readonly example: string;
}

/** A Copilot connector for a service that a workspace can show signs of using. */
export interface ILevelUpWorkspaceConnector extends ILevelUpConnector {
	/** Paths, relative to a workspace folder, of files that only projects using the service have. */
	readonly files?: readonly string[];
	/** npm packages of the service. A name that ends with `/` stands for every package of that scope. */
	readonly packages?: readonly string[];
}

/** A connector for a service that the workspace uses, with the file or package that shows it. */
export interface IDetectedWorkspaceConnector {
	readonly connector: ILevelUpWorkspaceConnector;
	readonly evidence: string;
	readonly evidenceKind: 'file' | 'package';
}

/** Only the first folders of a multi-root workspace are checked, so that detection stays cheap. */
const MAX_FOLDERS = 5;
const MAX_PACKAGE_JSON_SIZE = 1024 * 1024;

/** The connectors to look for, most relevant first. */
export function getLevelUpWorkspaceConnectors(): readonly ILevelUpWorkspaceConnector[] {
	return [
		{ name: 'githubcopilotcloudflaremcp', displayName: 'Cloudflare', example: localize('levelUp.connectors.cloudflare', "\"Show me the errors my Worker logged in the last hour.\""), files: ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'], packages: ['wrangler', '@cloudflare/'] },
		{ name: 'githubcopilotvercelmcp', displayName: 'Vercel', example: localize('levelUp.connectors.vercel', "\"Why did the latest preview deployment fail?\""), files: ['vercel.json', '.vercel/project.json'], packages: ['vercel', '@vercel/'] },
		{ name: 'githubcopilotnetlifymcp', displayName: 'Netlify', example: localize('levelUp.connectors.netlify', "\"Why did the last deploy of the site fail?\""), files: ['netlify.toml'], packages: ['netlify-cli', '@netlify/'] },
		{ name: 'githubcopilotsupabasemcp', displayName: 'Supabase', example: localize('levelUp.connectors.supabase', "\"Add a profiles table to the database, with a row for each user.\""), files: ['supabase/config.toml'], packages: ['@supabase/'] },
		{ name: 'githubcopilotneonmcp', displayName: 'Neon', example: localize('levelUp.connectors.neon', "\"Create a branch of the database to try this migration on.\""), packages: ['@neondatabase/'] },
		{ name: 'githubcopilotplanetscalemcp', displayName: 'PlanetScale', example: localize('levelUp.connectors.planetscale', "\"Which queries were the slowest this week?\""), files: ['.pscale.yml'], packages: ['@planetscale/'] },
		{ name: 'githubcopilotsentrymcp', displayName: 'Sentry', example: localize('levelUp.connectors.sentry', "\"Which new errors are the most common since the last release?\""), files: ['sentry.properties', '.sentryclirc'], packages: ['@sentry/'] },
		{ name: 'githubcopilotlaunchdarklymcp', displayName: 'LaunchDarkly', example: localize('levelUp.connectors.launchdarkly', "\"Turn on the new checkout flag for internal users.\""), packages: ['@launchdarkly/', 'launchdarkly-js-client-sdk', 'launchdarkly-node-server-sdk', 'launchdarkly-react-client-sdk'] },
		{ name: 'githubcopilotstatsigmcp', displayName: 'Statsig', example: localize('levelUp.connectors.statsig', "\"How is the new checkout experiment doing?\""), packages: ['@statsig/', 'statsig-js', 'statsig-node', 'statsig-react'] },
		{ name: 'githubcopilotbuildkitemcp', displayName: 'Buildkite', example: localize('levelUp.connectors.buildkite', "\"Why did the last build on main fail?\""), files: ['.buildkite/pipeline.yml', '.buildkite/pipeline.yaml'] },
		{ name: 'adomcpserver', displayName: 'Azure DevOps', example: localize('levelUp.connectors.azureDevOps', "\"Which work items are assigned to me in this sprint?\""), files: ['azure-pipelines.yml', 'azure-pipelines.yaml'] },
		{ name: 'githubcopilotcypressmcp', displayName: 'Cypress', example: localize('levelUp.connectors.cypress', "\"Which tests failed in the last Cypress Cloud run, and why?\""), files: ['cypress.config.ts', 'cypress.config.js', 'cypress.config.mjs', 'cypress.json'], packages: ['cypress'] },
		{ name: 'githubcopilotsanitymcp', displayName: 'Sanity', example: localize('levelUp.connectors.sanity', "\"Find the blog posts that don't have a cover image.\""), files: ['sanity.config.ts', 'sanity.config.js', 'sanity.json'], packages: ['sanity'] },
		{ name: 'githubcopilotsemgrepmcp', displayName: 'Semgrep', example: localize('levelUp.connectors.semgrep', "\"Check this change for security issues.\""), files: ['.semgrep.yml', '.semgrep.yaml'] },
		{ name: 'githubcopilotalgoliamcp', displayName: 'Algolia', example: localize('levelUp.connectors.algolia', "\"Which searches found nothing this week?\""), packages: ['algoliasearch'] },
		{ name: 'githubcopilotclickhousemcp', displayName: 'ClickHouse', example: localize('levelUp.connectors.clickhouse', "\"Which tables take up the most space?\""), packages: ['@clickhouse/'] },
	];
}

interface IFolderContents {
	readonly folder: URI;
	/** Names of the files and folders at the root of the folder. */
	readonly names: ReadonlySet<string>;
	/** Packages that the folder's package.json depends on. */
	readonly packages: readonly string[];
}

/**
 * Finds the connectors for services that the workspace folders show signs of using, most relevant first, by a
 * file that a service's tools create or a package of the service. Only reads the folders' contents and their
 * package.json files, and never fails: a folder that can't be read is skipped.
 */
export async function detectWorkspaceConnectors(fileService: IFileService, folders: readonly URI[], token: CancellationToken): Promise<readonly IDetectedWorkspaceConnector[]> {
	const contents: IFolderContents[] = [];
	for (const folder of folders.slice(0, MAX_FOLDERS)) {
		const folderContents = await readFolder(fileService, folder);
		if (token.isCancellationRequested) {
			return [];
		}
		if (folderContents) {
			contents.push(folderContents);
		}
	}

	const detected: IDetectedWorkspaceConnector[] = [];
	for (const connector of getLevelUpWorkspaceConnectors()) {
		const evidence = await findEvidence(fileService, connector, contents);
		if (token.isCancellationRequested) {
			return [];
		}
		if (evidence) {
			detected.push({ connector, ...evidence });
		}
	}
	return detected;
}

async function findEvidence(fileService: IFileService, connector: ILevelUpWorkspaceConnector, contents: readonly IFolderContents[]): Promise<Omit<IDetectedWorkspaceConnector, 'connector'> | undefined> {
	for (const folderContents of contents) {
		for (const file of connector.files ?? []) {
			if (await hasFile(fileService, folderContents, file)) {
				return { evidence: file, evidenceKind: 'file' };
			}
		}
		const dependency = folderContents.packages.find(dependency => connector.packages?.some(pkg => pkg.endsWith('/') ? dependency.startsWith(pkg) : dependency === pkg));
		if (dependency) {
			return { evidence: dependency, evidenceKind: 'package' };
		}
	}
	return undefined;
}

async function readFolder(fileService: IFileService, folder: URI): Promise<IFolderContents | undefined> {
	try {
		const stat = await fileService.resolve(folder);
		const names = new Set(stat.children?.map(child => child.name));
		return { folder, names, packages: names.has('package.json') ? await readDependencies(fileService, joinPath(folder, 'package.json')) : [] };
	} catch {
		return undefined;
	}
}

async function readDependencies(fileService: IFileService, packageJson: URI): Promise<readonly string[]> {
	try {
		const content = await fileService.readFile(packageJson, { limits: { size: MAX_PACKAGE_JSON_SIZE } });
		const manifest: unknown = parse(content.value.toString());
		if (!manifest || typeof manifest !== 'object') {
			return [];
		}
		const { dependencies, devDependencies } = manifest as { dependencies?: unknown; devDependencies?: unknown };
		return [dependencies, devDependencies].flatMap(deps => deps && typeof deps === 'object' ? Object.keys(deps) : []);
	} catch {
		return [];
	}
}

async function hasFile(fileService: IFileService, contents: IFolderContents, path: string): Promise<boolean> {
	const [first, ...rest] = path.split('/');
	if (!contents.names.has(first)) {
		return false;
	}
	return !rest.length || fileService.exists(joinPath(contents.folder, path));
}
