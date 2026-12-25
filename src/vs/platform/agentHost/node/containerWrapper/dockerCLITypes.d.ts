/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Copied from the Dev Containers CLI's `dist/spec-shutdown/dockerCLITypes.d.ts`, built from devcontainers/cli@821c0294
// (https://github.com/devcontainers/cli/pull/1366), until VS Code updates to a release with it. Replace the rest of this
// file with that file of a newer release to see what the wrapper's tests must cover then; don't edit it otherwise.

/**
 * The Docker CLI invocations of the Dev Containers CLI and the output it reads from them.
 *
 * These types document the commands, options and fixed option values the Dev Containers CLI currently uses, e.g. for a
 * tool that stands in for the Docker CLI (`--docker-path`) and needs to notice when a new release uses more of it. They
 * are not a stable API: entries are added and changed as the Dev Containers CLI's usage changes. The npm package
 * includes them as `dist/spec-shutdown/dockerCLITypes.d.ts` for type-only imports (see `DockerOptionName`).
 *
 * - The CLI builds every invocation as a `DockerInvocation`, so using a command or option not listed here is a type error.
 * - Each command's options are documented in a table like `DockerRunOptions`, with Docker's spelling of the names and
 *   the values' types (`true` for flags). Fixed values are literal types, values from the configuration are `string`.
 * - The CLI passes options as a list of tuples in order, e.g. `DockerRunOption`: `[name]` for a flag and `[name, value]`
 *   for an option with a value. The value is a separate argument, except for the options in `DockerJoinedOption`, which
 *   are passed as `name=value`. Since the options are tuples rather than object properties, a name not listed is a type
 *   error also when the list is built in a variable.
 * - `DockerConditions` lists the commands, options and values the CLI only sends in some environments, e.g. only to
 *   Podman or only with BuildKit.
 * - Arguments from the user's configuration, like `runArgs`, are `UserArgs` and not checked. They are passed between
 *   `options` and `optionsAfterUserArgs`, so they can override the former and the latter override them.
 * - Global arguments from `--docker-arg` are passed before the command.
 * - The output types (`ContainerDetails`, `ImageDetails`, `DockerEvent`) have the fields the CLI reads, as `readonly`.
 * - Not covered yet: Docker Compose (`docker compose ...` or `docker-compose ...`), which only Compose configurations use.
 *
 * @packageDocumentation
 */
