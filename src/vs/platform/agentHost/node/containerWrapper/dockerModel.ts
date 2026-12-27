/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ContainerDetails, ImageDetails } from './dockerCLITypes.js';
import type { TemplateMethod } from './goTemplate.js';

/** A container of `container inspect` and `container list --format json`, as far as the wrapper reads it. */
export interface IAppleContainer {
	readonly id: string;
	readonly configuration: {
		readonly id?: string;
		readonly creationDate?: string;
		readonly image?: { readonly reference?: string; readonly descriptor?: { readonly digest?: string } };
		readonly initProcess?: {
			readonly executable?: string;
			readonly arguments?: readonly string[];
			readonly environment?: readonly string[];
			readonly workingDirectory?: string;
			readonly terminal?: boolean;
			readonly user?: { readonly raw?: { readonly userString?: string }; readonly id?: { readonly uid?: number; readonly gid?: number } };
		};
		readonly labels?: Readonly<Record<string, string>>;
		readonly mounts?: readonly IAppleMount[];
		readonly publishedPorts?: readonly { readonly containerPort: number; readonly hostPort: number; readonly hostAddress?: string; readonly proto?: string; readonly count?: number }[];
		readonly platform?: { readonly architecture?: string; readonly os?: string; readonly variant?: string };
		readonly resources?: { readonly cpus?: number; readonly memoryInBytes?: number };
		readonly capAdd?: readonly string[];
		readonly capDrop?: readonly string[];
		readonly readOnly?: boolean;
		readonly useInit?: boolean;
		readonly runtimeHandler?: string;
	};
	/** An object in container 1.7, a plain state with sibling `startedDate` and `networks` in later versions. */
	readonly status: string | IAppleContainerStatus;
	readonly startedDate?: string;
	readonly networks?: IAppleContainerStatus['networks'];
}

interface IAppleContainerStatus {
	readonly state?: string;
	readonly startedDate?: string;
	readonly networks?: readonly { readonly network?: string; readonly hostname?: string; readonly ipv4Address?: string; readonly ipv4Gateway?: string; readonly macAddress?: string }[];
}

export interface IAppleMount {
	readonly source: string;
	readonly destination: string;
	readonly options?: readonly string[];
	/** E.g. `{ "virtiofs": {} }` for a bind mount or `{ "volume": { "name": "..." } }`. */
	readonly type: Readonly<Record<string, { readonly name?: string } | undefined>>;
}

/** An image of `container image inspect` and `container image list --format json`. */
export interface IAppleImage {
	readonly id: string;
	readonly configuration: { readonly name: string; readonly creationDate?: string; readonly descriptor?: { readonly digest?: string } };
	readonly variants?: readonly {
		readonly digest?: string;
		readonly size?: number;
		readonly platform?: { readonly architecture?: string; readonly os?: string; readonly variant?: string };
		readonly config?: {
			readonly architecture?: string;
			readonly os?: string;
			readonly variant?: string;
			readonly created?: string;
			readonly config?: {
				readonly User?: string;
				readonly Env?: readonly string[];
				readonly Cmd?: readonly string[];
				readonly Entrypoint?: readonly string[];
				readonly WorkingDir?: string;
				readonly Labels?: Readonly<Record<string, string>>;
				readonly ExposedPorts?: Readonly<Record<string, object>>;
			};
			readonly rootfs?: { readonly diff_ids?: readonly string[] };
		};
	}[];
}

/** A volume of `container volume inspect` and `container volume list --format json`. */
export interface IAppleVolume {
	readonly id?: string;
	readonly configuration: {
		readonly name: string;
		readonly creationDate?: string;
		readonly driver?: string;
		readonly labels?: Readonly<Record<string, string>>;
		readonly options?: Readonly<Record<string, string>>;
		readonly source?: string;
	};
}

/** Docker's container states, see `docker ps --filter status=`. */
export type DockerContainerState = 'created' | 'running' | 'exited';

const zeroTime = '0001-01-01T00:00:00Z';

function getStatus(container: IAppleContainer): IAppleContainerStatus {
	return typeof container.status === 'string'
		? { state: container.status, startedDate: container.startedDate, networks: container.networks }
		: container.status;
}

export function getContainerState(container: IAppleContainer): DockerContainerState {
	const { state, startedDate } = getStatus(container);
	if (state === 'running' || state === 'stopping') {
		return 'running';
	}
	return state === 'stopped' && startedDate ? 'exited' : 'created';
}

export function getContainerStartedDate(container: IAppleContainer): string | undefined {
	return getStatus(container).startedDate;
}

