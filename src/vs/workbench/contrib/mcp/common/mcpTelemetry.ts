/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { FileOperationError, FileOperationResult } from '../../../../platform/files/common/files.js';
import { McpGalleryServerUrlError, UnsupportedMcpGalleryPackageError } from '../../../../platform/mcp/common/mcpGalleryService.js';

export async function hashMcpTelemetryValue(value: string, digestFn: (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer> = data => crypto.subtle.digest('SHA-256', data)): Promise<string> {
	try {
		const digest = await digestFn(new TextEncoder().encode(value));
		return `sha256:${encodeHex(VSBuffer.wrap(new Uint8Array(digest)))}`;
	} catch {
		return 'redacted';
	}
}

export type ServerBootData = {
	supportsLogging: boolean;
	supportsPrompts: boolean;
	supportsResources: boolean;
	toolCount: number;
	serverName: string;
	serverVersion: string;
};

export type ServerBootClassification = {
	owner: 'connor4312';
	comment: 'Details the capabilities of the MCP server';
	supportsLogging: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the server supports logging' };
	supportsPrompts: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the server supports prompts' };
	supportsResources: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the server supports resource' };
	toolCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of tools the server advertises' };
	serverName: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-256 hash of the self-reported MCP server name, or redacted if hashing fails.' };
	serverVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The version of the MCP server' };
};

export type ElicitationTelemetryData = {
	serverName: string;
	serverVersion: string;
};

export type ElicitationTelemetryClassification = {
	owner: 'connor4312';
	comment: 'Triggered when elictation is requested';
	serverName: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-256 hash of the self-reported MCP server name, or redacted if hashing fails.' };
	serverVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The version of the MCP server' };
};

export type McpServerInstallErrorCategory =
	| 'canceled'
	| 'filePermissionDenied'
	| 'fileReadOnly'
	| 'fileModifiedSince'
	| 'fileNotFound'
	| 'fileSystemError'
	| 'galleryServerUrlError'
	| 'unsupportedGalleryPackage'
	| 'typeError'
	| 'parseError'
	| 'noServerPackage'
	| 'notSupported'
	| 'invalidLocation'
	| 'installFailed'
	| 'unsupportedPackageRegistry'
	| 'noFileSystemProvider'
	| 'unknown';

export type McpServerInstallData = {
	serverName: string;
	source: 'gallery' | 'local';
	scope: string;
	success: boolean;
	error?: McpServerInstallErrorCategory;
	hasInputs: boolean;
};

export type McpServerInstallClassification = {
	owner: 'connor4312';
	comment: 'MCP server installation event tracking';
	serverName: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The gallery name of the MCP server, or a SHA-256 hash for local installs (redacted if hashing fails).' };
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Installation source (gallery or local)' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Installation scope (user, workspace, etc.)' };
	success: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether installation succeeded' };
	error?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded error category if installation failed.' };
	hasInputs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the server requires input configuration' };
};

export function getMcpServerInstallErrorCategory(error: unknown): McpServerInstallErrorCategory {
	if (isCancellationError(error)) {
		return 'canceled';
	}
	if (error instanceof FileOperationError) {
		switch (error.fileOperationResult) {
			case FileOperationResult.FILE_PERMISSION_DENIED: return 'filePermissionDenied';
			case FileOperationResult.FILE_WRITE_LOCKED: return 'fileReadOnly';
			case FileOperationResult.FILE_MODIFIED_SINCE: return 'fileModifiedSince';
			case FileOperationResult.FILE_NOT_FOUND: return 'fileNotFound';
			default: return 'fileSystemError';
		}
	}
	if (error instanceof McpGalleryServerUrlError || (error instanceof Error && error.name === 'McpGalleryServerUrlError')) {
		return 'galleryServerUrlError';
	}
	if (error instanceof UnsupportedMcpGalleryPackageError || (error instanceof Error && error.name === 'UnsupportedMcpGalleryPackageError')) {
		return 'unsupportedGalleryPackage';
	}
	if (error instanceof TypeError || (error instanceof Error && error.name === 'TypeError')) {
		return 'typeError';
	}
	if (error instanceof Error) {
		const message = error.message;
		if (message.startsWith('Failed to parse scanned MCP servers:')) {
			return 'parseError';
		}
		if (message === 'No server package found') {
			return 'noServerPackage';
		}
		if (message === 'Not supported' || message === 'Method not supported.') {
			return 'notSupported';
		}
		if (message.startsWith('Invalid MCP server location')) {
			return 'invalidLocation';
		}
		if (message.startsWith('Failed to install MCP server')) {
			return 'installFailed';
		}
		if (message.startsWith('Unsupported MCP server package registry type:')) {
			return 'unsupportedPackageRegistry';
		}
		if (message.startsWith('ENOPRO:')) {
			return 'noFileSystemProvider';
		}
	}
	return 'unknown';
}
