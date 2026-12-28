/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';

import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService, IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { isURLDomainTrusted } from '../../../../../platform/url/common/trustedDomains.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { configureOpenerTrustedDomainsHandler, TRUSTED_DOMAINS_STORAGE_KEY } from '../../browser/trustedDomains.js';

suite('Configure Trusted Domains', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function pickAdditionalTrustOption(authority: string) {
		const domain = `https://${authority}`;
		const resource = URI.parse(domain);
		const storage: IStorageService = store.add(new InMemoryStorageService());
		let label: string | undefined;
		const quickInput = new class extends mock<IQuickInputService>() {
			override async pick<T extends IQuickPickItem>(items: QuickPickInput<T>[]): Promise<T | undefined> {
				const option = items.find((item): item is T => item.type !== 'separator' && 'toTrust' in item && item.toTrust !== domain && item.toTrust !== '*');
				label = option?.label;
				return option;
			}
		}();

		await configureOpenerTrustedDomainsHandler([], domain, resource, quickInput, storage, new (mock<IEditorService>())(), NullTelemetryService);
		const stored = storage.getObject<string[]>(TRUSTED_DOMAINS_STORAGE_KEY, StorageScope.APPLICATION, []);
		if (label) {
			assert.ok(isURLDomainTrusted(resource, stored), `The selected rule must trust ${authority}`);
			return { label, stored };
		}
		return undefined;
	}

	test('offers and stores only the registrable domain and its subdomains', async () => {
		if (typeof Origin === 'undefined') {
			assert.strictEqual(await pickAdditionalTrustOption('www.bbc.co.uk'), undefined);
			return;
		}

		for (const [host, domain] of [
			['www.bbc.co.uk', 'bbc.co.uk'],
			['bbc.co.uk', 'bbc.co.uk'],
			['x.alice.github.io', 'alice.github.io'],
			['a.b.example.com', 'example.com'],
			['a.city.kawasaki.jp', 'city.kawasaki.jp'],
			['www.example.com.au:8443', 'example.com.au:8443'],
			['alice.github.io:443', 'alice.github.io:443'],
			['www.bbc.co.uk:', 'bbc.co.uk:'],
			['www.bbc.co.uk\\news:8443', 'bbc.co.uk'],
			['www.example.com:\t8443', 'example.com:8443'],
		]) {
			assert.deepStrictEqual(await pickAdditionalTrustOption(host), {
				label: `Trust ${domain} and all its subdomains`,
				stored: [`*.${domain}`],
			}, host);
		}
	});

	test('omits subdomain trust for public suffixes, non-domain hosts and unsafe authorities', async () => {
		for (const host of ['co.uk', 'github.io', 'foo.kawasaki.jp', 'intranet', '192.0.2.1', '[2001:db8::1]', 'user@example.com', 'example.com:invalid']) {
			assert.strictEqual(await pickAdditionalTrustOption(host), undefined, host);
		}
	});

	test('omits additional trust options when the normalized authority retains spaces or C0 controls', async () => {
		for (const authority of ['www.bbc.co.uk ', 'www.bbc.co.uk:8443 ', 'www.bbc.co.uk\x00', 'www.bbc.co.uk:8443\x1f']) {
			assert.strictEqual(await pickAdditionalTrustOption(authority), undefined, JSON.stringify(authority));
		}
	});

	test('preserves the all-ports option for IPv4 addresses', async () => {
		for (const [authority, address] of [
			['192.0.2.1:8080', '192.0.2.1'],
			['192.0.2.001:8080', '192.0.2.001'],
			['192.0.2.1:8080\\page', '192.0.2.1'],
		]) {
			assert.deepStrictEqual(await pickAdditionalTrustOption(authority), {
				label: `Trust ${address} on all ports`,
				stored: [`${address}:*`],
			});
		}
	});
});

function linkAllowedByRules(link: string, rules: string[]) {
	assert.ok(isURLDomainTrusted(URI.parse(link), rules), `Link\n${link}\n should be allowed by rules\n${JSON.stringify(rules)}`);
}
function linkNotAllowedByRules(link: string, rules: string[]) {
	assert.ok(!isURLDomainTrusted(URI.parse(link), rules), `Link\n${link}\n should NOT be allowed by rules\n${JSON.stringify(rules)}`);
}

