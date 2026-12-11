/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks at compile time that the wrapper handles what the Dev Containers CLI passes to Docker, as its types describe it
// (dockerCLITypes.d.ts): the wrapper's commands and their option tables are declared with the functions below, and the
// Docker objects it prints with `satisfies` the CLI's types of what it reads from them.

import type { IOptionSpec } from './dockerArgs.js';
import type { DockerCommand, DockerCondition, DockerConditions, DockerConditionsOf, DockerJoinedOption, DockerOptionName, DockerOptionValue } from './dockerCLITypes.js';

/**
 * Which of the Dev Containers CLI's conditions on its environment hold for the wrapper: it reports itself as Docker (see
 * `-v`), its `docker buildx version` fails, so there is no BuildKit, its `docker info` lists no GPU runtime, and it runs on
 * macOS. The CLI only sends what these conditions allow, see `DockerConditions`.
 */
export const devContainersCliConditions = {
	podman: false,
	notPodman: true,
	wslc: false,
	notWslc: true,
	linux: false,
	selinux: false,
	buildkit: false,
	gpu: false,
	// `devcontainer features test` runs `docker` from the `PATH` rather than the wrapper.
	featuresTest: false,
} as const satisfies Record<DockerCondition, boolean>;

type UnmetCondition = { [Condition in DockerCondition]: typeof devContainersCliConditions[Condition] extends false ? Condition : never }[DockerCondition];

type IsSent<Key extends string> = [Extract<DockerConditionsOf<Key>, UnmetCondition>] extends [never] ? true : false;

/** The commands, options and values of `DockerConditions` that the Dev Containers CLI never sends to the wrapper. */
export type DevContainersCliUnsentKey = { [Key in keyof DockerConditions]: IsSent<Key> extends true ? never : Key }[keyof DockerConditions];

/** The Dev Containers CLI's commands that it sends to the wrapper, e.g. `buildx version`, but not `buildx build`. */
export type DevContainersCliCommand = { [Command in DockerCommand]: IsSent<Command> extends true ? Command : never }[DockerCommand];

type SentOptionName<Command extends DockerCommand> = { [Name in DockerOptionName<Command>]: IsSent<`${Command} ${Name}`> extends true ? Name : never }[DockerOptionName<Command>];

type SpecName<Specs, Value extends boolean> = Specs extends readonly (infer Spec)[] ? Spec extends IOptionSpec<infer Name, Value> ? Name : never : never;

/**
 * The options of a command that a table of specs doesn't parse as the Dev Containers CLI passes them: a flag must be a
 * flag, an option with a value takes one, unless the CLI passes it as `name=value`, which flags take too.
 */
type OptionProblem<Command extends DockerCommand, Specs> = { [Name in SentOptionName<Command>]:
	Name extends SpecName<Specs, boolean>
	? [DockerOptionValue<Command, Name>] extends [never]
	? Name extends SpecName<Specs, false> ? never : `${Command} ${Name} is a flag`
	: `${Command} ${Name}` extends DockerJoinedOption ? never : Name extends SpecName<Specs, true> ? never : `${Command} ${Name} takes a value`
	: `${Command} ${Name} is not parsed`
}[SentOptionName<Command>];

/**
 * Declares the option specs that the wrapper parses a command of the Dev Containers CLI with. Fails to compile, naming the
 * option, when they don't parse an option that the CLI sends to the wrapper as the CLI passes it.
 */
export function devContainersCliOptions<Command extends DevContainersCliCommand, const Specs extends readonly IOptionSpec[]>(
	_command: Command,
	specs: Specs & ([OptionProblem<Command, Specs>] extends [never] ? unknown : { readonly devContainersCliOption: OptionProblem<Command, Specs> }),
): Specs {
	return specs;
}

/** The wrapper's command of a command of the Dev Containers CLI, its first word, e.g. `buildx`. `-v` is a global option. */
type WrapperCommand<Command extends string> = Command extends '-v' ? never : Command extends `${infer First} ${string}` ? First : Command;

/**
 * Declares the wrapper's commands. Fails to compile, naming the command, when they leave out a command that the Dev
 * Containers CLI sends to the wrapper.
 */
export function devContainersCliCommands<const Commands extends Readonly<Record<string, unknown>>>(
	commands: Commands & ([Exclude<WrapperCommand<DevContainersCliCommand>, keyof Commands>] extends [never] ? unknown : { readonly devContainersCliCommand: Exclude<WrapperCommand<DevContainersCliCommand>, keyof Commands> }),
): Commands {
	return commands;
}
