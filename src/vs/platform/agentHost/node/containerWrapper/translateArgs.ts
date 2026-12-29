/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { devContainersCliOptions } from './devContainersCli.js';
import { flagOptions, getValue, hasFlag, isFlagSet, parseArgs, UsageError, valueOptions, withLastFlags } from './dockerArgs.js';

/** Resources of the host that new containers get a share of, see {@link getDefaultResources}. */
export interface IHostResources {
	readonly memoryBytes: number;
	readonly cpus: number;
}

/** A Docker command converted to Apple's `container` CLI. */
export interface IAppleCommand {
	readonly args: readonly string[];
	/** Docker options that Apple's CLI does not support and that were left out. */
	readonly ignored: readonly string[];
}

export interface IAppleRunCommand extends IAppleCommand {
	readonly detach: boolean;
	readonly interactive: boolean;
	/** Whether the wrapper forwards signals to the container, which `--sig-proxy=false` turns off. */
	readonly sigProxy: boolean;
}

const runOptions = devContainersCliOptions('run', [
	...valueOptions('--add-host', '--annotation', ['--attach', '-a'], '--blkio-weight', '--blkio-weight-device', '--cap-add', '--cap-drop', '--cgroup-parent', '--cgroupns',
		'--cidfile', '--cpu-period', '--cpu-quota', '--cpu-rt-period', '--cpu-rt-runtime', ['--cpu-shares', '-c'], '--cpus', '--cpuset-cpus', '--cpuset-mems', '--detach-keys',
		'--device', '--device-cgroup-rule', '--device-read-bps', '--device-read-iops', '--device-write-bps', '--device-write-iops', '--dns', '--dns-option', '--dns-search',
		'--domainname', '--entrypoint', ['--env', '-e'], '--env-file', '--expose', '--gpus', '--group-add', '--health-cmd', '--health-interval', '--health-retries',
		'--health-start-interval', '--health-start-period', '--health-timeout', ['--hostname', '-h'], '--ip', '--ip6', '--ipc', '--isolation', '--kernel-memory',
		['--label', '-l'], '--label-file', '--link', '--link-local-ip', '--log-driver', '--log-opt', '--mac-address', ['--memory', '-m'], '--memory-reservation',
		'--memory-swap', '--memory-swappiness', '--mount', '--name', ['--network', '--net'], ['--network-alias', '--net-alias'], '--oom-score-adj', '--pid', '--pids-limit',
		'--platform', ['--publish', '-p'], '--pull', '--restart', '--runtime', '--security-opt', '--shm-size', '--stop-signal', '--stop-timeout', '--storage-opt', '--sysctl',
		'--tmpfs', '--ulimit', ['--user', '-u'], '--userns', '--uts', ['--volume', '-v'], '--volume-driver', '--volumes-from', ['--workdir', '-w']),
	...flagOptions(['--detach', '-d'], '--disable-content-trust', '--init', ['--interactive', '-i'], '--no-healthcheck', '--oom-kill-disable', '--privileged',
		['--publish-all', '-P'], ['--quiet', '-q'], '--read-only', '--rm', '--sig-proxy', ['--tty', '-t'], '--use-api-socket'),
]);

/** Options that Apple's CLI takes with the same name and meaning. */
const sameRunOptions = new Set(['--cap-add', '--cap-drop', '--cidfile', '--dns', '--dns-option', '--dns-search', '--entrypoint', '--env', '--env-file', '--memory',
	'--name', '--platform', '--publish', '--shm-size', '--ulimit', '--user', '--workdir']);

/** Boolean options that Apple's CLI takes with the same name and meaning. */
const sameRunFlags = new Set(['--init', '--read-only', '--rm', '--interactive', '--tty', '--detach']);

/** Options that the wrapper handles itself or that have no effect for it. */
const consumedRunOptions = new Set(['--attach', '--sig-proxy', '--quiet', '--disable-content-trust', '--detach-keys']);

