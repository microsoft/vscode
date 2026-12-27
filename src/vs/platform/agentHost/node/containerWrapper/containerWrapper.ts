/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAppleContainerCli, ICommandResult } from './appleContainerCli.js';
import { devContainersCliCommands, devContainersCliOptions } from './devContainersCli.js';
import type { DockerEvent } from './dockerCLITypes.js';
import { flagOptions, getValue, getValues, hasFlag, IParsedArgs, parseArgs, UsageError, valueOptions } from './dockerArgs.js';
import { getContainerStartedDate, getContainerState, IAppleContainer, IAppleImage, IAppleVolume, toDockerContainer, toDockerContainerSummary, toDockerImage, toDockerImageName, toDockerVolume } from './dockerModel.js';
import { DockerFormat, GoTemplate, parseDockerFormat, TemplateError } from './goTemplate.js';
import { fromAppleLabels, IHostResources, toAppleBuildCommand, toAppleExecCommand, toAppleRunCommand } from './translateArgs.js';

export const containerWrapperName = 'VS Code Container Wrapper';
export const containerWrapperVersion = '0.1.0';

/** What the wrapper needs from its process, replaceable in tests. */
export interface IContainerWrapperHost {
	readonly cli: IAppleContainerCli;
	readonly resources: IHostResources & { readonly architecture: string };
	writeStdout(text: string): void;
	writeStderr(text: string): void;
	now(): number;
	/** Waits between the polls of `events`. */
	delay(milliseconds: number): Promise<void>;
}

/** How often `events` lists the containers to report their changes. */
export const eventsPollIntervalMs = 500;

class CommandError extends Error {
	constructor(message: string, readonly code = 1) {
		super(message);
	}
}

const globalOptions = [
	...valueOptions('--config', ['--context', '-c'], ['--host', '-H'], ['--log-level', '-l'], '--tlscacert', '--tlscert', '--tlskey'),
	...flagOptions(['--debug', '-D'], '--tls', '--tlsverify', ['--version', '-v'], '--help'),
];

/** Docker's management commands and their aliases, as the wrapper's top-level commands. */
const managementCommands: Record<string, Record<string, string[]>> = {
	container: { ls: ['ps'], list: ['ps'], ps: ['ps'], inspect: ['inspect', '--type', 'container'], run: ['run'], create: ['create'], start: ['start'], stop: ['stop'], rm: ['rm'], remove: ['rm'], kill: ['kill'], exec: ['exec'], logs: ['logs'] },
	image: { inspect: ['inspect', '--type', 'image'], pull: ['pull'], tag: ['tag'], build: ['build'], ls: ['images'], list: ['images'], rm: ['rmi'], remove: ['rmi'] },
};

/** Runs a Docker CLI command with Apple's `container` CLI and resolves to its exit code. */
export async function runContainerWrapper(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	try {
		const global = parseArgs(args, globalOptions, false);
		if (hasFlag(global, '--version')) {
			return await printShortVersion(host);
		}
		let [command, ...commandArgs] = global.positionals;
		if (!command || hasFlag(global, '--help')) {
			host.writeStdout(`Usage: docker [OPTIONS] COMMAND\n\n${containerWrapperName} runs Docker CLI commands with Apple's container CLI.\n`);
			return 0;
		}
		const management = managementCommands[command];
		if (management) {
			const [sub, ...subArgs] = commandArgs;
			const mapped = sub !== undefined ? management[sub] : undefined;
			if (!mapped) {
				throw new UsageError(`'docker ${command} ${sub ?? ''}' is not supported by the ${containerWrapperName}.`);
			}
			[command, ...commandArgs] = [...mapped, ...subArgs];
		}
		return await runCommand(command, commandArgs, host);
	} catch (error) {
		if (error instanceof UsageError || error instanceof TemplateError) {
			host.writeStderr(`${error instanceof TemplateError ? 'template: ' : ''}${error.message}\n`);
			return error instanceof UsageError ? 125 : 1;
		}
		if (error instanceof CommandError) {
			host.writeStderr(error.message.endsWith('\n') ? error.message : `${error.message}\n`);
			return error.code;
		}
		throw error;
	}
}

type CommandHandler = (args: readonly string[], host: IContainerWrapperHost) => Promise<number>;