/** Docker's name for an image reference, without the default registry and repository prefix. */
export function toDockerImageName(reference: string): string {
	return reference.replace(/^docker\.io\/library\//, '').replace(/^docker\.io\//, '');
}

function getUser(container: IAppleContainer): string {
	const user = container.configuration.initProcess?.user;
	if (user?.raw?.userString !== undefined) {
		return user.raw.userString;
	}
	if (user?.id?.uid !== undefined) {
		return user.id.gid !== undefined && user.id.gid !== 0 ? `${user.id.uid}:${user.id.gid}` : `${user.id.uid}`;
	}
	return '';
}

function toDockerMount(mount: IAppleMount) {
	const readOnly = mount.options?.some(option => option === 'ro' || option === 'readonly') ?? false;
	const volume = mount.type.volume;
	if (volume) {
		return { Type: 'volume', Name: volume.name ?? '', Source: mount.source, Destination: mount.destination, Driver: 'local', Mode: readOnly ? 'ro' : 'z', RW: !readOnly, Propagation: '' };
	}
	if (mount.type.virtiofs) {
		return { Type: 'bind', Source: mount.source, Destination: mount.destination, Mode: readOnly ? 'ro' : '', RW: !readOnly, Propagation: 'rprivate' };
	}
	return { Type: Object.keys(mount.type)[0] ?? 'bind', Source: mount.source, Destination: mount.destination, Mode: '', RW: !readOnly, Propagation: '' };
}

function getPorts(container: IAppleContainer): Record<string, { HostIp: string; HostPort: string }[]> {
	const ports: Record<string, { HostIp: string; HostPort: string }[]> = {};
	for (const port of container.configuration.publishedPorts ?? []) {
		for (let i = 0; i < (port.count ?? 1); i++) {
			const key = `${port.containerPort + i}/${port.proto ?? 'tcp'}`;
			(ports[key] ??= []).push({ HostIp: port.hostAddress ?? '0.0.0.0', HostPort: String(port.hostPort + i) });
		}
	}
	return ports;
}

function withoutPrefixLength(address: string | undefined): string {
	return address?.replace(/\/\d+$/, '') ?? '';
}

/** Converts a container to the object of `docker inspect`, with the fields that Dev Container tools read. */
export function toDockerContainer(container: IAppleContainer) {
	const { configuration } = container;
	const status = getStatus(container);
	const state = getContainerState(container);
	const process = configuration.initProcess;
	const network = status.networks?.[0];
	const inspected = {
		Id: container.id,
		Created: configuration.creationDate ?? zeroTime,
		Path: process?.executable ?? '',
		Args: process?.arguments ?? [],
		State: {
			Status: state,
			Running: state === 'running',
			Paused: false,
			Restarting: false,
			OOMKilled: false,
			Dead: false,
			Pid: 0,
			ExitCode: 0,
			Error: '',
			StartedAt: status.startedDate ?? zeroTime,
			FinishedAt: zeroTime,
		},
		Image: configuration.image?.descriptor?.digest ?? '',
		Name: `/${container.id}`,
		RestartCount: 0,
		Platform: configuration.platform?.os ?? 'linux',
		Config: {
			Hostname: container.id,
			User: getUser(container),
			Tty: process?.terminal ?? false,
			Env: process?.environment ?? [],
			Cmd: process?.arguments ?? [],
			Image: toDockerImageName(configuration.image?.reference ?? ''),
			WorkingDir: process?.workingDirectory ?? '',
			Entrypoint: process?.executable ? [process.executable] : null,
			Labels: configuration.labels ?? {},
		},
		HostConfig: {
			Init: configuration.useInit ?? false,
			CapAdd: configuration.capAdd ?? null,
			CapDrop: configuration.capDrop ?? null,
			Privileged: false,
			ReadonlyRootfs: configuration.readOnly ?? false,
			SecurityOpt: null,
			Devices: [],
			UsernsMode: '',
			Runtime: configuration.runtimeHandler ?? '',
			Memory: configuration.resources?.memoryInBytes ?? 0,
			NanoCpus: (configuration.resources?.cpus ?? 0) * 1e9,
			PortBindings: getPorts(container),
		},
		Mounts: (configuration.mounts ?? []).map(toDockerMount),
		NetworkSettings: {
			Ports: getPorts(container),
			IPAddress: withoutPrefixLength(network?.ipv4Address),
			Gateway: network?.ipv4Gateway ?? '',
			MacAddress: network?.macAddress ?? '',
			Networks: Object.fromEntries((status.networks ?? []).map(n => [n.network ?? 'default', {
				IPAddress: withoutPrefixLength(n.ipv4Address),
				Gateway: n.ipv4Gateway ?? '',
				MacAddress: n.macAddress ?? '',
			}])),
		},
	};
	// The Dev Containers CLI reads these fields, so this fails to compile when it reads one that is missing.
	return inspected satisfies ContainerDetails;
}

function formatDuration(milliseconds: number): string {
	const seconds = Math.max(0, Math.round(milliseconds / 1000));
	if (seconds < 60) {
		return seconds <= 1 ? 'Less than a second' : `${seconds} seconds`;
	}
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) {
		return minutes === 1 ? 'About a minute' : `${minutes} minutes`;
	}
	const hours = Math.round(minutes / 60);
	if (hours < 48) {
		return hours === 1 ? 'About an hour' : `${hours} hours`;
	}
	return `${Math.round(hours / 24)} days`;
}

