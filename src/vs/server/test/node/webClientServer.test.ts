/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { promises } from 'fs';
import { FileAccess } from '../../../base/common/network.js';
import { htmlAttributeEncodeValue } from '../../../base/common/strings.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import type * as http from 'http';
import { VSBuffer, newWriteableBufferStream } from '../../../base/common/buffer.js';
import { URI } from '../../../base/common/uri.js';
import { IRequestContext, IRequestOptions } from '../../../base/parts/request/common/request.js';
import { IProductService } from '../../../platform/product/common/productService.js';
import { IRequestService } from '../../../platform/request/common/request.js';
import { ServerConnectionToken, ServerConnectionTokenType } from '../../node/serverConnectionToken.js';
import { WebClientServer, createNlsUrl, createScriptNonce, createWorkbenchContentSecurityPolicy, isSafeBasePath, renderWorkbenchTemplate } from '../../node/webClientServer.js';

/**
 * Decodes the five entities produced by `htmlAttributeEncodeValue`, the same way a browser
 * does when reading a quoted attribute value back via `getAttribute()`.
 */
function decodeHtmlAttribute(value: string): string {
	return value.replace(/&(lt|gt|quot|apos|amp);/g, (_, entity) => {
		switch (entity) {
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos': return '\'';
			case 'amp': return '&';
		}
		return _;
	});
}

function getAttributeValue(html: string, elementId: string): string {
	const match = new RegExp(`<meta id="${elementId}" data-settings="([^"]*)"`).exec(html);
	assert.ok(match, `expected a data-settings attribute on ${elementId}`);
	return match[1];
}

async function readWorkbenchTemplate(): Promise<string> {
	const templatePath = FileAccess.asFileUri('vs/code/browser/workbench/workbench.html').fsPath;
	return (await promises.readFile(templatePath)).toString();
}