/** The Docker commands that the wrapper runs, which include all that the Dev Containers CLI sends it. */
const commands = devContainersCliCommands({
	version,
	info,
	ps,
	inspect,
	run: (args, host) => run('run', args, host),
	create: (args, host) => run('create', args, host),
	start,
	stop,
	rm: remove,
	kill: signal,
	exec,
	logs,
	events,
	pull,
	tag,
	build,
	images,
	rmi: removeImages,
	volume,
	buildx: async () => {
		// The Dev Containers CLI then builds without BuildKit's named build contexts, which Apple's builder lacks.
		throw new CommandError(`docker buildx is not supported by the ${containerWrapperName}.`);
	},
	compose: async () => {
		throw new CommandError(`Docker Compose is not supported by the ${containerWrapperName}.`);
	},
} satisfies Record<string, CommandHandler>);

async function runCommand(command: string, args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const handler: CommandHandler | undefined = Object.prototype.hasOwnProperty.call(commands, command) ? commands[command as keyof typeof commands] : undefined;
	if (!handler) {
		throw new UsageError(`'docker ${command}' is not supported by the ${containerWrapperName}.`);
	}
	return handler(args, host);
}

function checked(result: ICommandResult): string {
	if (result.code !== 0) {
		throw new CommandError(result.stderr || `container exited with code ${result.code}`, result.code);
	}
	return result.stdout;
}

function reportIgnored(ignored: readonly string[], host: IContainerWrapperHost): void {
	for (const option of ignored) {
		host.writeStderr(`${containerWrapperName}: Ignoring ${option}, which Apple container does not support.\n`);
	}
}

function parseJsonArray<T>(stdout: string): T[] {
	const value: unknown = JSON.parse(stdout.trim() || '[]');
	return Array.isArray(value) ? value as T[] : [value as T];
}

/**
 * Lists the containers, without those of Apple's own plugins like its image builder, which Docker's internal containers
 * neither show, and with the labels that the wrapper escaped for Apple's CLI unescaped.
 */
async function listContainers(host: IContainerWrapperHost): Promise<IAppleContainer[]> {
	return parseJsonArray<IAppleContainer>(checked(await host.cli.run(['list', '--all', '--format', 'json'])))
		.filter(container => !container.configuration.labels?.['com.apple.container.plugin'])
		.map(container => container.configuration.labels ? { ...container, configuration: { ...container.configuration, labels: fromAppleLabels(container.configuration.labels) } } : container);
}

async function listVolumes(host: IContainerWrapperHost): Promise<IAppleVolume[]> {
	return parseJsonArray<IAppleVolume>(checked(await host.cli.run(['volume', 'list', '--format', 'json'])));
}

async function getAppleVersion(host: IContainerWrapperHost): Promise<string | undefined> {
	const result = await host.cli.run(['--version']);
	return result.code === 0 ? /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] : undefined;
}

/** `docker -v`, which the Dev Containers CLI checks for Podman and WSLc. Anything else is Docker to it. */
async function printShortVersion(host: IContainerWrapperHost): Promise<number> {
	const appleVersion = await getAppleVersion(host);
	host.writeStdout(`${containerWrapperName} version ${containerWrapperVersion}, ${appleVersion ? `Apple container version ${appleVersion}` : 'Apple container not found'}\n`);
	return 0;
}

/** Writes objects in a Docker `--format`, or with `render` when there is none. */
function writeFormatted(objects: readonly object[], format: DockerFormat | undefined, headers: object, render: () => string[][], host: IContainerWrapperHost): void {
	if (format?.kind === 'json') {
		host.writeStdout(objects.map(object => `${JSON.stringify(object)}\n`).join(''));
	} else if (format?.kind === 'template') {
		host.writeStdout(objects.map(object => `${format.template.execute(object)}\n`).join(''));
	} else if (format?.kind === 'table' && format.template) {
		const template = format.template;
		host.writeStdout(formatTable([headers, ...objects].map(object => template.execute(object).split('\t'))));
	} else {
		host.writeStdout(formatTable(render()));
	}
}

/** Aligns the columns of rows like Docker's tables, with three spaces between them. */
function formatTable(rows: readonly (readonly string[])[]): string {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, i) => widths[i] = Math.max(widths[i] ?? 0, cell.length));
	}
	return rows.map(row => `${row.map((cell, i) => i === row.length - 1 ? cell : cell.padEnd(widths[i] + 3)).join('')}\n`).join('');
}

