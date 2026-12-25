/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { normalizeDomain, normalizeDomainPattern, extractDomainPattern, matchesDomainPattern, extractDomainFromUri, isDomainAllowed } from '../../common/domainMatcher.js';

suite('domainMatcher', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('normalizeDomain', () => {

		test('returns undefined for empty/falsy input', () => {
			assert.deepStrictEqual(
				[normalizeDomain(undefined), normalizeDomain(''), normalizeDomain('  ')],
				[undefined, undefined, undefined]
			);
		});

		test('lowercases and trims', () => {
			assert.strictEqual(normalizeDomain('  Example.COM  '), 'example.com');
		});

		test('strips user info', () => {
			assert.strictEqual(normalizeDomain('user@example.com'), 'example.com');
		});

		test('strips port', () => {
			assert.strictEqual(normalizeDomain('example.com:8080'), 'example.com');
		});

		test('strips trailing dots', () => {
			assert.strictEqual(normalizeDomain('example.com..'), 'example.com');
		});

		test('rejects paths', () => {
			assert.strictEqual(normalizeDomain('example.com/path'), undefined);
		});

		test('rejects . and ..', () => {
			assert.deepStrictEqual(
				[normalizeDomain('.'), normalizeDomain('..')],
				[undefined, undefined]
			);
		});

		test('accepts bare wildcard', () => {
			assert.strictEqual(normalizeDomain('*'), '*');
		});

		test('accepts wildcard prefix', () => {
			assert.strictEqual(normalizeDomain('*.example.com'), '*.example.com');
		});

		test('strips trailing punctuation', () => {
			assert.strictEqual(normalizeDomain('example.com,'), 'example.com');
			assert.strictEqual(normalizeDomain('example.com;'), 'example.com');
			assert.strictEqual(normalizeDomain('example.com)'), 'example.com');
		});

		test('rejects file-extension-like TLDs when not from URL', () => {
			assert.strictEqual(normalizeDomain('foo.js'), undefined);
			assert.strictEqual(normalizeDomain('foo.json'), undefined);
			assert.strictEqual(normalizeDomain('foo.ts'), undefined);
		});

		test('allows file-extension-like TLDs when fromUrl is true', () => {
			assert.strictEqual(normalizeDomain('foo.js', true), 'foo.js');
		});

		test('rejects invalid characters', () => {
			assert.strictEqual(normalizeDomain('exam ple.com'), undefined);
			assert.strictEqual(normalizeDomain('example!.com'), undefined);
		});

		test('handles complex valid domains', () => {
			assert.strictEqual(normalizeDomain('sub.domain.example.com'), 'sub.domain.example.com');
		});
	});

	suite('extractDomainPattern', () => {

		test('returns trimmed input when no scheme', () => {
			assert.strictEqual(extractDomainPattern('  example.com  '), 'example.com');
		});

		test('returns bare wildcard as-is', () => {
			assert.strictEqual(extractDomainPattern('*'), '*');
		});

		test('extracts authority from URL', () => {
			assert.strictEqual(extractDomainPattern('https://example.com/path'), 'example.com');
		});

		test('extracts authority with port from URL', () => {
			assert.strictEqual(extractDomainPattern('http://example.com:8080/path'), 'example.com:8080');
		});
	});

	suite('normalizeDomainPattern', () => {

		test('canonicalizes Unicode wildcard suffixes', () => {
			const patterns = [
				'*.b\u00fccher.de',
				'*.B\u00dcCHER.DE',
				'  *.b\u00fccher.de.  ',
				'*.b\u00fccher.de:443',
				'https://*.b\u00fccher.de:443/private',
				'*.xn--bcher-kva.de',
			];

			assert.deepStrictEqual(
				patterns.map(pattern => normalizeDomainPattern(pattern)),
				patterns.map(() => '*.xn--bcher-kva.de'),
			);
		});
	});

	suite('matchesDomainPattern', () => {

		test('exact match', () => {
			assert.strictEqual(matchesDomainPattern('example.com', 'example.com'), true);
			assert.strictEqual(matchesDomainPattern('example.com', 'other.com'), false);
		});

		test('case insensitive', () => {
			assert.strictEqual(matchesDomainPattern('example.com', 'Example.COM'), true);
		});

		test('bare wildcard matches anything', () => {
			assert.strictEqual(matchesDomainPattern('example.com', '*'), true);
			assert.strictEqual(matchesDomainPattern('anything.test', '*'), true);
		});

		test('wildcard prefix matches subdomains', () => {
			assert.strictEqual(matchesDomainPattern('sub.example.com', '*.example.com'), true);
			assert.strictEqual(matchesDomainPattern('deep.sub.example.com', '*.example.com'), true);
			assert.strictEqual(matchesDomainPattern('example.com', '*.example.com'), true);
		});

		test('wildcard prefix does not match unrelated domains', () => {
			assert.strictEqual(matchesDomainPattern('notexample.com', '*.example.com'), false);
		});

		test('matches Unicode wildcard patterns against canonical IDN hosts', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('xn--bcher-kva.de', '*.b\u00fccher.de'),
				matchesDomainPattern('sub.xn--bcher-kva.de', '*.b\u00fccher.de'),
				matchesDomainPattern('deep.sub.xn--bcher-kva.de', '*.b\u00fccher.de'),
				matchesDomainPattern('notxn--bcher-kva.de', '*.b\u00fccher.de'),
				matchesDomainPattern('xn--bcher-kva.de.example.com', '*.b\u00fccher.de'),
				matchesDomainPattern('example.com', '*.b\u00fccher.de'),
				matchesDomainPattern('xn--bcher-kva.de', 'b\u00fccher.de'),
				matchesDomainPattern('sub.xn--bcher-kva.de', 'b\u00fccher.de'),
				matchesDomainPattern('xn--bcher-kva.de', '*.xn--bcher-kva.de'),
				matchesDomainPattern('sub.xn--bcher-kva.de', '*.xn--bcher-kva.de'),
			], [
				true,
				true,
				true,
				false,
				false,
				false,
				true,
				false,
				true,
				true,
			]);
		});

		test('matches domain from URL pattern', () => {
			assert.strictEqual(matchesDomainPattern('example.com', 'https://example.com/page'), true);
		});

		test('matches explicitly configured local and private host patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('localhost', 'localhost'),
				matchesDomainPattern('sub.localhost', '*.localhost'),
				matchesDomainPattern('127.0.0.1', '127.0.0.1'),
				matchesDomainPattern('0.0.0.0', '0.0.0.0'),
				matchesDomainPattern('service.internal', 'service.internal'),
				matchesDomainPattern('localhost', 'other.localhost'),
			], [
				true,
				true,
				true,
				true,
				true,
				false,
			]);
		});

		test('canonicalizes alternative IPv4 administrator patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('127.0.0.1', '127.1'),
				matchesDomainPattern('127.0.0.1', '0177.0.0.1'),
				matchesDomainPattern('127.0.0.1', '0x7f000001'),
				matchesDomainPattern('127.0.0.1', '2130706433'),
				matchesDomainPattern('192.168.1.1', '0300.0250.01.01'),
				matchesDomainPattern('169.254.169.254', '0xa9fea9fe'),
			], [
				true,
				true,
				true,
				true,
				true,
				true,
			]);
		});

		test('matches bracketed and bare IPv6 patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('[::1]', '[::1]'),
				matchesDomainPattern('[::1]', '::1'),
				matchesDomainPattern('[fd00::1]', 'fd00::1'),
				matchesDomainPattern('fd00', 'fd00::1'),
				matchesDomainPattern('[2001:db8::1]', '2001:0db8:0:0:0:0:0:1'),
				matchesDomainPattern('[2001:db8::1]', '2001:db8::2'),
			], [
				true,
				true,
				true,
				false,
				true,
				false,
			]);
		});

		test('returns false for invalid pattern', () => {
			assert.strictEqual(matchesDomainPattern('example.com', ''), false);
		});

		test('matches bare administrator patterns outside well-known public suffixes', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('evil.xyz', 'evil.xyz'),
				matchesDomainPattern('evil.co.uk', 'evil.co.uk'),
				matchesDomainPattern('evil.ru', 'evil.ru'),
				matchesDomainPattern('evil.app', 'evil.app'),
				matchesDomainPattern('evil.cn', 'evil.cn'),
				matchesDomainPattern('evil.info', 'evil.info'),
				matchesDomainPattern('evil.biz', 'evil.biz'),
				matchesDomainPattern('evil.de', 'evil.de'),
				matchesDomainPattern('evil.jp', 'evil.jp'),
				matchesDomainPattern('evil.site', 'evil.site'),
				matchesDomainPattern('evil.zip', 'evil.zip'),
				matchesDomainPattern('metadata.internal', 'metadata.internal'),
				matchesDomainPattern('host.local', 'host.local'),
				matchesDomainPattern('db.corp', 'db.corp'),
				matchesDomainPattern('srv.lan', 'srv.lan'),
				matchesDomainPattern('169.254.169.254', '169.254.169.254'),
				matchesDomainPattern('10.0.0.5', '10.0.0.5'),
				matchesDomainPattern('127.0.0.1', '127.0.0.1'),
				matchesDomainPattern('192.168.1.1', '192.168.1.1'),
				matchesDomainPattern('localhost', 'localhost'),
				matchesDomainPattern('metadata', 'metadata'),
				matchesDomainPattern('metadata.google.internal', 'metadata.google.internal'),
			], [
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
				true,
			]);
		});

		test('matches wildcard administrator patterns outside well-known public suffixes', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('service.internal', '*.internal'),
				matchesDomainPattern('service.corp', '*.corp'),
				matchesDomainPattern('service.lan', '*.lan'),
				matchesDomainPattern('service.corp.local', '*.corp.local'),
				matchesDomainPattern('service.co.uk', '*.co.uk'),
				matchesDomainPattern('service.example.co.uk', '*.example.co.uk'),
			], [
				true,
				true,
				true,
				true,
				true,
				true,
			]);
		});

		test('canonicalizes wildcard IPv4 administrator patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('[::ffff:7f00:1]', '*.127.0.0.1'),
				matchesDomainPattern('[::7f00:1]', '*.127.0.0.1'),
				matchesDomainPattern('127.0.0.1', '*.127.1'),
				matchesDomainPattern('[::ffff:7f00:1]', '*.0x7f000001'),
				matchesDomainPattern('[::ffff:7f00:1]', '*.0177.0.0.1'),
				matchesDomainPattern('[::1]', '*.127.0.0.1'),
			], [
				true,
				true,
				true,
				true,
				true,
				false,
			]);
		});

		test('matches unbracketed IPv6 administrator patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('[::1]', '::1'),
				matchesDomainPattern('[::1]', '0:0:0:0:0:0:0:1'),
				matchesDomainPattern('[::ffff:7f00:1]', '::ffff:127.0.0.1'),
				matchesDomainPattern('[fe80::1]', 'fe80::1'),
			], [
				true,
				true,
				true,
				true,
			]);
		});

		test('matches IPv4-mapped IPv6 literals against IPv4 patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('[::ffff:7f00:1]', '127.0.0.1'),
				matchesDomainPattern('[::ffff:a9fe:a9fe]', '169.254.169.254'),
			], [
				true,
				true,
			]);
		});

		test('matches IPv4 literals and embedded IPv4 patterns symmetrically', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('127.0.0.1', '[::ffff:127.0.0.1]'),
				matchesDomainPattern('[::7f00:1]', '127.0.0.1'),
				matchesDomainPattern('127.0.0.1', '[::127.0.0.1]'),
				matchesDomainPattern('[::1]', '0.0.0.1'),
			], [
				true,
				true,
				true,
				false,
			]);
		});
	});

	suite('extractDomainFromUri', () => {

		test('extracts domain from https URI', () => {
			assert.strictEqual(extractDomainFromUri(URI.parse('https://example.com/path')), 'example.com');
		});

		test('strips port', () => {
			assert.strictEqual(extractDomainFromUri(URI.parse('https://example.com:443/path')), 'example.com');
		});

		test('uses the last user information separator', () => {
			assert.deepStrictEqual([
				extractDomainFromUri(URI.parse('http://a@b@127.0.0.1:8931/private')),
				extractDomainFromUri(URI.parse('http://a%40b@127.0.0.1:8931/private')),
			], [
				'127.0.0.1',
				'127.0.0.1',
			]);
		});

		test('returns undefined for empty authority', () => {
			assert.strictEqual(extractDomainFromUri(URI.from({ scheme: 'file', path: '/tmp/test' })), undefined);
		});

		test('rejects authorities whose percent-decoded representation changes the host', () => {
			assert.strictEqual(
				extractDomainFromUri(URI.parse('http://169.254.169.254%40allowed.com/private')),
				undefined
			);
		});

		test('rejects percent-encoded path separators in authorities', () => {
			assert.deepStrictEqual([
				extractDomainFromUri(URI.parse('https://evil.com%2fx/')),
				extractDomainFromUri(URI.parse('https://evil.com%5c/')),
			], [
				undefined,
				undefined,
			]);
		});

		test('extracts and canonicalizes IPv6 literals', () => {
			assert.deepStrictEqual([
				extractDomainFromUri(URI.parse('http://[::1]:3000/path')),
				extractDomainFromUri(URI.parse('http://[0:0:0:0:0:0:0:1]/path')),
				extractDomainFromUri(URI.parse('http://[::ffff:127.0.0.1]/path')),
				extractDomainFromUri(URI.parse('http://[::ffff:7f00:1]/path')),
				extractDomainFromUri(URI.parse('https://[2001:0db8:0:0:0:0:0:1]/path')),
				extractDomainFromUri(URI.parse('https://[fe80:0:0:0:0:0:0:1]/path')),
			], [
				'[::1]',
				'[::1]',
				'[::ffff:7f00:1]',
				'[::ffff:7f00:1]',
				'[2001:db8::1]',
				'[fe80::1]',
			]);
		});

		test('returns undefined for malformed IPv6 authorities', () => {
			assert.deepStrictEqual([
				extractDomainFromUri(URI.from({ scheme: 'http', authority: '[::1', path: '/' })),
				extractDomainFromUri(URI.from({ scheme: 'http', authority: '::1]', path: '/' })),
				extractDomainFromUri(URI.from({ scheme: 'http', authority: '[::1]extra', path: '/' })),
				extractDomainFromUri(URI.from({ scheme: 'http', authority: '[fe80::1%25eth0]', path: '/' })),
			], [
				undefined,
				undefined,
				undefined,
				undefined,
			]);
		});
	});

	suite('isDomainAllowed', () => {

		test('denies everything when both lists empty', () => {
			assert.strictEqual(isDomainAllowed('example.com', [], []), false);
		});

		test('denied takes precedence over allowed', () => {
			assert.strictEqual(isDomainAllowed('evil.com', ['*.com'], ['evil.com']), false);
		});

		test('allowed list restricts to matching domains', () => {
			assert.strictEqual(isDomainAllowed('example.com', ['example.com'], []), true);
			assert.strictEqual(isDomainAllowed('other.com', ['example.com'], []), false);
		});

		test('deny-only config allows non-denied domains', () => {
			assert.strictEqual(isDomainAllowed('good.com', [], ['evil.com']), true);
			assert.strictEqual(isDomainAllowed('evil.com', [], ['evil.com']), false);
		});

		test('localhost denies cover reserved subdomains without widening allows', () => {
			assert.deepStrictEqual({
				denied: ['localhost', 'LOCALHOST.', 'http://localhost:3000/path'].map(pattern =>
					isDomainAllowed('sub.localhost', ['*.localhost'], [pattern])),
				allowed: [
					isDomainAllowed('sub.localhost', ['localhost'], []),
					isDomainAllowed('sub.localhost', ['*.localhost'], []),
					isDomainAllowed('sub.localhost', ['sub.localhost'], []),
				],
				unrelated: [
					isDomainAllowed('localhost.example.com', [], ['localhost']),
					isDomainAllowed('notlocalhost', [], ['localhost']),
				],
				specificDeny: [
					isDomainAllowed('sub.localhost', [], ['sub.localhost']),
					isDomainAllowed('other.localhost', [], ['sub.localhost']),
					isDomainAllowed('localhost', [], ['sub.localhost']),
				],
			}, {
				denied: [false, false, false],
				allowed: [false, true, true],
				unrelated: [true, true],
				specificDeny: [false, true, true],
			});
		});

		test('denying a local address covers alternate loopback addresses without widening allows', () => {
			const domains = [
				'localhost',
				'127.0.0.1',
				'0.0.0.0',
				'0.1.2.3',
				'127.0.0.2',
				'127.1.2.3',
				'[::1]',
				'[::ffff:7f00:1]',
				'[::ffff:7f00:2]',
				'[::]',
			];
			const deniedPatterns = ['localhost', '127.0.0.1', '0', '::1'];

			assert.deepStrictEqual({
				denied: deniedPatterns.map(pattern => domains.map(domain => isDomainAllowed(domain, [], [pattern]))),
				allowedControls: [
					isDomainAllowed('safe.example.invalid', [], ['127.0.0.1']),
					isDomainAllowed('127.0.0.2', ['127.0.0.2'], []),
					isDomainAllowed('[::1]', ['[::1]'], []),
					isDomainAllowed('127.0.0.1', [], ['sub.localhost']),
				],
			}, {
				denied: deniedPatterns.map(() => domains.map(() => false)),
				allowedControls: [true, true, true, true],
			});
		});

		test('wildcard allowed with specific deny', () => {
			assert.strictEqual(isDomainAllowed('safe.com', ['*'], ['evil.com']), true);
			assert.strictEqual(isDomainAllowed('evil.com', ['*'], ['evil.com']), false);
		});

		test('wildcard deny blocks everything', () => {
			assert.strictEqual(isDomainAllowed('example.com', ['example.com'], ['*']), false);
		});

		test('subdomain matching in allow/deny', () => {
			assert.strictEqual(isDomainAllowed('api.example.com', ['*.example.com'], []), true);
			assert.strictEqual(isDomainAllowed('api.example.com', [], ['*.example.com']), false);
		});

		test('matches canonical IPv6 literals against equivalent patterns', () => {
			assert.deepStrictEqual([
				matchesDomainPattern('[::1]', '[0:0:0:0:0:0:0:1]'),
				matchesDomainPattern('[::ffff:7f00:1]', 'http://[::ffff:127.0.0.1]:3000/path'),
				matchesDomainPattern('[2001:db8::1]', '[2001:0db8:0:0:0:0:0:1]'),
				matchesDomainPattern('[2001:db8::1]', '[2001:db8::2]'),
			], [
				true,
				true,
				true,
				false,
			]);
		});
	});
});
