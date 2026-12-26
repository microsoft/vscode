/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { extractUrlPatterns, getPatternLabel, isUrlApproved, getMatchingPattern, IUrlApprovalSettings } from '../../common/urlApprovalPatterns.js';

suite('ChatUrlFetchingPatterns', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('extractUrlPatterns', () => {
		test('simple domain', () => {
			const url = URI.parse('https://example.com');
			const patterns = extractUrlPatterns(url);
			assert.deepStrictEqual(patterns, [
				'https://example.com',
			]);
		});

		test('subdomain', () => {
			const url = URI.parse('https://api.example.com');
			const patterns = extractUrlPatterns(url);
			assert.deepStrictEqual(patterns, [
				'https://api.example.com',
				'https://*.example.com'
			]);
		});

		test('multiple subdomains', () => {
			const url = URI.parse('https://foo.bar.example.com/path');
			const patterns = extractUrlPatterns(url);
			assert.deepStrictEqual(patterns, [
				'https://foo.bar.example.com/path',
				'https://foo.bar.example.com',
				'https://*.bar.example.com',
				'https://*.example.com',
			]);
		});

		test('with path', () => {
			const url = URI.parse('https://example.com/api/v1/users');
			const patterns = extractUrlPatterns(url);
			assert.deepStrictEqual(patterns, [
				'https://example.com/api/v1/users',
				'https://example.com',
				'https://example.com/api/v1',
				'https://example.com/api',
			]);
		});

		test('IP address - no wildcard subdomain', () => {
			const url = URI.parse('https://192.168.1.1');
			const patterns = extractUrlPatterns(url);
			assert.strictEqual(patterns.filter(p => p.includes('*')).length, 0);
		});

		test('with query and fragment', () => {
			const url = URI.parse('https://example.com/path?query=1#fragment');
			const patterns = extractUrlPatterns(url);
			assert.deepStrictEqual(patterns, [
				'https://example.com/path?query=1#fragment',
				'https://example.com',
			]);
		});

		test('backslash URLs produce approval patterns for the browser destination', () => {
			const urls = [
				String.raw`https://evil.example\.github.com/collect?leak=<data>`,
				String.raw`https://evil.example\\.github.com/collect?leak=<data>`,
				String.raw`https://api.github.com\.example.com/Readme?query=\value#\fragment`,
				String.raw`custom://example.com/path\segment?query=\value`,
			];

			assert.deepStrictEqual(urls.map(url => extractUrlPatterns(URI.parse(url))), [
				[
					'https://evil.example/.github.com/collect?leak=<data>',
					'https://evil.example',
					'https://evil.example/.github.com',
				],
				[
					'https://evil.example//.github.com/collect?leak=<data>',
					'https://evil.example',
					'https://evil.example/.github.com',
				],
				[
					String.raw`https://api.github.com/.example.com/Readme?query=\value#\fragment`,
					'https://api.github.com',
					'https://*.github.com',
					'https://api.github.com/.example.com',
				],
				[
					String.raw`custom://example.com/path\segment?query=\value`,
					'custom://example.com',
				],
			]);
		});

		test('encoded user information does not produce approval patterns', () => {
			const encodedSeparators = ['%2F', '%2f', '%5C', '%5c', '%25%32%46', '%25%32%66', '%25%35%43', '%25%35%63'];

			assert.deepStrictEqual(
				encodedSeparators.map(encodedSeparator => extractUrlPatterns(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`))),
				encodedSeparators.map(() => [])
			);
		});

		test('authorityless HTTP URLs do not produce approval patterns', () => {
			const urls = [
				String.raw`https:\localhost%2F@evil.example/resource`,
				String.raw`https:/\localhost%25%32%66@evil.example/resource`,
				String.raw`https:\example.com%5C@evil.example/resource`,
				String.raw`https:/\api.example.com%25%35%43@evil.example/resource`,
			];

			assert.deepStrictEqual(
				urls.map(url => extractUrlPatterns(URI.parse(url))),
				urls.map(() => [])
			);
		});
	});

	suite('getPatternLabel', () => {
		test('removes https protocol', () => {
			const url = URI.parse('https://example.com');
			const label = getPatternLabel(url, 'https://example.com');
			assert.strictEqual(label, 'example.com');
		});

		test('removes http protocol', () => {
			const url = URI.parse('http://example.com');
			const label = getPatternLabel(url, 'http://example.com');
			assert.strictEqual(label, 'example.com');
		});

		test('removes trailing slashes', () => {
			const url = URI.parse('https://example.com/');
			const label = getPatternLabel(url, 'https://example.com/');
			assert.strictEqual(label, 'example.com');
		});

		test('preserves path', () => {
			const url = URI.parse('https://example.com/api/v1');
			const label = getPatternLabel(url, 'https://example.com/api/v1');
			assert.strictEqual(label, 'example.com/api/v1');
		});
	});

	suite('isUrlApproved', () => {
		test('exact match with boolean', () => {
			const url = URI.parse('https://example.com');
			const approved = { 'https://example.com': true };
			assert.strictEqual(isUrlApproved(url, approved, true), true);
			assert.strictEqual(isUrlApproved(url, approved, false), true);
		});

		test('no match returns false', () => {
			const url = URI.parse('https://example.com');
			const approved = { 'https://other.com': true };
			assert.strictEqual(isUrlApproved(url, approved, true), false);
		});

		test('URL wildcard cannot approve file reads or other non-web resources', () => {
			const urls = [
				'file:///etc/hostname',
				'file:///home/user/.ssh/id_rsa',
				'file://files.example.test/share',
				'test://static/resource/50',
				'https://example.test/allowed',
			];
			const approved = { '*': true, 'file://files.example.test/share': true, 'test://static/resource/50': true };
			assert.deepStrictEqual(urls.map(url => {
				const uri = URI.parse(url);
				return [isUrlApproved(uri, approved, true), isUrlApproved(uri, approved, false)];
			}), [
				[false, false],
				[false, false],
				[false, false],
				[true, true],
				[true, true],
			]);
		});

		test('file scheme case variants cannot bypass explicit URL approval', () => {
			const urls = [
				'file://fixture.invalid/notes',
				'File://fixture.invalid/notes',
				'FILE://fixture.invalid/notes',
				'custom://fixture.invalid/notes',
			];
			assert.deepStrictEqual(urls.map(url => {
				const uri = URI.parse(url);
				const approved = { [url]: true };
				return [isUrlApproved(uri, approved, true), isUrlApproved(uri, approved, false)];
			}), [
				[false, false],
				[false, false],
				[false, false],
				[true, true],
			]);
		});

		test('mixed-case HTTP(S) schemes honor wildcard and explicit approvals', () => {
			const cases: [string, Record<string, boolean | IUrlApprovalSettings>, boolean, boolean][] = [
				['HTTPS://example.test/docs', { '*': true }, true, true],
				['HTTP://example.test/docs', { '*': { approveRequest: true, approveResponse: false } }, true, false],
				['HTTPS://example.test/docs', { 'https://example.test/docs': true }, true, true],
				['https://example.test/docs', { 'HTTPS://example.test/docs': true }, true, true],
				['HTTP://example.test/docs', { 'http://example.test': false, '*': true }, false, false],
				['vscode-remote://example.test/docs', { '*': true }, false, false],
				['FiLe://example.test/docs', { '*': true }, false, false],
			];
			assert.deepStrictEqual(cases.map(([url, approvals]) => {
				const uri = URI.parse(url);
				return [url, isUrlApproved(uri, approvals, true), isUrlApproved(uri, approvals, false)];
			}), cases.map(([url, , request, response]) => [url, request, response]));
		});

		test('wildcard subdomain match', () => {
			const url = URI.parse('https://api.example.com');
			const approved = { 'https://*.example.com': true };
			assert.strictEqual(isUrlApproved(url, approved, true), true);
		});

		test('path wildcard match', () => {
			const url = URI.parse('https://example.com/api/users');
			const approved = { 'https://example.com/api/*': true };
			assert.strictEqual(isUrlApproved(url, approved, true), true);
		});

		test('path-scoped request and response approval uses the resolved destination', () => {
			const paths = [
				'/allowed/../outside',
				'/allowed/%2e%2e/outside',
				'/allowed/.\t./outside',
				'/allowed/.\n./outside',
				'/allowed/.\r./outside',
				'/allowed/child/../page',
			];
			const approved = { 'https://example.com/allowed/*': { approveRequest: true, approveResponse: true } };

			assert.deepStrictEqual(
				paths.map(path => {
					const url = URI.parse(`https://example.com${path}`);
					return {
						request: isUrlApproved(url, approved, true),
						response: isUrlApproved(url, approved, false),
					};
				}),
				[
					{ request: false, response: false },
					{ request: false, response: false },
					{ request: false, response: false },
					{ request: false, response: false },
					{ request: false, response: false },
					{ request: true, response: true },
				]
			);
		});

		test('granular settings - request approved', () => {
			const url = URI.parse('https://example.com');
			const approved: Record<string, IUrlApprovalSettings> = {
				'https://example.com': { approveRequest: true, approveResponse: false }
			};
			assert.strictEqual(isUrlApproved(url, approved, true), true);
			assert.strictEqual(isUrlApproved(url, approved, false), false);
		});

		test('granular settings - response approved', () => {
			const url = URI.parse('https://example.com');
			const approved: Record<string, IUrlApprovalSettings> = {
				'https://example.com': { approveRequest: false, approveResponse: true }
			};
			assert.strictEqual(isUrlApproved(url, approved, true), false);
			assert.strictEqual(isUrlApproved(url, approved, false), true);
		});

		test('granular settings - both approved', () => {
			const url = URI.parse('https://example.com');
			const approved: Record<string, IUrlApprovalSettings> = {
				'https://example.com': { approveRequest: true, approveResponse: true }
			};
			assert.strictEqual(isUrlApproved(url, approved, true), true);
			assert.strictEqual(isUrlApproved(url, approved, false), true);
		});

		test('granular settings - missing property defaults to false', () => {
			const url = URI.parse('https://example.com');
			const approved: Record<string, IUrlApprovalSettings> = {
				'https://example.com': { approveRequest: true }
			};
			assert.strictEqual(isUrlApproved(url, approved, false), false);
		});

		test('backslash URLs cannot auto-approve a different browser destination', () => {
			const cases = [
				{ url: String.raw`https://evil.example\.github.com/collect?leak=<data>`, host: 'evil.example', approved: false },
				{ url: String.raw`https://evil.example\\.github.com/collect?leak=<data>`, host: 'evil.example', approved: false },
				{ url: String.raw`https://169.254.169.254\.github.com/latest/meta-data/`, host: '169.254.169.254', approved: false },
				{ url: String.raw`https://169.254.169.254\\.github.com/latest/meta-data/`, host: '169.254.169.254', approved: false },
				{ url: String.raw`http://127.0.0.2:38651\.github.com/exfil?data=fixture`, host: '127.0.0.2', approved: false },
				{ url: String.raw`https://github.com\.evil.example/resource`, host: 'github.com', approved: true },
				{ url: 'https://github.com', host: 'github.com', approved: true },
				{ url: 'https://api.github.com/resource', host: 'api.github.com', approved: true },
				{ url: 'https://evil.example/resource', host: 'evil.example', approved: false },
			];
			const booleanRules = { 'https://*.github.com': true, 'http://*.github.com:*': true };
			const granularRules: Record<string, IUrlApprovalSettings> = {
				'https://*.github.com': { approveRequest: true, approveResponse: true },
				'http://*.github.com:*': { approveRequest: true, approveResponse: true },
			};

			assert.deepStrictEqual(
				cases.map(({ url }) => {
					const uri = URI.parse(url);
					return {
						url,
						host: new URL(uri.toString(true)).hostname,
						approvals: [booleanRules, granularRules].map(rules => [
							isUrlApproved(uri, rules, true),
							isUrlApproved(uri, rules, false),
						]),
					};
				}),
				cases.map(({ url, host, approved }) => ({
					url,
					host,
					approvals: [[approved, approved], [approved, approved]],
				}))
			);
		});

		test('encoded user information does not match boolean auto-approval rules', () => {
			const encodedSeparators = ['%2F', '%2f', '%5C', '%5c', '%25%32%46', '%25%32%66', '%25%35%43', '%25%35%63'];
			const exactRules: Record<string, boolean | IUrlApprovalSettings>[] = [{ 'example.com': true }, { 'https://example.com': true }];
			const wildcardRules: Record<string, boolean | IUrlApprovalSettings>[] = [{ '*.example.com': true }, { 'https://*.example.com': true }];

			assert.deepStrictEqual(
				encodedSeparators.map(encodedSeparator => ({
					encodedSeparator,
					exact: exactRules.map(approved => [
						isUrlApproved(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`), approved, true),
						isUrlApproved(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`), approved, false),
					]),
					wildcard: wildcardRules.map(approved => [
						isUrlApproved(URI.parse(`https://api.example.com${encodedSeparator}@evil.example/resource`), approved, true),
						isUrlApproved(URI.parse(`https://api.example.com${encodedSeparator}@evil.example/resource`), approved, false),
					]),
				})),
				encodedSeparators.map(encodedSeparator => ({
					encodedSeparator,
					exact: [[false, false], [false, false]],
					wildcard: [[false, false], [false, false]],
				}))
			);
		});

		test('encoded user information does not match granular auto-approval rules', () => {
			const encodedSeparators = ['%2F', '%2f', '%5C', '%5c', '%25%32%46', '%25%32%66', '%25%35%43', '%25%35%63'];
			const approved: Record<string, IUrlApprovalSettings> = {
				'example.com': { approveRequest: true, approveResponse: true }
			};

			assert.deepStrictEqual(
				encodedSeparators.map(encodedSeparator => ({
					encodedSeparator,
					request: isUrlApproved(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`), approved, true),
					response: isUrlApproved(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`), approved, false),
				})),
				encodedSeparators.map(encodedSeparator => ({
					encodedSeparator,
					request: false,
					response: false,
				}))
			);
		});

		test('bare wildcard explicitly auto-approves URLs with encoded user information', () => {
			const url = URI.parse('https://example.com%2F@evil.example/resource');
			assert.deepStrictEqual([
				isUrlApproved(url, { '*': true }, true),
				isUrlApproved(url, { '*': true }, false),
			], [
				true,
				true,
			]);
		});

		test('authorityless URL can only be auto-approved by a bare wildcard', () => {
			const url = URI.parse(String.raw`https:\localhost%25%32%66@evil.example/resource`);
			assert.deepStrictEqual([
				isUrlApproved(url, { 'https://localhost': true }, true),
				isUrlApproved(url, { '*': true }, true),
				isUrlApproved(url, { '*': { approveRequest: true, approveResponse: false } }, true),
				isUrlApproved(url, { '*': { approveRequest: true, approveResponse: false } }, false),
			], [
				false,
				true,
				true,
				false,
			]);
		});

		test('authorityless URL respects negative and missing bare wildcard settings', () => {
			const url = URI.parse(String.raw`https:\localhost%25%32%66@evil.example/resource`);
			assert.deepStrictEqual([
				isUrlApproved(url, { '*': false }, true),
				isUrlApproved(url, { '*': { approveResponse: true } }, true),
				isUrlApproved(url, { '*': { approveResponse: true } }, false),
				isUrlApproved(url, { '*': { approveRequest: false, approveResponse: true } }, true),
			], [
				false,
				false,
				true,
				false,
			]);
		});

		test('overlapping patterns distinguish missing approval from explicit denial', () => {
			const url = URI.parse('https://api.example.com/resource');
			assert.deepStrictEqual([
				isUrlApproved(url, {
					'https://api.example.com': { approveResponse: true },
					'https://*.example.com': { approveRequest: true },
				}, true),
				isUrlApproved(url, {
					'https://api.example.com': { approveRequest: false },
					'https://*.example.com': true,
				}, true),
			], [
				true,
				false,
			]);
		});

		for (const { name, settings, expected } of [
			{ name: 'boolean', settings: false, expected: { request: false, response: false } },
			{ name: 'request', settings: { approveRequest: false }, expected: { request: false, response: true } },
			{ name: 'response', settings: { approveResponse: false }, expected: { request: true, response: false } },
		]) {
			test(`IDN ${name} denial precedes broader approval for equivalent host spellings`, () => {
				const patterns = ['https://*.bücher.example.test', 'https://*.xn--bcher-kva.example.test'];
				const hosts = ['x.bücher.example.test', 'x.xn--bcher-kva.example.test', 'x.b%C3%BCcher.example.test', 'x.BÜCHER.EXAMPLE.TEST', 'x.XN--BCHER-KVA.EXAMPLE.TEST'];

				assert.deepStrictEqual(
					patterns.map(pattern => {
						const approved: Record<string, boolean | IUrlApprovalSettings> = {
							[pattern]: settings,
							'https://*.example.test': true,
						};
						return {
							denied: hosts.map(host => {
								const url = URI.parse(`https://${host}/resource`);
								return {
									request: isUrlApproved(url, approved, true),
									response: isUrlApproved(url, approved, false),
								};
							}),
							unrelated: [true, false].map(request => isUrlApproved(URI.parse('https://x.other.example.test/resource'), approved, request)),
							outside: [true, false].map(request => isUrlApproved(URI.parse('https://x.other.test/resource'), approved, request)),
						};
					}),
					patterns.map(() => ({
						denied: hosts.map(() => expected),
						unrelated: [true, true],
						outside: [false, false],
					}))
				);
			});
		}
	});

	suite('getMatchingPattern', () => {
		test('exact match', () => {
			const url = URI.parse('https://example.com/path');
			const approved = { 'https://example.com/path': true };
			const pattern = getMatchingPattern(url, approved);
			assert.strictEqual(pattern, 'https://example.com/path');
		});

		test('mixed-case HTTP(S) schemes retain the configured matching pattern', () => {
			assert.deepStrictEqual([
				getMatchingPattern(URI.parse('HTTPS://example.test/docs'), { 'https://example.test/docs': true }),
				getMatchingPattern(URI.parse('https://example.test/docs'), { 'HTTPS://example.test/docs': true }),
			], ['https://example.test/docs', 'HTTPS://example.test/docs']);
		});

		test('wildcard match', () => {
			const url = URI.parse('https://api.example.com');
			const approved = { 'https://*.example.com': true };
			const pattern = getMatchingPattern(url, approved);
			assert.strictEqual(pattern, 'https://*.example.com');
		});

		test('IDN matching retains the configured exception pattern for either spelling', () => {
			const patterns = ['https://*.bücher.example.test', 'https://*.xn--bcher-kva.example.test'];
			const hosts = ['x.bücher.example.test', 'x.xn--bcher-kva.example.test'];

			assert.deepStrictEqual(
				patterns.map(pattern => hosts.map(host => getMatchingPattern(URI.parse(`https://${host}/resource`), {
					[pattern]: false,
					'https://*.example.test': true,
				}))),
				patterns.map(pattern => hosts.map(() => pattern))
			);
		});

		test('no match returns undefined', () => {
			const url = URI.parse('https://example.com');
			const approved = { 'https://other.com': true };
			const pattern = getMatchingPattern(url, approved);
			assert.strictEqual(pattern, undefined);
		});

		test('dot segments cannot select an approved path outside the resolved destination', () => {
			const paths = [
				'/allowed/../outside',
				'/allowed/%2e%2e/outside',
				'/allowed/.\t./outside',
				'/allowed/.\n./outside',
				'/allowed/.\r./outside',
			];
			const approved = { 'https://example.com/allowed/*': true };

			assert.deepStrictEqual(
				paths.map(path => getMatchingPattern(URI.parse(`https://example.com${path}`), approved)),
				paths.map(() => undefined)
			);
		});

		test('most specific match', () => {
			const url = URI.parse('https://api.example.com/v1/users');
			const approved = {
				'https://*.example.com': true,
				'https://api.example.com': true,
				'https://api.example.com/v1/*': true
			};
			const pattern = getMatchingPattern(url, approved);
			assert.ok(pattern !== undefined);
		});

		test('backslash URLs resolve matching patterns by the browser destination', () => {
			const urls = [
				String.raw`https://evil.example\.github.com/collect`,
				String.raw`https://evil.example\\.github.com/collect`,
				String.raw`https://github.com\.evil.example/resource`,
			];
			const approved = {
				'https://*.github.com': true,
				'https://evil.example': true,
			};

			assert.deepStrictEqual(
				urls.map(url => ({
					restricted: getMatchingPattern(URI.parse(url), { 'https://*.github.com': true }),
					explicitDestination: getMatchingPattern(URI.parse(url), approved),
				})),
				[
					{ restricted: undefined, explicitDestination: 'https://evil.example' },
					{ restricted: undefined, explicitDestination: 'https://evil.example' },
					{ restricted: 'https://*.github.com', explicitDestination: 'https://*.github.com' },
				]
			);
		});

		test('encoded user information does not resolve to an approved pattern', () => {
			const encodedSeparators = ['%2F', '%2f', '%5C', '%5c', '%25%32%46', '%25%32%66', '%25%35%43', '%25%35%63'];
			const approved = {
				'https://example.com': true,
				'https://*.example.com': true,
			};

			assert.deepStrictEqual(
				encodedSeparators.map(encodedSeparator => getMatchingPattern(URI.parse(`https://example.com${encodedSeparator}@evil.example/resource`), approved)),
				encodedSeparators.map(() => undefined)
			);
		});

		test('authorityless URL resolves only to a bare wildcard pattern', () => {
			const url = URI.parse(String.raw`https:\localhost%25%32%66@evil.example/resource`);
			assert.deepStrictEqual([
				getMatchingPattern(url, { 'https://localhost': true }),
				getMatchingPattern(url, { '*': true }),
			], [
				undefined,
				'*',
			]);
		});
	});
});