function parseFormat(parsed: IParsedArgs): DockerFormat | undefined {
	const format = getValue(parsed, '--format');
	return format ? parseDockerFormat(format) : undefined;
}

async function version(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('version', valueOptions(['--format', '-f'])));
	const appleVersion = await getAppleVersion(host);
	const object = {
		Client: { Platform: { Name: containerWrapperName }, Version: containerWrapperVersion, Os: 'darwin', Arch: host.resources.architecture },
		Server: appleVersion ? { Platform: { Name: 'Apple container' }, Version: appleVersion, Os: 'linux', Arch: host.resources.architecture } : null,
	};
	const format = getValue(parsed, '--format');
	if (format) {
		host.writeStdout(`${format === 'json' ? JSON.stringify(object) : new GoTemplate(format).execute(object)}\n`);
	} else {
		host.writeStdout(`Client: ${containerWrapperName}\n Version: ${containerWrapperVersion}\n\nServer: Apple container\n Version: ${appleVersion ?? 'not found'}\n`);
	}
	return appleVersion ? 0 : 1;
}

async function info(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('info', valueOptions(['--format', '-f'])));
	const containers = await listContainers(host);
	const object = {
		Name: 'Apple container',
		ServerVersion: await getAppleVersion(host),
		OperatingSystem: 'Apple container',
		OSType: 'linux',
		Architecture: host.resources.architecture === 'arm64' ? 'aarch64' : host.resources.architecture,
		NCPU: host.resources.cpus,
		MemTotal: host.resources.memoryBytes,
		Containers: containers.length,
		ContainersRunning: containers.filter(container => getContainerState(container) === 'running').length,
		Runtimes: { 'container-runtime-linux': {} },
		SecurityOptions: [],
	};
	const format = getValue(parsed, '--format');
	host.writeStdout(`${format ? (format === 'json' ? JSON.stringify(object) : new GoTemplate(format).execute(object)) : JSON.stringify(object, null, 4)}\n`);
	return 0;
}

/** Docker's `--filter key=value` options as lists of values per key. */
function parseFilters(parsed: IParsedArgs, keys: readonly string[]): Map<string, string[]> {
	const filters = new Map<string, string[]>();
	for (const filter of getValues(parsed, '--filter')) {
		const equals = filter.indexOf('=');
		const key = equals === -1 ? filter : filter.slice(0, equals);
		if (!keys.includes(key)) {
			throw new UsageError(`invalid filter '${key}'`);
		}
		filters.set(key, [...filters.get(key) ?? [], equals === -1 ? '' : filter.slice(equals + 1)]);
	}
	return filters;
}

/** Whether labels match all `label=key` and `label=key=value` filters. */
function matchesLabels(labels: Readonly<Record<string, string>>, filters: readonly string[] | undefined): boolean {
	return (filters ?? []).every(filter => {
		const equals = filter.indexOf('=');
		return equals === -1 ? Object.prototype.hasOwnProperty.call(labels, filter) : labels[filter.slice(0, equals)] === filter.slice(equals + 1);
	});
}