/** Options that would silently change what runs, so they fail rather than being left out. */
const unsupportedRunOptions = new Set(['--volumes-from', '--link', '--gpus']);

/**
 * The memory and CPUs of a new container that does not ask for them: a quarter of the host's memory (at least 2 and at most
 * 8 GiB), and all its CPUs. Each container is a VM that doesn't return memory freed inside it to the host until it restarts,
 * so unlike Docker Desktop's one VM for all containers, every container gets its own share. Idle CPUs cost nearly nothing.
 */
export function getDefaultResources(host: IHostResources): { readonly memory: string; readonly cpus: string } {
	const gibibytes = Math.min(8, Math.max(2, Math.floor(host.memoryBytes / 4 / 2 ** 30)));
	return { memory: `${gibibytes}G`, cpus: String(Math.max(1, host.cpus)) };
}

/** Splits a Docker `--mount` value into its comma-separated fields, which may be quoted like CSV, e.g. `"source=/a,b"`. */
function splitMountFields(mount: string): string[] {
	const fields: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < mount.length; i++) {
		const char = mount[i];
		if (char === '"') {
			if (quoted && mount[i + 1] === '"') {
				field += '"';
				i++;
			} else {
				quoted = !quoted;
			}
		} else if (char === ',' && !quoted) {
			fields.push(field);
			field = '';
		} else {
			field += char;
		}
	}
	fields.push(field);
	return fields;
}

/**
 * Converts a Docker `--mount` value: Apple's CLI rejects Docker's `consistency` and other keys that it has no use for.
 * Apple's `--mount` splits at every comma and has no quoting, so a mount with a comma in its paths becomes a `--volume`.
 */
export function toAppleMount(mount: string): { readonly option: '--mount' | '--volume'; readonly value: string; readonly ignored: readonly string[] } {
	const ignored: string[] = [];
	const fields = splitMountFields(mount).filter(field => {
		const key = field.split('=')[0].trim().toLowerCase();
		if (['type', 'source', 'src', 'target', 'dst', 'destination', 'readonly', 'ro'].includes(key)) {
			return true;
		}
		// Leaving these out would mount other content, e.g. a whole volume rather than its subfolder.
		if (['volume-subpath', 'image-subpath', 'volume-driver', 'volume-opt'].includes(key)) {
			throw new UsageError(`--mount ${key} is not supported by Apple container.`);
		}
		// Hints and defaults like `consistency=cached` and `bind-propagation` don't change what the mount contains.
		if (!['consistency', 'bind-propagation', 'volume-nocopy', 'bind-nonrecursive'].includes(key)) {
			ignored.push(`--mount ${key}`);
		}
		return false;
	}).map(field => /^(?:readonly|ro)=(?:true|1)$/i.test(field) ? 'readonly' : field)
		.filter(field => !/^(?:readonly|ro)=(?:false|0)$/i.test(field));
	if (!fields.some(field => field.includes(','))) {
		return { option: '--mount', value: fields.join(','), ignored };
	}
	const values = new Map(fields.map(field => {
		const separator = field.indexOf('=');
		return separator < 0 ? [field.toLowerCase(), ''] : [field.slice(0, separator).trim().toLowerCase(), field.slice(separator + 1)];
	}));
	const source = values.get('source') ?? values.get('src');
	const target = values.get('target') ?? values.get('dst') ?? values.get('destination');
	// `--volume` separates its paths and options with colons.
	if (!source || !target || source.includes(':') || target.includes(':')) {
		throw new UsageError(`Apple container cannot mount ${mount}: its paths contain a comma and are missing or contain a colon.`);
	}
	return { option: '--volume', value: [source, target, ...values.has('readonly') || values.has('ro') ? ['ro'] : []].join(':'), ignored };
}

/**
 * Whether a `--security-opt` value only turns off one of Docker's default restrictions, e.g. `seccomp=unconfined`. Apple's
 * CLI has no security options, so the wrapper leaves these out with a warning, but rejects the others, like a seccomp
 * profile or `no-new-privileges`, rather than running a container without a restriction that it asks for.
 */