/** Arguments from the user's configuration (`runArgs`, `build.options`), passed without checking. */
export type UserArgs = readonly string[] & {
    readonly __userArgs: true;
};
/** The options of a table as the CLI passes them: `[name]` for a flag (`true` in the table), `[name, value]` otherwise. */
export type DockerOptionTuple<Options> = {
    [Name in keyof Options & string]: Options[Name] extends true ? readonly [name: Name] : readonly [name: Name, value: Options[Name]];
}[keyof Options & string];
/** `docker -v`: the output is checked for `podman` and `wslc` to detect Podman and WSL containers, otherwise the CLI assumes Docker. */
export interface DockerVersionFlagInvocation {
    readonly command: '-v';
}
/** `docker version`: the first `major.minor.patch` in the output is read as the engine's version. */
export interface DockerVersionInvocation {
    readonly command: 'version';
    readonly options?: readonly DockerVersionOption[];
}
export interface DockerVersionOptions {
    '--format': '{{.Server.Version}}';
}
export type DockerVersionOption = DockerOptionTuple<DockerVersionOptions>;
/** `docker info`. */
export interface DockerInfoInvocation {
    readonly command: 'info';
    readonly options: readonly DockerInfoOption[];
}
export interface DockerInfoOptions {
    /**
     * - `{{.Runtimes.nvidia}}`: GPUs are supported when the output includes `nvidia-container-runtime`.
     * - `{{.Host.Security.SELinuxEnabled}}`: SELinux is enabled when the output is `true`.
     */
    '-f': '{{.Runtimes.nvidia}}' | '{{.Host.Security.SELinuxEnabled}}';
}
export type DockerInfoOption = DockerOptionTuple<DockerInfoOptions>;
/** `docker buildx version`: BuildKit is used when this succeeds, the first `major.minor.patch` in the output is read as its version. */
export interface DockerBuildxVersionInvocation {
    readonly command: 'buildx version';
}
/** `docker build`: without BuildKit, and with BuildKit for the image that updates the remote user's UID/GID. */
export interface DockerBuildInvocation {
    readonly command: 'build';
    readonly options?: readonly DockerBuildOption[];
    /** `build.options` of devcontainer.json. */
    readonly userArgs?: UserArgs;
    readonly optionsAfterUserArgs?: readonly DockerBuildOption[];
    /** The build context folder. */
    readonly context: string;
}
export interface DockerBuildOptions {
    /** The Dockerfile. */
    '-f': string;
    /** An image name. */
    '-t': string;
    '--target': string;
    '--platform': string;
    /** `NAME=value`. */
    '--build-arg': string;
    '--cache-from': string;
    /** `name=value`. */
    '--label': string;
    '--no-cache': true;
    '--pull': true;
}
export type DockerBuildOption = DockerOptionTuple<DockerBuildOptions>;
/** `docker buildx build`, used with BuildKit. */
export interface DockerBuildxBuildInvocation {
    readonly command: 'buildx build';
    readonly options?: readonly DockerBuildxBuildOption[];
    /** `build.options` of devcontainer.json. */
    readonly userArgs?: UserArgs;
    readonly optionsAfterUserArgs?: readonly DockerBuildxBuildOption[];
    /** The build context folder. */
    readonly context: string;
}
export interface DockerBuildxBuildOptions extends DockerBuildOptions {
    /** `name=folder`, the content of the Features. */
    '--build-context': string;
    /** Disables SELinux labels, so the build can read the build context of the Features. */
    '--security-opt': 'label=disable';
    '--output': string;
    '--cache-to': string;
    '--load': true;
    '--push': true;
}
export type DockerBuildxBuildOption = DockerOptionTuple<DockerBuildxBuildOptions>;
/** `docker run`: starts the dev container in the foreground, the CLI waits for its start event (see `DockerEventsInvocation`). */
export interface DockerRunInvocation {
    readonly command: 'run';
    readonly options?: readonly DockerRunOption[];
    /** `runArgs` of devcontainer.json. */
    readonly userArgs?: UserArgs;
    readonly optionsAfterUserArgs?: readonly DockerRunOption[];
    readonly image: string;
    /** The container's command and its arguments. */
    readonly args?: readonly string[];
}
/** The options of `docker run`. See `DockerJoinedOption` and `DockerConditions` for how and when the CLI passes them. */
export interface DockerRunOptions {
    '--sig-proxy': 'false';
    '-a': 'STDOUT' | 'STDERR';
    '-p': string;
    '--mount': string;
    /** Used instead of `--mount` with WSL containers. */
    '-v': string;
    /** `name=value`. */
    '-l': string;
    /** `NAME=value`. */
    '-e': string;
    '-u': string;
    '--userns': 'keep-id';
    '--gpus': 'all';
    '--init': true;
    '--privileged': true;
    '--cap-add': string;
    /** `label=disable` for Podman and the configuration's `securityOpt`. */
    '--security-opt': string;
    '--entrypoint': '/bin/sh';
}
export type DockerRunOption = DockerOptionTuple<DockerRunOptions>;
/** `docker exec`: runs a process in the dev container, with the standard streams attached. */
export interface DockerExecInvocation {
    readonly command: 'exec';
    readonly options?: readonly DockerExecOption[];
    readonly container: string;
    readonly cmd: string;
    readonly args?: readonly string[];
}
export interface DockerExecOptions {
    '-i': true;
    /** When a TTY is available. */
    '-t': true;
    '-u': string;
    /** `NAME=value`. */
    '-e': string;
    '-w': string;
}
export type DockerExecOption = DockerOptionTuple<DockerExecOptions>;
/** `docker inspect`: the output is a JSON array of `ContainerDetails` or `ImageDetails`, in the order of `names`. */
export interface DockerInspectInvocation {
    readonly command: 'inspect';
    readonly options: readonly DockerInspectOption[];
    readonly names: readonly string[];
}
export interface DockerInspectOptions {
    '--type': 'container' | 'image';
}
export type DockerInspectOption = DockerOptionTuple<DockerInspectOptions>;
/** `docker ps`: the output has one container ID per line. */
export interface DockerPsInvocation {
    readonly command: 'ps';
    readonly options?: readonly DockerPsOption[];
}
export interface DockerPsOptions {
    '-q': true;
    '-a': true;
    '--filter': `label=${string}`;
    '--format': '{{.ID}}';
}
export type DockerPsOption = DockerOptionTuple<DockerPsOptions>;
/** `docker events`: runs until the CLI saw the event it waits for, the output has one `DockerEvent` in JSON per line. */
export interface DockerEventsInvocation {
    readonly command: 'events';
    readonly options: readonly DockerEventsOption[];
}
export interface DockerEventsOptions {
    '--format': '{{json .}}' | 'json';
    '--filter': `container=${string}` | 'event=start' | 'event=destroy';
}
export type DockerEventsOption = DockerOptionTuple<DockerEventsOptions>;
/** `docker start`. */
export interface DockerStartInvocation {
    readonly command: 'start';
    readonly container: string;
}
/** `docker stop`. */
export interface DockerStopInvocation {
    readonly command: 'stop';
    readonly options: readonly DockerStopOption[];
    readonly container: string;
}
export interface DockerStopOptions {
    '-t': '0';
}
export type DockerStopOption = DockerOptionTuple<DockerStopOptions>;
/** `docker rm`. */
export interface DockerRmInvocation {
    readonly command: 'rm';
    readonly options: readonly DockerRmOption[];
    readonly container: string;
}
export interface DockerRmOptions {
    '-f': true;
}
export type DockerRmOption = DockerOptionTuple<DockerRmOptions>;
/** `docker tag`. */
export interface DockerTagInvocation {
    readonly command: 'tag';
    readonly source: string;
    readonly target: string;
}
/** `docker pull`, when an image can't be inspected locally or in its registry. */
export interface DockerPullInvocation {
    readonly command: 'pull';
    readonly image: string;
}
/** A Docker CLI invocation of the Dev Containers CLI, see the comment at the top of the file. */
export type DockerInvocation = DockerVersionFlagInvocation | DockerVersionInvocation | DockerInfoInvocation | DockerBuildxVersionInvocation | DockerBuildInvocation | DockerBuildxBuildInvocation | DockerRunInvocation | DockerExecInvocation | DockerInspectInvocation | DockerPsInvocation | DockerEventsInvocation | DockerStartInvocation | DockerStopInvocation | DockerRmInvocation | DockerTagInvocation | DockerPullInvocation;
/** A command, with its subcommand separated by a space, e.g. `buildx build`. */
export type DockerCommand = DockerInvocation['command'];
/** The options of a command as the CLI passes them. */
export type DockerOption<Command extends DockerCommand> = InvocationOption<Extract<DockerInvocation, {
    readonly command: Command;
}>>;
type InvocationOption<Invocation> = Invocation extends {
    readonly options?: readonly (infer Option)[];
} ? 'options' extends keyof Invocation ? Option : never : never;
/**
 * The option names of a command. A tool can check that it handles all of them:
 * ```ts
 * type Unhandled = Exclude<DockerOptionName<'run'>, '--sig-proxy' | '-a' | ...>;
 * const allHandled: [Unhandled] extends [never] ? true : Unhandled = true; // Fails to compile, naming any unhandled option.
 * ```
 */