function matchesContainer(container: IAppleContainer, filters: Map<string, string[]>): boolean {
	const any = (key: string, matches: (value: string) => boolean) => !filters.has(key) || filters.get(key)!.some(matches);
	return matchesLabels(container.configuration.labels ?? {}, filters.get('label'))
		&& any('status', status => getContainerState(container) === status)
		&& any('id', id => container.id.startsWith(id))
		&& any('name', name => container.id.includes(name.replace(/^\//, '')));
}

const containerSummaryHeaders = {
	ID: 'CONTAINER ID', Image: 'IMAGE', Command: 'COMMAND', CreatedAt: 'CREATED AT', RunningFor: 'CREATED', Ports: 'PORTS', State: 'STATE', Status: 'STATUS',
	Size: 'SIZE', Names: 'NAMES', Labels: 'LABELS', Mounts: 'MOUNTS', Networks: 'NETWORKS', LocalVolumes: 'LOCAL VOLUMES', Label: () => 'LABEL',
};

async function ps(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('ps', [
		...flagOptions(['--all', '-a'], ['--quiet', '-q'], '--no-trunc', ['--size', '-s'], ['--latest', '-l']),
		...valueOptions(['--filter', '-f'], '--format', ['--last', '-n']),
	]));
	const filters = parseFilters(parsed, ['label', 'status', 'id', 'name']);
	const last = hasFlag(parsed, '--latest') ? 1 : Number(getValue(parsed, '--last') ?? -1);
	const all = hasFlag(parsed, '--all') || filters.has('status') || last > 0;
	let containers = (await listContainers(host))
		.filter(container => (all || getContainerState(container) === 'running') && matchesContainer(container, filters))
		.sort((a, b) => (b.configuration.creationDate ?? '').localeCompare(a.configuration.creationDate ?? ''));
	if (last > 0) {
		containers = containers.slice(0, last);
	}
	if (hasFlag(parsed, '--quiet')) {
		host.writeStdout(containers.map(container => `${container.id}\n`).join(''));
		return 0;
	}
	const summaries = containers.map(container => toDockerContainerSummary(container, host.now()));
	writeFormatted(summaries, parseFormat(parsed), containerSummaryHeaders, () => [
		['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'PORTS', 'NAMES'],
		...summaries.map(s => [s.ID, s.Image, s.Command, s.RunningFor, s.Status, s.Ports, s.Names]),
	], host);
	return 0;
}

/** Finds a container by its ID (Apple's container name) or a unique prefix of it, like Docker. */
function findContainer(containers: readonly IAppleContainer[], name: string): IAppleContainer | undefined {
	const exact = containers.find(container => container.id === name.replace(/^\//, ''));
	if (exact) {
		return exact;
	}
	const matches = containers.filter(container => container.id.startsWith(name));
	return matches.length === 1 ? matches[0] : undefined;
}

async function inspectImage(name: string, host: IContainerWrapperHost): Promise<object | undefined> {
	const result = await host.cli.run(['image', 'inspect', name]);
	if (result.code !== 0) {
		if (/No such image/.test(result.stderr)) {
			return undefined;
		}
		checked(result);
	}
	const [image] = parseJsonArray<IAppleImage>(result.stdout);
	return image && toDockerImage(image, host.resources.architecture);
}

async function inspect(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('inspect', [...valueOptions(['--format', '-f'], '--type'), ...flagOptions(['--size', '-s'])]));
	const type = getValue(parsed, '--type');
	if (type !== undefined && !['container', 'image', 'volume'].includes(type)) {
		throw new UsageError(`"${type}" is not a valid value for --type`);
	}
	if (!parsed.positionals.length) {
		throw new UsageError('"docker inspect" requires at least 1 argument.');
	}
	const format = getValue(parsed, '--format');
	const template = format && format !== 'json' ? new GoTemplate(format) : undefined;
	let containers: IAppleContainer[] | undefined;
	let volumes: IAppleVolume[] | undefined;
	const found: object[] = [];
	const errors: string[] = [];
	for (const name of parsed.positionals) {
		let object: object | undefined;
		if (!type || type === 'container') {
			containers ??= await listContainers(host);
			const container = findContainer(containers, name);
			object = container && toDockerContainer(container);
		}
		if (!object && (!type || type === 'image')) {
			object = await inspectImage(name, host);
		}
		if (!object && (!type || type === 'volume')) {
			volumes ??= await listVolumes(host);
			const volume = volumes.find(v => v.configuration.name === name);
			object = volume && toDockerVolume(volume);
		}
		if (object) {
			found.push(object);
		} else {
			errors.push(`Error: No such ${type ?? 'object'}: ${name}`);
		}
	}
	if (template) {
		host.writeStdout(found.map(object => `${template.execute(object)}\n`).join(''));
	} else {
		host.writeStdout(`${JSON.stringify(found, null, 4)}\n`);
	}
	if (errors.length) {
		throw new CommandError(errors.join('\n'));
	}
	return 0;
}

async function run(command: 'run' | 'create', args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const apple = toAppleRunCommand(command, args, host.resources);
	reportIgnored(apple.ignored, host);
	if (apple.detach) {
		const result = await host.cli.run(apple.args);
		host.writeStdout(checked(result));
		return 0;
	}
	return host.cli.passthrough(apple.args, { stdin: apple.interactive, signals: apple.sigProxy ? 'forward' : 'detach' });
}

/**
 * Runs a command for each container and prints the containers, like `docker start` and `docker stop`. With `ignoreMissing`,
 * containers that don't exist are left out, as `docker rm --force` does.
 */
async function eachContainer(command: string, names: readonly string[], appleOptions: readonly string[], host: IContainerWrapperHost, ignoreMissing = false): Promise<number> {
	if (!names.length) {
		throw new UsageError(`"docker ${command}" requires at least 1 argument.`);
	}
	const errors: string[] = [];
	for (const name of names) {
		const result = await host.cli.run([command, ...appleOptions, name]);
		if (result.code === 0) {
			host.writeStdout(`${name}\n`);
		} else if (!(ignoreMissing && /No such container/.test(result.stderr))) {
			errors.push(result.stderr.trim());
		}
	}
	if (errors.length) {
		throw new CommandError(errors.join('\n'));
	}
	return 0;
}

async function start(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('start', [...flagOptions(['--attach', '-a'], ['--interactive', '-i']), ...valueOptions('--detach-keys')]));
	return eachContainer('start', parsed.positionals, [], host);
}

async function stop(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('stop', valueOptions(['--time', '-t', '--timeout'], ['--signal', '-s'])));
	const time = getValue(parsed, '--time');
	const signal = getValue(parsed, '--signal');
	return eachContainer('stop', parsed.positionals, [...time !== undefined ? ['--time', time] : [], ...signal ? ['--signal', signal] : []], host);
}

async function remove(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('rm', flagOptions(['--force', '-f'], ['--volumes', '-v'], ['--link', '-l'])));
	const force = hasFlag(parsed, '--force');
	return eachContainer('delete', parsed.positionals, force ? ['--force'] : [], host, force);
}

async function signal(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, valueOptions(['--signal', '-s']));
	return eachContainer('kill', parsed.positionals, ['--signal', getValue(parsed, '--signal') ?? 'KILL'], host);
}

