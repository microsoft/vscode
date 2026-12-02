/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A subset of Go's text/template, as Docker evaluates it for `--format`: text, `{{.Field.Path}}`, method calls such as
 * `{{.Label "key"}}`, the functions `json`, `index`, `join`, `lower`, `upper`, `title`, `print` and `println`,
 * parenthesized calls and pipes. Control structures like `range` and `if` are not supported.
 */

type TemplateValue = unknown;

/** A method of a template object, e.g. Docker's `.Label "key"` of `docker ps`. */
export type TemplateMethod = (...args: TemplateValue[]) => TemplateValue;

interface IFieldNode { readonly kind: 'field'; readonly path: readonly string[] }
interface IStringNode { readonly kind: 'string'; readonly value: string }
interface INumberNode { readonly kind: 'number'; readonly value: number }
interface IIdentifierNode { readonly kind: 'identifier'; readonly name: string }
interface IPipelineNode { readonly kind: 'pipeline'; readonly commands: readonly (readonly OperandNode[])[] }
type OperandNode = IFieldNode | IStringNode | INumberNode | IIdentifierNode | IPipelineNode;

type TemplatePart = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'action'; readonly pipeline: IPipelineNode };

export class TemplateError extends Error { }

const functions: Record<string, (...args: TemplateValue[]) => TemplateValue> = {
	json: value => JSON.stringify(value ?? null),
	index: (value, ...keys) => keys.reduce<TemplateValue>((target, key) => {
		if (Array.isArray(target) && typeof key === 'number') {
			return target[key];
		}
		// Like a Go map, a missing key has the element type's zero value, which is an empty string for Docker's labels.
		return isRecord(target) && typeof key === 'string' ? (Object.prototype.hasOwnProperty.call(target, key) ? target[key] : '') : undefined;
	}, value),
	join: (value, separator) => Array.isArray(value) ? value.map(formatValue).join(typeof separator === 'string' ? separator : '') : formatValue(value),
	lower: value => formatValue(value).toLowerCase(),
	upper: value => formatValue(value).toUpperCase(),
	title: value => formatValue(value).replace(/\b\w/g, c => c.toUpperCase()),
	print: (...values) => values.map(formatValue).join(' '),
	println: (...values) => `${values.map(formatValue).join(' ')}\n`,
};