export type DockerOptionName<Command extends DockerCommand> = OptionName<DockerOption<Command>>;
type OptionName<Option> = Option extends readonly [infer Name extends string, ...unknown[]] ? Name : never;
/** The values of an option, e.g. the `-f` templates of `docker info`. `never` for a flag. */
export type DockerOptionValue<Command extends DockerCommand, Name extends DockerOptionName<Command>> = OptionValue<DockerOption<Command>, Name>;
type OptionValue<Option, Name> = Option extends readonly [Name, infer Value extends string] ? Value : never;
/** A `command option` key, e.g. `run --init`. */
export type DockerOptionKey = {
    [Command in DockerCommand]: `${Command} ${DockerOptionName<Command>}`;
}[DockerCommand];
/** A `command`, `command option` or `command option value` key, e.g. `buildx build`, `run --init` or `run -a STDOUT`. Values only for fixed values. */
export type DockerUsageKey = DockerCommand | DockerOptionKey | {
    [Command in DockerCommand]: OptionValueKey<Command, DockerOptionName<Command>>;
}[DockerCommand];
type OptionValueKey<Command extends DockerCommand, Name extends DockerOptionName<Command>> = Name extends unknown ? `${Command} ${Name} ${FixedValue<DockerOptionValue<Command, Name>>}` : never;
type FixedValue<Value extends string> = Value extends unknown ? {} extends Record<Value, unknown> ? never : Value : never;
type Keys<Valid extends string, Key extends Valid> = Key;
/**
 * The options the CLI passes as one `name=value` argument, e.g. `--sig-proxy=false`, as `command option` keys. It passes
 * the value of any other option as a separate argument after the name. The CLI builds its arguments from the same list
 * (checked at compile time), so the two can't differ.
 */