async function exec(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const apple = toAppleExecCommand(args);
	reportIgnored(apple.ignored, host);
	return host.cli.passthrough(apple.args, { stdin: apple.interactive, signals: 'forward' });
}

async function logs(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, [...flagOptions(['--follow', '-f'], ['--timestamps', '-t'], '--details'), ...valueOptions(['--tail', '-n'], '--since', '--until')]);
	if (parsed.positionals.length !== 1) {
		throw new UsageError('"docker logs" requires exactly 1 argument.');
	}
	const tail = getValue(parsed, '--tail');
	return host.cli.passthrough(['logs', ...hasFlag(parsed, '--follow') ? ['--follow'] : [], ...tail && tail !== 'all' ? ['-n', tail] : [], parsed.positionals[0]], { stdin: false, signals: 'forward' });
}

/** A Docker event of a container, as `docker events --format '{{json .}}'` prints it. */
function toDockerEvent(action: string, container: IAppleContainer, now: number) {
	const image = toDockerImageName(container.configuration.image?.reference ?? '');
	const event = {
		status: action,
		id: container.id,
		from: image,
		Type: 'container',
		Action: action,
		Actor: { ID: container.id, Attributes: { ...container.configuration.labels, image, name: container.id } },
		scope: 'local',
		time: Math.floor(now / 1000),
		timeNano: now * 1e6,
	};
	// The Dev Containers CLI reads these fields, so this fails to compile when it reads one that is missing.
	return event satisfies DockerEvent;
}

/**
 * Apple's CLI has no events, so `docker events` lists the containers every {@link eventsPollIntervalMs} and reports the
 * `create`, `start`, `die` and `destroy` events of their changes. It runs until it is stopped.
 */