function isRecord(value: TemplateValue): value is Record<string, TemplateValue> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Formats a value like Go's text/template prints it: `<no value>` for a missing value, Go's syntax for maps and slices. */
export function formatValue(value: TemplateValue): string {
	if (value === undefined || value === null) {
		return '<no value>';
	}
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(formatValue).join(' ')}]`;
	}
	if (isRecord(value)) {
		return `map[${Object.keys(value).sort().map(key => `${key}:${formatValue(value[key])}`).join(' ')}]`;
	}
	return String(value);
}

class Parser {
	private _position = 0;

	constructor(private readonly _source: string) { }

	/** Parses a pipeline up to `closing`, or to the end of the source. */
	parsePipeline(closing: string | undefined): IPipelineNode {
		const commands: OperandNode[][] = [];
		let command: OperandNode[] = [];
		for (; ;) {
			this._skipWhitespace();
			if (this._position >= this._source.length) {
				if (closing) {
					throw new TemplateError('unclosed left paren');
				}
				break;
			}
			if (closing && this._source.startsWith(closing, this._position)) {
				this._position += closing.length;
				break;
			}
			if (this._source[this._position] === '|') {
				this._position++;
				commands.push(this._checkCommand(command));
				command = [];
				continue;
			}
			command.push(this._parseOperand());
		}
		commands.push(this._checkCommand(command));
		return { kind: 'pipeline', commands };
	}

	private _checkCommand(command: OperandNode[]): OperandNode[] {
		if (!command.length) {
			throw new TemplateError('missing value for command');
		}
		return command;
	}

	private _parseOperand(): OperandNode {
		const rest = this._source.slice(this._position);
		if (rest[0] === '(') {
			this._position++;
			return this.parsePipeline(')');
		}
		if (rest[0] === '"') {
			const match = /^"(?:[^"\\]|\\.)*"/.exec(rest);
			if (!match) {
				throw new TemplateError('unterminated quoted string');
			}
			this._position += match[0].length;
			return { kind: 'string', value: JSON.parse(match[0]) };
		}
		const field = /^\.(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?/.exec(rest);
		if (field) {
			this._position += field[0].length;
			return { kind: 'field', path: field[0] === '.' ? [] : field[0].slice(1).split('.') };
		}
		const number = /^-?\d+/.exec(rest);
		if (number) {
			this._position += number[0].length;
			return { kind: 'number', value: Number(number[0]) };
		}
		const identifier = /^[A-Za-z_]\w*/.exec(rest);
		if (identifier) {
			this._position += identifier[0].length;
			if (['range', 'if', 'with', 'end', 'else', 'define', 'template', 'block'].includes(identifier[0])) {
				throw new TemplateError(`'${identifier[0]}' is not supported`);
			}
			return { kind: 'identifier', name: identifier[0] };
		}
		throw new TemplateError(`unexpected "${rest[0]}" in operand`);
	}

	private _skipWhitespace(): void {
		while (this._position < this._source.length && /\s/.test(this._source[this._position])) {
			this._position++;
		}
	}
}

function parseTemplate(template: string): TemplatePart[] {
	const parts: TemplatePart[] = [];
	let position = 0;
	while (position < template.length) {
		const start = template.indexOf('{{', position);
		if (start === -1) {
			parts.push({ kind: 'text', text: template.slice(position) });
			break;
		}
		let text = template.slice(position, start);
		let actionStart = start + 2;
		// `{{- ` trims the whitespace before the action, ` -}}` the whitespace after it.
		if (template.startsWith('- ', actionStart)) {
			text = text.trimEnd();
			actionStart++;
		}
		if (text) {
			parts.push({ kind: 'text', text });
		}
		const end = template.indexOf('}}', actionStart);
		if (end === -1) {
			throw new TemplateError('unclosed action');
		}
		const trimAfter = template.slice(actionStart, end).endsWith(' -');
		parts.push({ kind: 'action', pipeline: new Parser(template.slice(actionStart, trimAfter ? end - 1 : end)).parsePipeline(undefined) });
		position = end + 2;
		if (trimAfter) {
			while (position < template.length && /\s/.test(template[position])) {
				position++;
			}
		}
	}
	return parts;
}

function evaluateField(path: readonly string[], dot: TemplateValue, args: TemplateValue[]): TemplateValue {
	let target: TemplateValue = dot;
	for (let i = 0; i < path.length; i++) {
		const value = isRecord(target) ? target[path[i]] : undefined;
		// A method gets the command's arguments when it is the last element of the path.
		target = typeof value === 'function' ? (value as TemplateMethod)(...(i === path.length - 1 ? args : [])) : value;
	}
	return target;
}

function evaluateCommand(command: readonly OperandNode[], dot: TemplateValue, piped: TemplateValue[]): TemplateValue {
	const [first, ...rest] = command;
	const args = [...rest.map(operand => evaluateOperand(operand, dot)), ...piped];
	if (first.kind === 'identifier') {
		const fn = functions[first.name];
		if (!fn) {
			throw new TemplateError(`function "${first.name}" not defined`);
		}
		return fn(...args);
	}
	if (first.kind === 'field') {
		return evaluateField(first.path, dot, args);
	}
	if (args.length) {
		throw new TemplateError('can\'t give argument to non-function');
	}
	return evaluateOperand(first, dot);
}

function evaluateOperand(operand: OperandNode, dot: TemplateValue): TemplateValue {
	switch (operand.kind) {
		case 'string':
		case 'number':
			return operand.value;
		case 'field':
			return evaluateField(operand.path, dot, []);
		case 'identifier':
			return evaluateCommand([operand], dot, []);
		case 'pipeline':
			return evaluatePipeline(operand, dot);
	}
}

function evaluatePipeline(pipeline: IPipelineNode, dot: TemplateValue): TemplateValue {
	let piped: TemplateValue[] = [];
	let value: TemplateValue;
	for (const command of pipeline.commands) {
		value = evaluateCommand(command, dot, piped);
		piped = [value];
	}
	return value;
}

/** A parsed template that can be executed on many values, e.g. once per container of `docker ps`. */
export class GoTemplate {
	private readonly _parts: readonly TemplatePart[];

	constructor(template: string) {
		this._parts = parseTemplate(template);
	}

	execute(dot: TemplateValue): string {
		return this._parts.map(part => part.kind === 'text' ? part.text : formatValue(evaluatePipeline(part.pipeline, dot))).join('');
	}
}

/** Docker's `--format` values: `json`, a `table` with an optional template for its columns, or a template. */
export type DockerFormat = { readonly kind: 'json' } | { readonly kind: 'table'; readonly template: GoTemplate | undefined } | { readonly kind: 'template'; readonly template: GoTemplate };

export function parseDockerFormat(format: string): DockerFormat {
	if (format === 'json') {
		return { kind: 'json' };
	}
	if (format === 'table' || format.startsWith('table ')) {
		const columns = format.slice('table'.length).trim();
		return { kind: 'table', template: columns ? new GoTemplate(columns) : undefined };
	}
	return { kind: 'template', template: new GoTemplate(format) };
}