suite('Link protection domain matching', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('simple', () => {
		linkNotAllowedByRules('https://x.org', []);

		linkAllowedByRules('https://x.org', ['https://x.org']);
		linkAllowedByRules('https://x.org/foo', ['https://x.org']);

		linkNotAllowedByRules('https://x.org', ['http://x.org']);
		linkNotAllowedByRules('http://x.org', ['https://x.org']);

		linkNotAllowedByRules('https://www.x.org', ['https://x.org']);

		linkAllowedByRules('https://www.x.org', ['https://www.x.org', 'https://y.org']);
	});

	test('localhost', () => {
		linkAllowedByRules('https://127.0.0.1', []);
		linkAllowedByRules('https://127.0.0.1:3000', []);
		linkAllowedByRules('https://localhost', []);
		linkAllowedByRules('https://localhost:3000', []);
		linkAllowedByRules('https://dev.localhost', []);
		linkAllowedByRules('https://dev.localhost:3000', []);
		linkAllowedByRules('https://app.localhost', []);
		linkAllowedByRules('https://api.localhost:8080', []);
		linkAllowedByRules('https://myapp.dev.localhost:8080', []);
	});

	test('* star', () => {
		linkAllowedByRules('https://a.x.org', ['https://*.x.org']);
		linkAllowedByRules('https://a.b.x.org', ['https://*.x.org']);
	});

	test('no scheme', () => {
		linkAllowedByRules('https://a.x.org', ['a.x.org']);
		linkAllowedByRules('https://a.x.org', ['*.x.org']);
		linkAllowedByRules('https://a.b.x.org', ['*.x.org']);
		linkAllowedByRules('https://x.org', ['*.x.org']);
		// https://github.com/microsoft/vscode/issues/249353
		linkAllowedByRules('https://x.org:3000', ['*.x.org:3000']);
	});

	test('sub paths', () => {
		linkAllowedByRules('https://x.org/foo', ['https://x.org/foo']);
		linkAllowedByRules('https://x.org/foo/bar', ['https://x.org/foo']);

		linkAllowedByRules('https://x.org/foo', ['https://x.org/foo/']);
		linkAllowedByRules('https://x.org/foo/bar', ['https://x.org/foo/']);

		linkAllowedByRules('https://x.org/foo', ['x.org/foo']);
		linkAllowedByRules('https://x.org/foo', ['*.org/foo']);

		linkNotAllowedByRules('https://x.org/bar', ['https://x.org/foo']);
		linkNotAllowedByRules('https://x.org/bar', ['x.org/foo']);
		linkNotAllowedByRules('https://x.org/bar', ['*.org/foo']);

		linkAllowedByRules('https://x.org/foo/bar', ['https://x.org/foo']);
		linkNotAllowedByRules('https://x.org/foo2', ['https://x.org/foo']);

		linkNotAllowedByRules('https://www.x.org/foo', ['https://x.org/foo']);

		linkNotAllowedByRules('https://a.x.org/bar', ['https://*.x.org/foo']);
		linkNotAllowedByRules('https://a.b.x.org/bar', ['https://*.x.org/foo']);

		linkAllowedByRules('https://github.com', ['https://github.com/foo/bar', 'https://github.com']);
	});

	test('ports', () => {
		linkNotAllowedByRules('https://x.org:8080/foo/bar', ['https://x.org:8081/foo']);
		linkAllowedByRules('https://x.org:8080/foo/bar', ['https://x.org:*/foo']);
		linkAllowedByRules('https://x.org/foo/bar', ['https://x.org:*/foo']);
		linkAllowedByRules('https://x.org:8080/foo/bar', ['https://x.org:8080/foo']);
	});

	test('ip addresses', () => {
		linkAllowedByRules('http://192.168.1.7/', ['http://192.168.1.7/']);
		linkAllowedByRules('http://192.168.1.7/', ['http://192.168.1.7']);
		linkAllowedByRules('http://192.168.1.7/', ['http://192.168.1.*']);

		linkNotAllowedByRules('http://192.168.1.7:3000/', ['http://192.168.*.6:*']);
		linkAllowedByRules('http://192.168.1.7:3000/', ['http://192.168.1.7:3000/']);
		linkAllowedByRules('http://192.168.1.7:3000/', ['http://192.168.1.7:*']);
		linkAllowedByRules('http://192.168.1.7:3000/', ['http://192.168.1.*:*']);
		linkNotAllowedByRules('http://192.168.1.7:3000/', ['http://192.168.*.6:*']);
	});

	test('scheme match', () => {
		linkAllowedByRules('http://192.168.1.7/', ['http://*']);
		linkAllowedByRules('http://twitter.com', ['http://*']);
		linkAllowedByRules('http://twitter.com/hello', ['http://*']);
		linkNotAllowedByRules('https://192.168.1.7/', ['http://*']);
		linkNotAllowedByRules('https://twitter.com/', ['http://*']);
	});

	test('case normalization', () => {
		// https://github.com/microsoft/vscode/issues/99294
		linkAllowedByRules('https://github.com/microsoft/vscode/issues/new', ['https://github.com/microsoft']);
		linkAllowedByRules('https://github.com/microsoft/vscode/issues/new', ['https://github.com/microsoft']);
	});

	test('ignore query & fragment - https://github.com/microsoft/vscode/issues/156839', () => {
		linkAllowedByRules('https://github.com/login/oauth/authorize?foo=4', ['https://github.com/login/oauth/authorize']);
		linkAllowedByRules('https://github.com/login/oauth/authorize#foo', ['https://github.com/login/oauth/authorize']);
	});

	test('ensure individual parts of url are compared and wildcard does not leak out', () => {
		linkNotAllowedByRules('https://x.org/github.com', ['https://*.github.com']);
		linkNotAllowedByRules('https://x.org/y.github.com', ['https://*.github.com']);
	});
});