function relaxesDockerDefaults(securityOpt: string): boolean {
	// The value is all of the rest, also when it has another separator, like a profile `unconfined:profile.json`.
	const separator = securityOpt.search(/[=:]/);
	const key = separator < 0 ? securityOpt : securityOpt.substring(0, separator);
	const value = separator < 0 ? undefined : securityOpt.substring(separator + 1);
	return (['seccomp', 'apparmor', 'systempaths'].includes(key) && value === 'unconfined')
		|| (key === 'label' && value === 'disable')
		|| (key === 'no-new-privileges' && value === 'false');
}

/** Converts a Docker `--volume` value, keeping only the `ro` option of its Docker and SELinux options. */
export function toAppleVolume(volume: string): string {
	const parts = volume.split(':');
	if (parts.length < 3) {
		return volume;
	}
	const options = parts[parts.length - 1].split(',');
	const readOnly = options.includes('ro');
	return [...parts.slice(0, -1), ...readOnly ? ['ro'] : []].join(':');
}

/**
 * The label that lists, as a JSON array, the keys of the container labels whose values {@link toAppleLabel} escaped, so
 * {@link fromAppleLabels} unescapes only those, and not the labels of containers that the wrapper didn't create.
 */
const escapedLabelsKey = 'vscode.container-wrapper.escaped-labels';

/**
 * Converts a Docker `--label` of a container. Apple's `run` and `create` reject a label whose value contains `=`, and drop
 * a trailing one, so such a value is escaped, e.g. the Dev Containers CLI's `devcontainer.metadata`, which has the
 * configuration's commands and mounts.
 */
function toAppleLabel(label: string): { readonly key: string; readonly label: string; readonly escaped: boolean } {
	const separator = label.indexOf('=');
	const key = separator === -1 ? label : label.slice(0, separator);
	const value = label.slice(separator + 1);
	if (separator === -1 || !value.includes('=')) {
		return { key, label, escaped: false };
	}
	return { key, label: `${key}=${value.replace(/%/g, '%25').replace(/=/g, '%3D')}`, escaped: true };
}

function parseEscapedLabelKeys(value: string | undefined): readonly string[] | undefined {
	try {
		const keys: unknown = value !== undefined ? JSON.parse(value) : undefined;
		return Array.isArray(keys) && keys.every(key => typeof key === 'string') ? keys : undefined;
	} catch {
		return undefined;
	}
}

/** The labels of a container as Docker's `--label`s gave them, unescaping the values that the wrapper escaped. */
export function fromAppleLabels(labels: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
	const escapedKeys = parseEscapedLabelKeys(labels[escapedLabelsKey]);
	if (!escapedKeys) {
		return labels;
	}
	const unescaped = { ...labels };
	delete unescaped[escapedLabelsKey];
	for (const key of escapedKeys) {
		if (Object.prototype.hasOwnProperty.call(unescaped, key)) {
			unescaped[key] = unescaped[key].replace(/%3D|%25/g, escape => escape === '%3D' ? '=' : '%');
		}
	}
	return unescaped;
}

/**
 * Converts the arguments of `docker run` or `docker create` to those of `container run` or `container create`. Options that
 * Apple's CLI lacks are left out and reported; a container that asks for no memory or CPUs gets {@link getDefaultResources}.
 */