async function events(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('events', valueOptions(['--filter', '-f'], '--format', '--since', '--until')));
	const filters = parseFilters(parsed, ['event', 'container', 'label', 'type', 'image']);
	const format = getValue(parsed, '--format');
	const template = format && format !== 'json' ? new GoTemplate(format) : undefined;
	const report = (action: string, container: IAppleContainer) => {
		const event = toDockerEvent(action, container, host.now());
		const matches = (key: string, value: (filter: string) => boolean) => !filters.has(key) || filters.get(key)!.some(value);
		if (matches('event', filter => filter === action) && matches('type', filter => filter === 'container') && matches('container', filter => container.id === filter || container.id.startsWith(filter))
			&& matches('image', filter => event.from === filter) && matchesLabels(container.configuration.labels ?? {}, filters.get('label'))) {
			host.writeStdout(`${template ? template.execute(event) : format === 'json' ? JSON.stringify(event) : `${new Date(host.now()).toISOString()} container ${action} ${container.id} (image=${event.from}, name=${container.id})`}\n`);
		}
	};
	// A container that is created or started while the first list runs is already in it, so its events are reported from
	// the time of subscribing. Apple's dates have whole seconds, so that includes the second before subscribing.
	const subscribed = Math.floor(host.now() / 1000) * 1000;
	const isSinceSubscribed = (date: string | undefined) => date !== undefined && Date.parse(date) >= subscribed;
	let initial: IAppleContainer[] | undefined;
	while (!initial) {
		try {
			initial = await listContainers(host);
		} catch {
			// Like the polls below, as the Dev Containers CLI keeps waiting for the start event while `run` runs.
			await host.delay(eventsPollIntervalMs);
		}
	}
	for (const container of initial) {
		if (isSinceSubscribed(container.configuration.creationDate)) {
			report('create', container);
		}
		if (getContainerState(container) === 'running' && isSinceSubscribed(getContainerStartedDate(container))) {
			report('start', container);
		}
	}
	let previous = new Map(initial.map(container => [container.id, container]));
	for (; ;) {
		await host.delay(eventsPollIntervalMs);
		let current: Map<string, IAppleContainer>;
		try {
			current = new Map((await listContainers(host)).map(container => [container.id, container]));
		} catch {
			// Apple's service may be busy, e.g. while it starts a container; the next poll reports what changed.
			continue;
		}
		for (const container of current.values()) {
			const before = previous.get(container.id);
			if (!before) {
				report('create', container);
			}
			const running = getContainerState(container) === 'running';
			const wasRunning = before !== undefined && getContainerState(before) === 'running';
			if (running && (!wasRunning || getContainerStartedDate(container) !== getContainerStartedDate(before))) {
				report('start', container);
			} else if (!running && wasRunning) {
				report('die', container);
			}
		}
		for (const container of previous.values()) {
			if (!current.has(container.id)) {
				if (getContainerState(container) === 'running') {
					report('die', container);
				}
				report('destroy', container);
			}
		}
		previous = current;
	}
}

async function pull(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('pull', [...flagOptions(['--all-tags', '-a'], ['--quiet', '-q'], '--disable-content-trust'), ...valueOptions('--platform')]));
	if (parsed.positionals.length !== 1) {
		throw new UsageError('"docker pull" requires exactly 1 argument.');
	}
	const platform = getValue(parsed, '--platform');
	return host.cli.passthrough(['image', 'pull', '--progress', hasFlag(parsed, '--quiet') ? 'none' : 'plain', ...platform ? ['--platform', platform] : [], parsed.positionals[0]], { stdin: false, signals: 'forward' });
}

async function tag(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, devContainersCliOptions('tag', []));
	if (parsed.positionals.length !== 2) {
		throw new UsageError('"docker tag" requires exactly 2 arguments.');
	}
	checked(await host.cli.run(['image', 'tag', ...parsed.positionals]));
	return 0;
}

async function build(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const apple = toAppleBuildCommand(args);
	reportIgnored(apple.ignored, host);
	return host.cli.passthrough(apple.args, { stdin: false, signals: 'forward' });
}

async function images(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, [...flagOptions(['--all', '-a'], ['--quiet', '-q'], '--no-trunc', '--digests'), ...valueOptions(['--filter', '-f'], '--format')]);
	const appleImages = parseJsonArray<IAppleImage>(checked(await host.cli.run(['image', 'list', '--format', 'json'])));
	const summaries = appleImages.map(image => {
		const name = toDockerImageName(image.configuration.name);
		const separator = name.lastIndexOf(':');
		const hasTag = separator > name.lastIndexOf('/');
		return { ID: image.id.slice(0, 12), Repository: hasTag ? name.slice(0, separator) : name, Tag: hasTag ? name.slice(separator + 1) : '<none>', CreatedAt: image.configuration.creationDate ?? '', Digest: image.configuration.descriptor?.digest ?? '' };
	});
	if (hasFlag(parsed, '--quiet')) {
		host.writeStdout(summaries.map(summary => `${summary.ID}\n`).join(''));
		return 0;
	}
	writeFormatted(summaries, parseFormat(parsed), { ID: 'IMAGE ID', Repository: 'REPOSITORY', Tag: 'TAG', CreatedAt: 'CREATED AT', Digest: 'DIGEST' }, () => [
		['REPOSITORY', 'TAG', 'IMAGE ID', 'CREATED'],
		...summaries.map(s => [s.Repository, s.Tag, s.ID, s.CreatedAt]),
	], host);
	return 0;
}