suite('WebClientServer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('escapes workbench template substitutions', async () => {
		const template = await readWorkbenchTemplate();
		const forwardedPrefix = `/'); alert(document.cookie); new URL('x`;
		const localeUrl = `https://example.com/fr"><script>alert(document.cookie)</script><x/nls.messages.js`;
		const values = {
			WORKBENCH_WEB_CONFIGURATION: JSON.stringify({ serverBasePath: forwardedPrefix }),
			WORKBENCH_AUTH_SESSION: '',
			WORKBENCH_WEB_BASE_URL: forwardedPrefix,
			WORKBENCH_NLS_URL: localeUrl,
			WORKBENCH_NLS_FALLBACK_URL: '/static/out/nls.messages.js',
			WORKBENCH_SCRIPT_NONCE: createScriptNonce()
		};

		const rendered = renderWorkbenchTemplate(template, values);

		assert.deepStrictEqual({
			scriptElementCount: rendered.match(/<script(?:\s|>)/g)?.length,
			inlineScriptWithoutNonceCount: rendered.match(/<script(?![^>]*\bsrc=)(?![^>]*\bnonce=)[^>]*>/g)?.length ?? 0,
			containsRawForwardedPrefix: rendered.includes(forwardedPrefix),
			containsRawLocaleUrl: rendered.includes(localeUrl),
			containsEncodedForwardedPrefix: rendered.includes(htmlAttributeEncodeValue(forwardedPrefix)),
			containsEncodedLocaleUrl: rendered.includes(htmlAttributeEncodeValue(localeUrl))
		}, {
			scriptElementCount: 6,
			inlineScriptWithoutNonceCount: 0,
			containsRawForwardedPrefix: false,
			containsRawLocaleUrl: false,
			containsEncodedForwardedPrefix: true,
			containsEncodedLocaleUrl: true
		});
	});

	test('round-trips the workbench configuration through attribute encoding', async () => {
		const template = await readWorkbenchTemplate();
		const configuration = {
			remoteAuthority: 'localhost:3000',
			serverBasePath: '/proxy&a=1',
			folderUri: { scheme: 'vscode-remote', path: '/it\'s/a "folder"/<x>' }
		};
		const baseUrl = '/proxy&a=1/stable/static';

		const rendered = renderWorkbenchTemplate(template, {
			WORKBENCH_WEB_CONFIGURATION: JSON.stringify(configuration),
			WORKBENCH_AUTH_SESSION: '',
			WORKBENCH_WEB_BASE_URL: baseUrl,
			WORKBENCH_NLS_URL: '',
			WORKBENCH_NLS_FALLBACK_URL: `${baseUrl}/out/nls.messages.js`,
			WORKBENCH_SCRIPT_NONCE: createScriptNonce()
		});

		assert.deepStrictEqual({
			configuration: JSON.parse(decodeHtmlAttribute(getAttributeValue(rendered, 'vscode-workbench-web-configuration'))),
			baseUrl: decodeHtmlAttribute(getAttributeValue(rendered, 'vscode-workbench-web-base-url'))
		}, {
			configuration,
			baseUrl
		});
	});

	test('authorizes exactly the rendered inline scripts via the request nonce', async () => {
		const template = await readWorkbenchTemplate();
		const scriptNonce = createScriptNonce();

		const rendered = renderWorkbenchTemplate(template, {
			WORKBENCH_WEB_CONFIGURATION: '{}',
			WORKBENCH_AUTH_SESSION: '',
			WORKBENCH_WEB_BASE_URL: '/static',
			WORKBENCH_NLS_URL: '',
			WORKBENCH_NLS_FALLBACK_URL: '/static/out/nls.messages.js',
			WORKBENCH_SCRIPT_NONCE: scriptNonce
		});
		const policy = createWorkbenchContentSecurityPolicy(scriptNonce, undefined, 'localhost:3000', false);

		assert.deepStrictEqual({
			renderedNonces: [...new Set(Array.from(rendered.matchAll(/nonce="([^"]*)"/g), match => match[1]))],
			policyAuthorizesRenderedNonce: policy.includes(`'nonce-${scriptNonce}'`)
		}, {
			renderedNonces: [scriptNonce],
			policyAuthorizesRenderedNonce: true
		});
	});

	test('uses a unique nonce without hashing rendered scripts', () => {
		const firstNonce = createScriptNonce();
		const secondNonce = createScriptNonce();
		const injectedScriptHash = `'sha256-${createHash('sha256').update('alert(document.cookie)').digest('base64')}'`;
		const policy = createWorkbenchContentSecurityPolicy(firstNonce, 'https://example.com/nls/', 'localhost:3000', false);

		assert.deepStrictEqual({
			noncesDiffer: firstNonce !== secondNonce,
			hasRequestNonce: policy.includes(`'nonce-${firstNonce}'`),
			hasStaticNonce: policy.includes('nonce-1nline-m4p'),
			hasInjectedScriptHash: policy.includes(injectedScriptHash)
		}, {
			noncesDiffer: true,
			hasRequestNonce: true,
			hasStaticNonce: false,
			hasInjectedScriptHash: false
		});
	});

	test('encodes the locale as one NLS URL path segment', () => {
		const locale = `fr"><script>alert(document.cookie)</script><x`;

		assert.strictEqual(
			createNlsUrl('https://example.com/nls/', 'commit', '1.0.0', locale),
			'https://example.com/nls/commit/1.0.0/fr%22%3E%3Cscript%3Ealert(document.cookie)%3C%2Fscript%3E%3Cx/nls.messages.js'
		);
	});

	test('only accepts absolute paths as a forwarded base path', () => {
		const basePaths = [
			'/',
			'/proxy',
			'/user/123/vscode',
			'//evil.com',
			'/\\evil.com',
			'https://evil.com',
			'evil.com',
			'/proxy?next=https://evil.com',
			'/proxy#fragment',
			'/proxy\r\nLocation: https://evil.com'
		];

		assert.deepStrictEqual(basePaths.map(isSafeBasePath), [
			true,
			true,
			true,
			false,
			false,
			false,
			false,
			false,
			false,
			false
		]);
	});

	suite('web extension resource', () => {

		async function request(resourcePath: string): Promise<{ status: number; upstreamUrls: string[] }> {
			const upstreamUrls: string[] = [];
			const requestService = {
				request: async (options: IRequestOptions): Promise<IRequestContext> => {
					upstreamUrls.push(options.url!);
					const stream = newWriteableBufferStream();
					stream.end(VSBuffer.fromString('{}'));
					return { res: { headers: {}, statusCode: 200 }, stream };
				}
			} as Partial<IRequestService> as IRequestService;
			const productService = { extensionsGallery: { resourceUrlTemplate: 'https://{publisher}.vscode-unpkg.net/{publisher}/{name}/{version}/{path}' } } as Partial<IProductService> as IProductService;
			const server = new WebClientServer(
				new ServerConnectionToken(ServerConnectionTokenType.None), '/', '/',
				undefined!, { error() { } } as never, requestService, productService, undefined!);

			let status = 0;
			const res = { writeHead: (code: number) => { status = code; }, end: () => { } } as Partial<http.ServerResponse> as http.ServerResponse;
			await server.handle({ headers: {} } as http.IncomingMessage, res, new URL('http://localhost/'), `/web-extension-resource/${resourcePath}`);
			return { status, upstreamUrls };
		}

		test('proxies resources whose authority matches the template', async () => {
			assert.deepStrictEqual(await request('vscodevim.vscode-unpkg.net/vscodevim/vim/1.33.1/extension/package.json'), {
				status: 200,
				upstreamUrls: [URI.parse('https://vscodevim.vscode-unpkg.net/vscodevim/vim/1.33.1/extension/package.json').toString(true)]
			});
		});

		test('rejects mismatched authorities and traversal attempts', async () => {
			const results = [];
			for (const resourcePath of [
				'vscodevim.evil.com/vscodevim/vim/1.0.0/package.json',
				'evil.com/a/b/c/d',
				'../vscode-unpkg.net/a/b',
				'..%2Fevil.com/a/b',
				'%2Fvscodevim.vscode-unpkg.net/a/b/c/d',
			]) {
				results.push(await request(resourcePath));
			}
			assert.deepStrictEqual(results, results.map(() => ({ status: 403, upstreamUrls: [] })));
		});
	});
});