/** Converts a container to the object of `docker ps --format`, including its `.Label "key"` method. */
export function toDockerContainerSummary(container: IAppleContainer, now: number) {
	const { configuration } = container;
	const state = getContainerState(container);
	const startedDate = getStatus(container).startedDate;
	const labels = configuration.labels ?? {};
	const created = configuration.creationDate ? Date.parse(configuration.creationDate) : now;
	const process = configuration.initProcess;
	const label: TemplateMethod = key => typeof key === 'string' ? labels[key] ?? '' : '';
	return {
		ID: container.id,
		Image: toDockerImageName(configuration.image?.reference ?? ''),
		Command: JSON.stringify([process?.executable, ...process?.arguments ?? []].filter(arg => arg !== undefined).join(' ')),
		CreatedAt: configuration.creationDate ?? '',
		RunningFor: `${formatDuration(now - created)} ago`,
		Ports: Object.entries(getPorts(container)).flatMap(([port, bindings]) => bindings.map(binding => `${binding.HostIp}:${binding.HostPort}->${port}`)).join(', '),
		State: state,
		Status: state === 'running' ? `Up ${formatDuration(now - (startedDate ? Date.parse(startedDate) : created))}` : state === 'exited' ? 'Exited' : 'Created',
		Size: '',
		Names: container.id,
		Labels: Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(','),
		Mounts: (configuration.mounts ?? []).map(mount => mount.type.volume?.name ?? mount.source).join(','),
		Networks: (getStatus(container).networks ?? []).map(n => n.network ?? 'default').join(','),
		LocalVolumes: String((configuration.mounts ?? []).filter(mount => mount.type.volume).length),
		Label: label,
	};
}

/** Selects the image's variant for a platform, or its first variant. */
function getImageVariant(image: IAppleImage, architecture: string) {
	const variants = image.variants ?? [];
	return variants.find(variant => (variant.platform?.os ?? variant.config?.os) === 'linux' && (variant.platform?.architecture ?? variant.config?.architecture) === architecture) ?? variants[0];
}

/** Converts an image to the object of `docker inspect --type image`, with the host platform's configuration. */
export function toDockerImage(image: IAppleImage, architecture: string) {
	const variant = getImageVariant(image, architecture);
	const config = variant?.config;
	const name = image.configuration.name;
	const repository = name.replace(/(?::[^:/@]+)?(?:@.*)?$/, '');
	const inspected = {
		Id: `sha256:${image.id}`,
		RepoTags: [toDockerImageName(name)],
		RepoDigests: image.configuration.descriptor?.digest ? [`${toDockerImageName(repository)}@${image.configuration.descriptor.digest}`] : [],
		Created: config?.created ?? image.configuration.creationDate ?? zeroTime,
		Architecture: config?.architecture ?? variant?.platform?.architecture ?? architecture,
		...variant?.platform?.variant ? { Variant: variant.platform.variant } : {},
		Os: config?.os ?? variant?.platform?.os ?? 'linux',
		Size: variant?.size ?? 0,
		Config: {
			User: config?.config?.User ?? '',
			Env: config?.config?.Env ?? null,
			Cmd: config?.config?.Cmd ?? null,
			Entrypoint: config?.config?.Entrypoint ?? null,
			WorkingDir: config?.config?.WorkingDir ?? '',
			Labels: config?.config?.Labels ?? null,
			ExposedPorts: config?.config?.ExposedPorts ?? null,
		},
		RootFS: { Type: 'layers', Layers: config?.rootfs?.diff_ids ?? [] },
	};
	// The Dev Containers CLI reads these fields, so this fails to compile when it reads one that is missing.
	return inspected satisfies ImageDetails;
}

/** Converts a volume to the object of `docker volume inspect` and `docker volume ls --format`. */
export function toDockerVolume(volume: IAppleVolume) {
	const { configuration } = volume;
	return {
		CreatedAt: configuration.creationDate ?? '',
		Driver: configuration.driver ?? 'local',
		Labels: configuration.labels ?? {},
		Mountpoint: configuration.source ?? '',
		Name: configuration.name,
		Options: configuration.options ?? {},
		Scope: 'local',
	};
}
