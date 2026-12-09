/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';

/** The name of the manifest file at the root of a canvas package. */
export const CANVAS_MANIFEST_FILE_NAME = 'canvas.json';

/** Largest manifest, in bytes, that is accepted. */
export const CANVAS_MANIFEST_MAX_BYTES = 256 * 1024;

const MAX_ID_LENGTH = 64;
const MAX_DISPLAY_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_COMMAND_LENGTH = 4096;
const MAX_ARGS = 256;
const MAX_ARG_LENGTH = 4096;
const MAX_ICON_LENGTH = 1024;
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A validated version 1 canvas package manifest. Unknown fields in the file are dropped. */
export interface ICanvasPackageManifest {
	readonly id: string;
	readonly displayName: string;
	readonly description: string;
	/** Icon path relative to the package directory, as written in the manifest. */
	readonly icon?: string;
	/** JSON schema describing the input accepted when opening an instance. */
	readonly inputSchema?: Readonly<Record<string, unknown>>;
	readonly server: {
		readonly command: string;
		readonly args: readonly string[];
	};
}

/** The outcome of {@link parseCanvasManifest}: a manifest, or the reasons it was rejected. */
export type CanvasManifestParseResult =
	| { readonly manifest: ICanvasPackageManifest; readonly problems?: undefined }
	| { readonly manifest?: undefined; readonly problems: readonly string[] };

/**
 * Parses and validates the text of a `canvas.json` file. Pure: performs no
 * file system access and never throws.
 */
export function parseCanvasManifest(text: string): CanvasManifestParseResult {
	if (VSBuffer.fromString(text).byteLength > CANVAS_MANIFEST_MAX_BYTES) {
		return { problems: [`The manifest is larger than ${CANVAS_MANIFEST_MAX_BYTES / 1024} KiB.`] };
	}

	// Untrusted JSON: stays `unknown` until each field has been narrowed.
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		return { problems: [`The manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
	}
	if (!isRecord(raw)) {
		return { problems: ['The manifest must be a JSON object.'] };
	}

	const problems: string[] = [];

	if (raw.version !== 1) {
		problems.push('"version" must be 1.');
	}

	const id = raw.id;
	if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || !ID_PATTERN.test(id)) {
		problems.push(`"id" must be a kebab-case string of at most ${MAX_ID_LENGTH} characters.`);
	}

	const displayName = readBoundedString(raw.displayName, 'displayName', MAX_DISPLAY_NAME_LENGTH, problems);
	const description = readBoundedString(raw.description, 'description', MAX_DESCRIPTION_LENGTH, problems);

	let icon: string | undefined;
	if (raw.icon !== undefined) {
		if (typeof raw.icon !== 'string' || !isRelativePathInsidePackage(raw.icon)) {
			problems.push('"icon" must be a relative path that stays inside the package directory.');
		} else {
			icon = raw.icon;
		}
	}

	let inputSchema: Readonly<Record<string, unknown>> | undefined;
	if (raw.inputSchema !== undefined) {
		if (!isRecord(raw.inputSchema)) {
			problems.push('"inputSchema" must be an object.');
		} else {
			inputSchema = raw.inputSchema;
		}
	}

	let server: ICanvasPackageManifest['server'] | undefined;
	if (!isRecord(raw.server)) {
		problems.push('"server" must be an object.');
	} else {
		const { command, args } = raw.server;
		let valid = true;
		if (typeof command !== 'string' || command.trim().length === 0 || command.length > MAX_COMMAND_LENGTH || command.includes('\0')) {
			problems.push('"server.command" must be a non-empty string.');
			valid = false;
		}
		if (args !== undefined && (!Array.isArray(args) || args.length > MAX_ARGS || !args.every(arg => typeof arg === 'string' && arg.length <= MAX_ARG_LENGTH && !arg.includes('\0')))) {
			problems.push('"server.args" must be an array of strings.');
			valid = false;
		}
		if (valid) {
			server = { command: command as string, args: (args as string[] | undefined) ?? [] };
		}
	}

	if (problems.length > 0 || displayName === undefined || description === undefined || server === undefined) {
		return { problems };
	}
	return { manifest: { id: id as string, displayName, description, icon, inputSchema, server } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBoundedString(value: unknown, name: string, maxLength: number, problems: string[]): string | undefined {
	if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
		problems.push(`"${name}" must be a non-empty string of at most ${maxLength} characters.`);
		return undefined;
	}
	return value;
}

/** Whether `path` is relative and cannot escape the directory it is resolved against. */
function isRelativePathInsidePackage(path: string): boolean {
	if (path.length === 0 || path.length > MAX_ICON_LENGTH || path.includes('\0')) {
		return false;
	}
	// A colon rules out drive letters and URL schemes; leading separators rule out rooted and UNC paths.
	if (path.includes(':') || path.startsWith('/') || path.startsWith('\\')) {
		return false;
	}
	return path.split(/[\\/]/).every(segment => segment !== '..');
}