export type DockerJoinedOption = Keys<DockerOptionKey, 'run --sig-proxy' | 'run --userns'>;
/** The options of a command the CLI passes as `name=value`, e.g. `--sig-proxy` and `--userns` of `run`. */
export type DockerJoinedOptionName<Command extends DockerCommand> = JoinedOptionName<Command, DockerOptionName<Command>>;
type JoinedOptionName<Command extends DockerCommand, Name extends string> = Name extends unknown ? `${Command} ${Name}` extends DockerJoinedOption ? Name : never : never;
/**
 * A condition on the environment for the CLI to send a command, option or value:
 * - `podman`, `notPodman`: The Docker CLI is (is not) Podman, i.e. the output of `docker -v` includes `podman`.
 * - `wslc`, `notWslc`: The Docker CLI is (is not) WSL containers, i.e. the output of `docker -v` includes `wslc`.
 * - `linux`: The Docker CLI runs on Linux.
 * - `selinux`: SELinux is enabled: `getenforce` doesn't print `Disabled`, and for `label=disable` also
 *   `docker info -f {{.Host.Security.SELinuxEnabled}}` prints `true`.
 * - `buildkit`: BuildKit is available, i.e. `docker buildx version` succeeds. Build contexts and the SELinux check also
 *   need BuildKit 0.8 or later.
 * - `gpu`: GPUs are available: `--gpu-availability all`, or `detect` and the output of
 *   `docker info -f {{.Runtimes.nvidia}}` includes `nvidia-container-runtime`.
 * - `featuresTest`: Only `devcontainer features test`, which runs `docker` from the `PATH` rather than `--docker-path`.
 */
