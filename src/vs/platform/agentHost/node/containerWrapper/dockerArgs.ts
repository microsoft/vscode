/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A Docker CLI option: its names, the first one canonical, and whether it takes a value. */
export interface IOptionSpec {
	readonly names: readonly string[];
	readonly value: boolean;
}

export interface IParsedOption {
	/** The canonical name, the first of the spec's names. */
	readonly name: string;
	/** The option's value, or a boolean option's explicit value like `false` of `--sig-proxy=false`. */
	readonly value: string | undefined;
}

export interface IParsedArgs {
	readonly options: readonly IParsedOption[];
	readonly positionals: readonly string[];
}

export class UsageError extends Error { }

/** Creates the specs of options that take a value. */
export function valueOptions(...names: (string | readonly string[])[]): IOptionSpec[] {
	return names.map(name => ({ names: typeof name === 'string' ? [name] : name, value: true }));
}

/** Creates the specs of boolean options. */
export function flagOptions(...names: (string | readonly string[])[]): IOptionSpec[] {
	return names.map(name => ({ names: typeof name === 'string' ? [name] : name, value: false }));
}

/**
 * Parses arguments like Docker's CLI: long options with `=` or a separate value, combined short options like `-it`,
 * and `--` ending the options. With `interspersed` false, the first positional ends the options, as for the image of
 * `docker run`, whose following arguments are the container's command.
 */
export function parseArgs(args: readonly string[], specs: readonly IOptionSpec[], interspersed = true): IParsedArgs {
	const byName = new Map<string, IOptionSpec>();
	for (const spec of specs) {
		for (const name of spec.names) {
			byName.set(name, spec);
		}
	}
	const options: IParsedOption[] = [];
	const positionals: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') {
			positionals.push(...args.slice(i + 1));
			break;
		}
		if (arg.startsWith('--')) {
			const equals = arg.indexOf('=');
			const name = equals === -1 ? arg : arg.slice(0, equals);
			const spec = byName.get(name);
			if (!spec) {
				throw new UsageError(`unknown flag: ${name}`);
			}
			if (equals !== -1) {
				options.push({ name: spec.names[0], value: arg.slice(equals + 1) });
			} else if (spec.value) {
				if (i + 1 >= args.length) {
					throw new UsageError(`flag needs an argument: ${name}`);
				}
				options.push({ name: spec.names[0], value: args[++i] });
			} else {
				options.push({ name: spec.names[0], value: undefined });
			}
			continue;
		}
		if (arg.startsWith('-') && arg.length > 1) {
			for (let j = 1; j < arg.length; j++) {
				const name = `-${arg[j]}`;
				const spec = byName.get(name);
				if (!spec) {
					throw new UsageError(`unknown shorthand flag: '${arg[j]}' in ${arg}`);
				}
				if (!spec.value) {
					options.push({ name: spec.names[0], value: undefined });
					continue;
				}
				let value = arg.slice(j + 1);
				if (value.startsWith('=')) {
					value = value.slice(1);
				}
				if (!value) {
					if (i + 1 >= args.length) {
						throw new UsageError(`flag needs an argument: '${arg[j]}' in ${arg}`);
					}
					value = args[++i];
				}
				options.push({ name: spec.names[0], value });
				break;
			}
			continue;
		}
		positionals.push(arg);
		if (!interspersed) {
			positionals.push(...args.slice(i + 1));
			break;
		}
	}
	return { options, positionals };
}

/** The values of an option, in order. */
export function getValues(parsed: IParsedArgs, name: string): string[] {
	return parsed.options.filter(option => option.name === name && option.value !== undefined).map(option => option.value!);
}

/** The last value of an option. */
export function getValue(parsed: IParsedArgs, name: string): string | undefined {
	const values = getValues(parsed, name);
	return values.length ? values[values.length - 1] : undefined;
}

/** Whether a boolean option with this value is set, considering an explicit `=false`. */
export function isFlagSet(value: string | undefined): boolean {
	return value === undefined || !/^(?:false|0)$/i.test(value);
}

/** Whether a boolean option is set, considering an explicit `=false`. */
export function hasFlag(parsed: IParsedArgs, name: string): boolean {
	const options = parsed.options.filter(option => option.name === name);
	return options.length > 0 && isFlagSet(options[options.length - 1].value);
}
