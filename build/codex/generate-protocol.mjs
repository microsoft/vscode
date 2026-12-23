/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Regenerate vendored codex app-server protocol types.
//
// Resolution order for the codex binary:
//   1. $CODEX_BIN
//   2. The platform package resolved from @openai/codex (npm and pnpm layouts)
//   3. node_modules/@openai/codex-<platform>-<arch>/vendor/.../bin/codex
//   4. `which codex`
//
// The locally installed binary's --version must match build/codex/codex-version.txt
// unless --no-version-check is passed.
//
// Output: src/vs/platform/agentHost/node/codex/protocol/generated/codexProtocol.ts

import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, statSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { bundleProtocol } from './bundleProtocol.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const VERSION_FILE = path.join(REPO_ROOT, 'build', 'codex', 'codex-version.txt');
const OUT_DIR = path.join(REPO_ROOT, 'src', 'vs', 'platform', 'agentHost', 'node', 'codex', 'protocol', 'generated');
const PROTOCOL_FILE = 'codexProtocol.ts';
const FORMATTER = path.join(REPO_ROOT, 'build', 'lib', 'formatter.ts');

function resolveCodexBinary(repoRoot = REPO_ROOT) {
	if (process.env.CODEX_BIN) {
		return process.env.CODEX_BIN;
	}
	const platformMap = {
		'linux-x64': '@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
		'linux-arm64': '@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/bin/codex',
		'darwin-x64': '@openai/codex-darwin-x64/vendor/x86_64-apple-darwin/bin/codex',
		'darwin-arm64': '@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex',
		'win32-x64': '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
		'win32-arm64': '@openai/codex-win32-arm64/vendor/aarch64-pc-windows-msvc/bin/codex.exe',
	};
	const key = `${process.platform}-${process.arch}`;
	const rel = platformMap[key];
	if (rel) {
		try {
			const fromRepo = createRequire(path.join(repoRoot, 'package.json'));
			const fromCodex = createRequire(fromRepo.resolve('@openai/codex/package.json'));
			return fromCodex.resolve(rel);
		} catch (error) {
			if (error.code !== 'MODULE_NOT_FOUND') {
				throw error;
			}
		}
		const candidate = path.join(repoRoot, 'node_modules', rel);
		try {
			statSync(candidate);
			return candidate;
		} catch (error) {
			if (error.code !== 'ENOENT') {
				throw error;
			}
		}
	}
	const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], { encoding: 'utf8' });
	if (which.status === 0) {
		return which.stdout.trim().split(/\r?\n/)[0];
	}
	throw new Error('Cannot locate codex binary. Install via `pnpm install` (vendors @openai/codex) or set $CODEX_BIN.');
}

function readBinaryVersion(bin) {
	const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
	if (r.status !== 0) {
		throw new Error(`codex --version failed:\n${r.stderr}`);
	}
	// Output looks like: "codex-cli 0.134.0"
	const m = r.stdout.match(/(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/);
	if (!m) {
		throw new Error(`Could not parse codex version from: ${r.stdout}`);
	}
	return m[1];
}

function readPinnedVersion() {
	return readFileSync(VERSION_FILE, 'utf8').trim();
}

/** Normalize en dashes in comments without changing TypeScript tokens. */
function normalizeCommentDashes(text) {
	if (!text.includes('\u2013')) {
		return text;
	}
	const sourceFile = ts.createSourceFile('protocol.ts', text, ts.ScriptTarget.Latest);
	let result = text;
	const normalize = (pos, end) => {
		// Both characters use one UTF-16 code unit, so offsets remain valid.
		result = result.slice(0, pos) + result.slice(pos, end).replace(/\u2013/g, '-') + result.slice(end);
	};
	const visit = node => {
		ts.forEachLeadingCommentRange(text, node.pos, normalize);
		ts.forEachTrailingCommentRange(text, node.end, normalize);
		for (const child of node.getChildren(sourceFile)) {
			visit(child);
		}
	};
	visit(sourceFile);
	return result;
}

function generate(bin, outDir, codexVersion) {
	const tmp = mkdtempSync(path.join(tmpdir(), 'codex-gen-'));
	try {
		execFileSync(bin, ['app-server', 'generate-ts', '--out', tmp, '--experimental']);
		const file = path.join(tmp, PROTOCOL_FILE);
		writeFileSync(file, bundleProtocol(tmp, codexVersion));
		execFileSync(process.execPath, ['--experimental-strip-types', FORMATTER, '--replace', file], { cwd: REPO_ROOT });
		const formatted = normalizeCommentDashes(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));

		mkdirSync(outDir, { recursive: true });
		writeFileSync(path.join(outDir, PROTOCOL_FILE), formatted);
		for (const entry of readdirSync(outDir)) {
			if (entry !== 'README.md' && entry !== PROTOCOL_FILE) {
				rmSync(path.join(outDir, entry), { recursive: true, force: true });
			}
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

function main() {
	const noVersionCheck = process.argv.slice(2).includes('--no-version-check');
	const bin = resolveCodexBinary();
	const binVersion = readBinaryVersion(bin);
	const pinnedVersion = readPinnedVersion();

	console.log(`codex binary: ${bin}`);
	console.log(`codex --version: ${binVersion}`);
	console.log(`pinned version: ${pinnedVersion}`);

	if (!noVersionCheck && binVersion !== pinnedVersion) {
		console.error(`\nVersion mismatch: binary is ${binVersion}, pinned is ${pinnedVersion}.`);
		console.error(`Either update ${path.relative(REPO_ROOT, VERSION_FILE)} or install the matching codex version.`);
		console.error(`Use --no-version-check to override.`);
		process.exit(1);
	}

	generate(bin, OUT_DIR, binVersion);
	console.log(`\nWrote ${path.relative(REPO_ROOT, path.join(OUT_DIR, PROTOCOL_FILE))}`);
}

// Only generate when invoked directly (e.g. `pnpm run codex:gen-protocol`), not when
// imported by the freshness check (build/codex/check-protocol-sync.ts).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main();
}

export { REPO_ROOT, OUT_DIR, VERSION_FILE, resolveCodexBinary, readBinaryVersion, readPinnedVersion, normalizeCommentDashes, generate };