export type DockerCondition = 'podman' | 'notPodman' | 'wslc' | 'notWslc' | 'linux' | 'selinux' | 'buildkit' | 'gpu' | 'featuresTest';
/**
 * The commands, options and values the CLI only sends in some environments, by `DockerUsageKey`, with the conditions that
 * must all hold. The conditions of a key's command and option apply too, e.g. `events --format json` is only sent to
 * Podman and, from `events`, not to WSL containers (see `DockerConditionsOf`). Keys not listed are sent in any
 * environment. Whether the CLI sends something also depends on the configuration. The CLI checks at compile time that
 * it only sends these keys where its own checks of the environment show their conditions hold, so this table is kept in
 * sync with the code.
 *
 * A tool can leave out what its environment doesn't support, e.g. for a Docker CLI without BuildKit and GPUs:
 * ```ts
 * type Unsupported = 'podman' | 'wslc' | 'buildkit' | 'gpu' | 'featuresTest';
 * type Sent<Key extends string> = [Extract<DockerConditionsOf<Key>, Unsupported>] extends [never] ? true : false;
 * const sent: [Sent<'run --init'>, Sent<'run -v'>] = [true, false];
 * ```
 */
export type DockerConditions = Conditions<{
    /** WSL containers get `docker version` without `--format`. */
    'version --format': 'notWslc';
    'info -f {{.Host.Security.SELinuxEnabled}}': 'podman' | 'linux' | 'selinux' | 'buildkit';
    'buildx build': 'buildkit';
    'buildx build --security-opt': 'podman' | 'linux' | 'selinux';
    'run --sig-proxy': 'notWslc';
    'run -a': 'notWslc';
    /** Instead of `--mount` for WSL containers. */
    'run -v': 'wslc';
    'run --userns': 'podman' | 'linux';
    'run --gpus': 'gpu';
    'run --init': 'notWslc';
    'run --privileged': 'notWslc';
    'run --cap-add': 'notWslc';
    'run --security-opt': 'notWslc';
    /** WSL containers are polled with `docker ps` instead. */
    'events': 'notWslc';
    'events --format {{json .}}': 'notPodman';
    'events --format json': 'podman';
    'ps --format': 'featuresTest';
}>;
type Conditions<T extends {
    readonly [Key in keyof T]: Key extends DockerUsageKey ? DockerCondition : never;
}> = T;
/** The conditions of a key including those of its command and option, e.g. `podman | notWslc` for `events --format json`. */
export type DockerConditionsOf<Key extends string> = {
    [Listed in keyof DockerConditions]: Key extends Listed | `${Listed} ${string}` ? DockerConditions[Listed] : never;
}[keyof DockerConditions];
/** A container of `docker inspect --type container`, as far as the CLI reads it. */
export interface ContainerDetails {
    readonly Id: string;
    readonly Created: string;
    readonly State: {
        readonly Status: string;
        readonly StartedAt: string;
    };
    readonly Config: {
        readonly User: string;
        readonly Env: readonly string[] | null;
        readonly Labels: Readonly<Record<string, string | undefined>> | null;
    };
    readonly NetworkSettings: {
        readonly Ports: Readonly<Record<string, readonly {
            readonly HostIp: string;
            readonly HostPort: string;
        }[] | null>>;
    };
}
/** An image of `docker inspect --type image`, as far as the CLI reads it. */
export interface ImageDetails {
    readonly Architecture: string;
    readonly Variant?: string;
    readonly Os: string;
    readonly Config: {
        readonly User: string;
        readonly Env: readonly string[] | null;
        readonly Labels: Readonly<Record<string, string | undefined>> | null;
        readonly Entrypoint: readonly string[] | null;
        readonly Cmd: readonly string[] | null;
    };
}
/** An event of `docker events`, as far as the CLI reads it. */
export interface DockerEvent {
    /** The event, e.g. `start`. Docker before v29. */
    readonly status?: string;
    /** The event. Podman. */
    readonly Status?: string;
    /** The event. Docker v29 and later. */
    readonly Action?: string;
    /** The container ID. Docker. */
    readonly id?: string;
    /** The container ID. Podman. */
    readonly ID?: string;
    readonly Actor?: {
        /** The container's labels. When missing, the CLI inspects the container. */
        readonly Attributes?: Readonly<Record<string, string | undefined>>;
    };
}
export {};