export function toAppleRunCommand(command: 'run' | 'create', dockerArgs: readonly string[], host: IHostResources): IAppleRunCommand {
	const parsed = parseArgs(dockerArgs, runOptions, false);
	const [image, ...containerArgs] = parsed.positionals;
	if (!image) {
		throw new UsageError(`"docker ${command}" requires at least 1 argument.`);
	}
	const args: string[] = [command];
	const ignored: string[] = [];
	/** Whether the last value of each label was escaped, which Apple's CLI keeps of a repeated label. */
	const escapedLabels = new Map<string, boolean>();
	for (const { name, value } of withLastFlags(parsed)) {
		if (consumedRunOptions.has(name)) {
			continue;
		}
		if (unsupportedRunOptions.has(name)) {
			throw new UsageError(`${name} is not supported by Apple container.`);
		}
		if (sameRunOptions.has(name)) {
			args.push(name, value!);
			continue;
		}
		if (sameRunFlags.has(name)) {
			if (isFlagSet(value) && !(command === 'create' && name === '--detach')) {
				args.push(name);
			}
			continue;
		}
		switch (name) {
			case '--mount': {
				const converted = toAppleMount(value!);
				ignored.push(...converted.ignored);
				args.push(converted.option, converted.value);
				break;
			}
			case '--volume':
				args.push('--volume', toAppleVolume(value!));
				break;
			case '--label': {
				const converted = toAppleLabel(value!);
				escapedLabels.set(converted.key, converted.escaped);
				args.push('--label', converted.label);
				break;
			}
			case '--tmpfs':
				// Apple's CLI takes Docker's mount options after the path, e.g. `ro,noexec,size=64m`.
				args.push('--tmpfs', value!);
				break;
			case '--cpus':
				// Each container is a VM with a whole number of CPUs.
				args.push('--cpus', String(Math.max(1, Math.ceil(Number(value)))));
				break;
			case '--network':
				// Docker's default network is Apple's default network, and both use `none` for no network; Apple has no host network.
				if (value !== 'bridge' && value !== 'default') {
					if (value === 'host') {
						ignored.push(`--network ${value}`);
					} else {
						args.push('--network', value!);
					}
				}
				break;
			case '--domainname':
				args.push('--dns-domain', value!);
				break;
			case '--security-opt':
				if (!relaxesDockerDefaults(value!)) {
					throw new UsageError(`--security-opt ${value} is not supported by Apple container.`);
				}
				ignored.push(name);
				break;
			case '--runtime':
				// Apple's runtime handlers differ from Docker's, so another runtime, e.g. for stronger isolation, can't be used.
				if (value !== 'runc' && value !== 'io.containerd.runc.v2') {
					throw new UsageError(`--runtime ${value} is not supported by Apple container.`);
				}
				break;
			case '--privileged':
				// Apple's containers have no privileged mode; all capabilities come closest.
				if (isFlagSet(value)) {
					ignored.push('--privileged (added all capabilities instead)');
					args.push('--cap-add', 'ALL');
				}
				break;
			default:
				ignored.push(name);
		}
	}
	const escapedKeys = [...escapedLabels].filter(([, escaped]) => escaped).map(([key]) => key);
	if (escapedKeys.length) {
		// Label keys have no '=', so neither has their JSON.
		args.push('--label', `${escapedLabelsKey}=${JSON.stringify(escapedKeys)}`);
	}
	if (getValue(parsed, '--memory') === undefined || getValue(parsed, '--cpus') === undefined) {
		const defaults = getDefaultResources(host);
		if (getValue(parsed, '--memory') === undefined) {
			args.push('--memory', defaults.memory);
		}
		if (getValue(parsed, '--cpus') === undefined) {
			args.push('--cpus', defaults.cpus);
		}
	}
	// Apple's `create` has no progress option.
	args.push(...command === 'run' ? ['--progress', 'none'] : [], image, ...containerArgs);
	return {
		args,
		ignored,
		detach: command === 'create' || hasFlag(parsed, '--detach'),
		interactive: hasFlag(parsed, '--interactive'),
		sigProxy: !parsed.options.some(option => option.name === '--sig-proxy') || hasFlag(parsed, '--sig-proxy'),
	};
}

const execOptions = devContainersCliOptions('exec', [
	...valueOptions('--detach-keys', ['--env', '-e'], '--env-file', ['--user', '-u'], ['--workdir', '-w']),
	...flagOptions(['--detach', '-d'], ['--interactive', '-i'], '--privileged', ['--tty', '-t']),
]);

