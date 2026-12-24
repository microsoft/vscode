/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Query } from '../../common/extensionQuery.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('Extension query', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parse', () => {
		let query = Query.parse('');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('hello');
		assert.strictEqual(query.value, 'hello');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('   hello world ');
		assert.strictEqual(query.value, 'hello world');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('@sort');
		assert.strictEqual(query.value, '@sort');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('@sort:');
		assert.strictEqual(query.value, '@sort:');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('  @sort:  ');
		assert.strictEqual(query.value, '@sort:');
		assert.strictEqual(query.sortBy, '');

		query = Query.parse('@sort:installs');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('   @sort:installs   ');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('@sort:installs-');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('@sort:installs-foo');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('@sort:installs');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('@sort:installs');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('vs @sort:installs');
		assert.strictEqual(query.value, 'vs');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('vs @sort:installs code');
		assert.strictEqual(query.value, 'vs  code');
		assert.strictEqual(query.sortBy, 'installs');

		query = Query.parse('@sort:installs @sort:ratings');
		assert.strictEqual(query.value, '');
		assert.strictEqual(query.sortBy, 'ratings');
	});

	test('toString', () => {
		let query = new Query('hello', '');
		assert.strictEqual(query.toString(), 'hello');

		query = new Query('hello world', '');
		assert.strictEqual(query.toString(), 'hello world');

		query = new Query('  hello    ', '');
		assert.strictEqual(query.toString(), 'hello');

		query = new Query('', 'installs');
		assert.strictEqual(query.toString(), '@sort:installs');

		query = new Query('', 'installs');
		assert.strictEqual(query.toString(), '@sort:installs');

		query = new Query('', 'installs');
		assert.strictEqual(query.toString(), '@sort:installs');

		query = new Query('hello', 'installs');
		assert.strictEqual(query.toString(), 'hello @sort:installs');

		query = new Query('  hello      ', 'installs');
		assert.strictEqual(query.toString(), 'hello @sort:installs');
	});

	test('isValid', () => {
		let query = new Query('hello', '');
		assert(query.isValid());

		query = new Query('hello world', '');
		assert(query.isValid());

		query = new Query('  hello    ', '');
		assert(query.isValid());

		query = new Query('', 'installs');
		assert(query.isValid());

		query = new Query('', 'installs');
		assert(query.isValid());

		query = new Query('', 'installs');
		assert(query.isValid());

		query = new Query('', 'installs');
		assert(query.isValid());

		query = new Query('hello', 'installs');
		assert(query.isValid());

		query = new Query('  hello      ', 'installs');
		assert(query.isValid());
	});

	test('containsMcpTerm', () => {
		assert.deepStrictEqual([
			'mcp',
			'MCP server',
			'azure-mcp',
			'(mcp)',
			'mcp.server',
			'amcp',
			'mcps',
			'mcp_server',
			'myMcpExtension',
		].map(value => new Query(value, '').containsMcpTerm()), [
			true,
			true,
			true,
			true,
			true,
			false,
			false,
			false,
			false,
		]);
	});

	test('equals', () => {
		const query1 = new Query('hello', '');
		let query2 = new Query('hello', '');
		assert(query1.equals(query2));

		query2 = new Query('hello world', '');
		assert(!query1.equals(query2));

		query2 = new Query('hello', 'installs');
		assert(!query1.equals(query2));

		query2 = new Query('hello', 'installs');
		assert(!query1.equals(query2));
	});

	test('autocomplete', () => {
		Query.suggestions('@sort:in', null).some(x => x === '@sort:installs ');
		Query.suggestions('@sort:installs', null).every(x => x !== '@sort:rating ');

		Query.suggestions('@category:blah', null).some(x => x === '@category:"extension packs" ');
		Query.suggestions('@category:"extension packs"', null).every(x => x !== '@category:formatters ');
	});

	test('withFilter keeps search terms and replaces filters that cannot be combined', () => {
		const withFilter = (value: string, filter: string) => Query.parse(value).withFilter(filter).toString();
		assert.deepStrictEqual([
			withFilter('', '@installed'),
			withFilter('jinja', '@installed'),
			withFilter('jinja @sort:installs', '@installed'),
			withFilter('@installed jinja html', '@enabled'),
			withFilter('jinja @installed', '@installed'),
			withFilter('@builtin git', '@enabled'),
			withFilter('@enabled @builtin git', '@disabled'),
			withFilter('@recommended:keymaps vim', '@popular'),
			withFilter('@contribute:commands publisher:"some one" me@home', '@disabled'),
			withFilter('publisher:"some one" jinja', '@popular'),
			withFilter('@web jinja', '@category:"themes"'),
			withFilter('@web @featured jinja', '@popular'),
			withFilter('@recentlyPublished jinja', '@featured'),
			withFilter('@recentlyPublished jinja', '@popular'),
			withFilter('@web @featured jinja', '@installed'),
			withFilter('@category:"themes" @tag:dark night', '@installed'),
			withFilter('@category:"themes" @tag:dark night', '@popular'),
			withFilter('@category:"themes" @tag:dark night', '@recommended'),
			withFilter('jinja @sort:rating', '@popular'),
			withFilter('jinja', '@category:"themes"'),
			withFilter('@installed category:"themes" jinja @sort:name', '@category:"programming languages"'),
			withFilter('jinja @installed', '@category:"themes"'),
			withFilter('@recommended jinja', '@category:"themes"'),
			withFilter('@id:a.b jinja', '@category:"themes"'),
		], [
			'@installed',
			'@installed jinja',
			'@installed jinja @sort:installs',
			'@enabled jinja html',
			'@installed jinja',
			'@enabled @builtin git',
			'@disabled @builtin git',
			'@popular vim',
			'@disabled me@home',
			'@popular publisher:"some one" jinja',
			'@web @category:"themes" jinja',
			'@popular @web @featured jinja',
			'@featured @recentlyPublished jinja',
			'@popular jinja',
			'@installed jinja',
			'@installed @category:"themes" night',
			'@popular @tag:dark @category:"themes" night',
			'@recommended night',
			'@popular jinja',
			'@category:"themes" jinja',
			'@installed @category:"programming languages" jinja @sort:name',
			'@installed @category:"themes" jinja',
			'@category:"themes" jinja',
			'@category:"themes" jinja',
		]);
	});
});