async function removeImages(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const parsed = parseArgs(args, flagOptions(['--force', '-f'], '--no-prune'));
	if (!parsed.positionals.length) {
		throw new UsageError('"docker rmi" requires at least 1 argument.');
	}
	checked(await host.cli.run(['image', 'delete', ...hasFlag(parsed, '--force') ? ['--force'] : [], ...parsed.positionals]));
	host.writeStdout(parsed.positionals.map(name => `Untagged: ${name}\n`).join(''));
	return 0;
}

const volumeHeaders = { Name: 'VOLUME NAME', Driver: 'DRIVER', Mountpoint: 'MOUNTPOINT', Scope: 'SCOPE', CreatedAt: 'CREATED AT', Labels: 'LABELS', Options: 'OPTIONS' };

async function volume(args: readonly string[], host: IContainerWrapperHost): Promise<number> {
	const [command, ...commandArgs] = args;
	switch (command) {
		case 'ls':
		case 'list': {
			const parsed = parseArgs(commandArgs, [...flagOptions(['--quiet', '-q']), ...valueOptions(['--filter', '-f'], '--format')]);
			const filters = parseFilters(parsed, ['label', 'name', 'dangling', 'driver']);
			const volumes = (await listVolumes(host)).map(toDockerVolume).filter(v => matchesLabels(v.Labels, filters.get('label'))
				&& (!filters.has('name') || filters.get('name')!.some(name => v.Name.includes(name)))
				&& (!filters.has('driver') || filters.get('driver')!.includes(v.Driver)));
			if (hasFlag(parsed, '--quiet')) {
				host.writeStdout(volumes.map(v => `${v.Name}\n`).join(''));
				return 0;
			}
			const summaries = volumes.map(v => ({ ...v, Labels: Object.entries(v.Labels).map(([key, value]) => `${key}=${value}`).join(',') }));
			writeFormatted(summaries, parseFormat(parsed), volumeHeaders, () => [['DRIVER', 'VOLUME NAME'], ...summaries.map(v => [v.Driver, v.Name])], host);
			return 0;
		}
		case 'inspect':
			return inspect(['--type', 'volume', ...commandArgs], host);
		case 'create': {
			const parsed = parseArgs(commandArgs, valueOptions(['--driver', '-d'], '--label', ['--opt', '-o'], '--name'));
			const name = parsed.positionals[0] ?? getValue(parsed, '--name');
			if (!name) {
				throw new UsageError('Apple container volumes need a name.');
			}
			const driver = getValue(parsed, '--driver');
			if (driver && driver !== 'local') {
				throw new CommandError(`Apple container does not support the volume driver ${driver}.`);
			}
			const result = await host.cli.run(['volume', 'create', ...getValues(parsed, '--label').flatMap(label => ['--label', label]), ...getValues(parsed, '--opt').flatMap(opt => ['--opt', opt]), name]);
			// Docker returns an existing volume, unchanged, which callers that create volumes concurrently rely on. Apple fails.
			if (result.code !== 0 && !(await listVolumes(host)).some(existing => existing.configuration.name === name)) {
				checked(result);
			}
			host.writeStdout(`${name}\n`);
			return 0;
		}
		case 'rm':
		case 'remove': {
			const parsed = parseArgs(commandArgs, flagOptions(['--force', '-f']));
			if (!parsed.positionals.length) {
				throw new UsageError('"docker volume rm" requires at least 1 argument.');
			}
			const errors: string[] = [];
			for (const name of parsed.positionals) {
				const result = await host.cli.run(['volume', 'delete', name]);
				if (result.code === 0) {
					host.writeStdout(`${name}\n`);
				} else if (!(hasFlag(parsed, '--force') && /no such volume/.test(result.stderr))) {
					errors.push(result.stderr.trim());
				}
			}
			if (errors.length) {
				throw new CommandError(errors.join('\n'));
			}
			return 0;
		}
		default:
			throw new UsageError(`'docker volume ${command ?? ''}' is not supported by the ${containerWrapperName}.`);
	}
}