/** Converts the arguments of `docker exec` to those of `container exec`. */
export function toAppleExecCommand(dockerArgs: readonly string[]): IAppleCommand & { readonly interactive: boolean } {
	const parsed = parseArgs(dockerArgs, execOptions, false);
	if (parsed.positionals.length < 2) {
		throw new UsageError('"docker exec" requires at least 2 arguments.');
	}
	const args: string[] = ['exec'];
	const ignored: string[] = [];
	for (const { name, value } of withLastFlags(parsed)) {
		if (name === '--privileged') {
			ignored.push(name);
		} else if (name === '--detach' || name === '--interactive' || name === '--tty') {
			if (isFlagSet(value)) {
				args.push(name);
			}
		} else if (name !== '--detach-keys') {
			args.push(name, value!);
		}
	}
	args.push(...parsed.positionals);
	return { args, ignored, interactive: hasFlag(parsed, '--interactive') };
}

const buildOptions = devContainersCliOptions('build', [
	...valueOptions('--add-host', '--allow', '--annotation', '--attest', '--build-arg', '--build-context', '--builder', '--cache-from', '--cache-to', '--call', '--cgroup-parent',
		['--cpu-shares', '-c'], '--cpuset-cpus', ['--file', '-f'], '--iidfile', '--isolation', '--label', ['--memory', '-m'], '--memory-swap', '--metadata-file', '--network',
		'--no-cache-filter', ['--output', '-o'], '--platform', '--progress', '--provenance', '--sbom', '--secret', '--security-opt', '--shm-size', '--ssh', ['--tag', '-t'],
		'--target', '--ulimit'),
	...flagOptions('--check', '--compress', ['--debug', '-D'], '--force-rm', '--load', '--no-cache', '--pull', '--push', ['--quiet', '-q'], '--rm', '--squash'),
]);

const sameBuildOptions = new Set(['--build-arg', '--file', '--label', '--no-cache', '--output', '--platform', '--pull', '--quiet', '--secret', '--ssh', '--tag', '--target']);
const buildFlags = new Set(['--no-cache', '--pull', '--quiet']);

/**
 * Converts the arguments of `docker build` to those of `container build`. Apple's builder loads the image into its image
 * store like `--load`. It has no named build contexts, so the Dev Containers CLI must not use BuildKit's, which it
 * avoids when `docker buildx version` fails.
 */
export function toAppleBuildCommand(dockerArgs: readonly string[]): IAppleCommand {
	const parsed = parseArgs(dockerArgs, buildOptions);
	if (parsed.positionals.length !== 1) {
		throw new UsageError('"docker build" requires exactly 1 argument.');
	}
	const [context] = parsed.positionals;
	if (context === '-' || /^[a-z]+:\/\//i.test(context)) {
		throw new UsageError('Apple container only builds from a local context folder.');
	}
	const args: string[] = ['build'];
	const ignored: string[] = [];
	for (const { name, value } of withLastFlags(parsed)) {
		if (name === '--build-context' || name === '--push') {
			throw new UsageError(`${name} is not supported by Apple container.`);
		}
		// Apple's builder always uses its default network and has no security options, so a build can't be restricted.
		if ((name === '--network' && !['default', 'bridge', 'host'].includes(value!)) || (name === '--security-opt' && !relaxesDockerDefaults(value!))) {
			throw new UsageError(`${name} ${value} is not supported by Apple container's builder.`);
		}
		if (name === '--network' && value !== 'host') {
			continue;
		}
		if (sameBuildOptions.has(name)) {
			if (value === undefined || !buildFlags.has(name)) {
				args.push(...value === undefined ? [name] : [name, value]);
			} else if (isFlagSet(value)) {
				args.push(name);
			}
		} else if (name === '--progress') {
			args.push('--progress', value === 'tty' || value === 'auto' ? value : 'plain');
		} else if (!['--load', '--rm', '--force-rm', '--debug'].includes(name)) {
			ignored.push(name);
		}
	}
	if (getValue(parsed, '--progress') === undefined) {
		args.push('--progress', 'plain');
	}
	args.push(context);
	return { args, ignored };
}
