/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAuthenticationQueryService } from '../../common/authenticationQuery.js';
import { AuthenticationQueryService } from '../../browser/authenticationQueryService.js';
import { IAuthenticationService, IAuthenticationExtensionsService } from '../../common/authentication.js';
import { IAuthenticationUsageService } from '../../browser/authenticationUsageService.js';
import { IAuthenticationMcpUsageService } from '../../browser/authenticationMcpUsageService.js';
import { IAuthenticationAccessService } from '../../browser/authenticationAccessService.js';
import { IAuthenticationMcpAccessService } from '../../browser/authenticationMcpAccessService.js';
import { IAuthenticationMcpService } from '../../browser/authenticationMcpService.js';
import {
	TestUsageService,
	TestMcpUsageService,
	TestAccessService,
	TestMcpAccessService,
	TestExtensionsService,
	TestMcpService,
	TestAuthenticationService,
	createProvider,
} from './authenticationQueryServiceMocks.js';

/**
 * Real integration tests for AuthenticationQueryService
 */
suite('AuthenticationQueryService Integration Tests', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let queryService: IAuthenticationQueryService;
	let authService: TestAuthenticationService;
	let usageService: TestUsageService;
	let mcpUsageService: TestMcpUsageService;
	let accessService: TestAccessService;
	let mcpAccessService: TestMcpAccessService;

	setup(() => {
		const instantiationService = disposables.add(new TestInstantiationService());

		// Set up storage service
		const storageService = disposables.add(new TestStorageService());
		instantiationService.stub(IStorageService, storageService);

		// Create and register test services
		authService = disposables.add(new TestAuthenticationService());
		instantiationService.stub(IAuthenticationService, authService);

		usageService = disposables.add(new TestUsageService());
		mcpUsageService = disposables.add(new TestMcpUsageService());
		accessService = disposables.add(new TestAccessService());
		mcpAccessService = disposables.add(new TestMcpAccessService());

		instantiationService.stub(IAuthenticationUsageService, usageService);
		instantiationService.stub(IAuthenticationMcpUsageService, mcpUsageService);
		instantiationService.stub(IAuthenticationAccessService, accessService);
		instantiationService.stub(IAuthenticationMcpAccessService, mcpAccessService);
		instantiationService.stub(IAuthenticationExtensionsService, disposables.add(new TestExtensionsService()));
		instantiationService.stub(IAuthenticationMcpService, disposables.add(new TestMcpService()));

		// Create the query service
		queryService = disposables.add(instantiationService.createInstance(AuthenticationQueryService));
	});

	test('usage tracking stores and retrieves data correctly', () => {
		const extensionQuery = queryService.provider('github').account('user@example.com').extension('my-extension');

		// Initially no usage
		assert.strictEqual(extensionQuery.getUsage().length, 0);

		// Add usage and verify it's stored
		usageService.addAccountUsage('github', 'user@example.com', ['read', 'write'], 'my-extension', 'My Extension');
		const usage = extensionQuery.getUsage();
		assert.strictEqual(usage.length, 1);
		assert.strictEqual(usage[0].extensionId, 'my-extension');
		assert.strictEqual(usage[0].extensionName, 'My Extension');
		assert.deepStrictEqual(usage[0].scopes, ['read', 'write']);

		// Add more usage and verify accumulation
		usageService.addAccountUsage('github', 'user@example.com', ['admin'], 'my-extension', 'My Extension');
		assert.strictEqual(extensionQuery.getUsage().length, 2);
	});

	test('access control persists across queries', () => {
		const mcpQuery = queryService.provider('github').account('user@example.com').mcpServer('my-server');

		// Set access and verify
		mcpQuery.setAccessAllowed(true, 'My Server');
		assert.strictEqual(mcpQuery.isAccessAllowed(), true);

		// Create new query object for same target - should persist
		const sameMcpQuery = queryService.provider('github').account('user@example.com').mcpServer('my-server');
		assert.strictEqual(sameMcpQuery.isAccessAllowed(), true);

		// Different server should be unaffected
		const otherMcpQuery = queryService.provider('github').account('user@example.com').mcpServer('other-server');
		assert.strictEqual(otherMcpQuery.isAccessAllowed(), undefined);
	});

	test('account preferences work across services', () => {
		const extensionQuery = queryService.provider('github').extension('my-extension');
		const mcpQuery = queryService.provider('github').mcpServer('my-server');

		// Set preferences for both
		extensionQuery.setPreferredAccount({ id: 'user1', label: 'user@example.com' });
		mcpQuery.setPreferredAccount({ id: 'user2', label: 'admin@example.com' });

		// Verify different preferences are stored independently
		assert.strictEqual(extensionQuery.getPreferredAccount(), 'user@example.com');
		assert.strictEqual(mcpQuery.getPreferredAccount(), 'admin@example.com');
	});

	test('MCP usage and access work independently from extensions', () => {
		const accountQuery = queryService.provider('github').account('user@example.com');
		const extensionQuery = accountQuery.extension('my-extension');
		const mcpQuery = accountQuery.mcpServer('my-server');

		// Set up data for both
		extensionQuery.setAccessAllowed(true, 'My Extension');
		usageService.addAccountUsage('github', 'user@example.com', ['read'], 'my-extension', 'My Extension');

		mcpQuery.setAccessAllowed(false, 'My Server');
		mcpUsageService.addAccountUsage('github', 'user@example.com', ['write'], 'my-server', 'My Server');

		// Verify they're independent
		assert.deepStrictEqual(accountQuery.extensions().getAllowedExtensions().map(e => e.id), ['my-extension']);
		assert.strictEqual(mcpQuery.isAccessAllowed(), false);

		assert.strictEqual(extensionQuery.getUsage()[0].extensionId, 'my-extension');
		assert.strictEqual(mcpQuery.getUsage()[0].mcpServerId, 'my-server');

		// Verify no cross-contamination
		assert.strictEqual(extensionQuery.getUsage().length, 1);
		assert.strictEqual(mcpQuery.getUsage().length, 1);
	});

	test('getAllAccountPreferences returns synchronously', () => {
		// Register providers for the test
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const azureProvider = createProvider({ id: 'azure', label: 'Azure' });
		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('azure', azureProvider);

		// Set preferences for different providers
		queryService.provider('github').extension('my-extension').setPreferredAccount({ id: 'user1', label: 'github-user@example.com' });
		queryService.provider('azure').extension('my-extension').setPreferredAccount({ id: 'user2', label: 'azure-user@example.com' });
		queryService.provider('github').mcpServer('my-server').setPreferredAccount({ id: 'user3', label: 'github-mcp@example.com' });

		const extensionQuery = queryService.extension('my-extension');
		const mcpQuery = queryService.mcpServer('my-server');

		// Get all preferences synchronously (no await needed)
		const extensionPreferences = extensionQuery.getAllAccountPreferences();
		const mcpPreferences = mcpQuery.getAllAccountPreferences();

		// Verify extension preferences
		assert.strictEqual(extensionPreferences.get('github'), 'github-user@example.com');
		assert.strictEqual(extensionPreferences.get('azure'), 'azure-user@example.com');
		assert.strictEqual(extensionPreferences.size, 2);

		// Verify MCP preferences
		assert.strictEqual(mcpPreferences.get('github'), 'github-mcp@example.com');
		assert.strictEqual(mcpPreferences.size, 1);

		// Verify they don't interfere with each other
		assert.notStrictEqual(extensionPreferences.get('github'), mcpPreferences.get('github'));
	});

	test('data consistency across different query paths', () => {
		authService.registerAuthenticationProvider('github', createProvider({ id: 'github', label: 'GitHub' }));
		const accountQuery = queryService.provider('github').account('user@example.com');

		// Set up data using one query path
		const extensionQuery = accountQuery.extension('my-extension');
		extensionQuery.setAccessAllowed(true, 'My Extension');
		usageService.addAccountUsage('github', 'user@example.com', ['read', 'write'], 'my-extension', 'My Extension');

		// Data should be consistent through the account's extension listing
		assert.deepStrictEqual(accountQuery.extensions().getAllowedExtensions().map(e => e.id), ['my-extension']);
		assert.strictEqual(extensionQuery.getUsage().length, 1);

		// Preferences set through the provider should be visible through the cross-provider query
		queryService.provider('github').extension('my-extension').setPreferredAccount({ id: 'user', label: 'user@example.com' });
		assert.strictEqual(queryService.extension('my-extension').getAllAccountPreferences().get('github'), 'user@example.com');

		// Modify through one path
		extensionQuery.setAccessAllowed(false, 'My Extension');

		// Should be reflected when listing the account's allowed extensions
		assert.deepStrictEqual(accountQuery.extensions().getAllowedExtensions(), []);
	});

	test('preference management handles complex scenarios', () => {
		// Register multiple providers
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const azureProvider = createProvider({ id: 'azure', label: 'Azure' });
		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('azure', azureProvider);

		// Set different preferences for different providers
		queryService.provider('github').extension('my-extension').setPreferredAccount({ id: 'user1', label: 'github-user@example.com' });
		queryService.provider('azure').extension('my-extension').setPreferredAccount({ id: 'user2', label: 'azure-user@example.com' });

		// Test preference retrieval
		assert.strictEqual(queryService.provider('github').extension('my-extension').getPreferredAccount(), 'github-user@example.com');
		assert.strictEqual(queryService.provider('azure').extension('my-extension').getPreferredAccount(), 'azure-user@example.com');

		// Test getAllAccountPreferences with multiple providers
		const allPrefs = queryService.extension('my-extension').getAllAccountPreferences();
		assert.strictEqual(allPrefs.get('github'), 'github-user@example.com');
		assert.strictEqual(allPrefs.get('azure'), 'azure-user@example.com');
		assert.strictEqual(allPrefs.size, 2);
	});

	test('MCP server vs extension data isolation is complete', () => {
		const accountQuery = queryService.provider('github').account('user@example.com');

		// Set up similar data for extension and MCP server with same IDs
		const sameId = 'same-identifier';
		accountQuery.extension(sameId).setAccessAllowed(true, 'Extension');
		usageService.addAccountUsage('github', 'user@example.com', ['ext-scope'], sameId, 'Extension');

		accountQuery.mcpServer(sameId).setAccessAllowed(false, 'MCP Server');
		mcpUsageService.addAccountUsage('github', 'user@example.com', ['mcp-scope'], sameId, 'MCP Server');

		// Verify complete isolation
		assert.deepStrictEqual(accountQuery.extensions().getAllowedExtensions().map(e => e.id), [sameId]);
		assert.strictEqual(accountQuery.mcpServer(sameId).isAccessAllowed(), false);

		const extUsage = accountQuery.extension(sameId).getUsage();
		const mcpUsage = accountQuery.mcpServer(sameId).getUsage();

		assert.strictEqual(extUsage.length, 1);
		assert.strictEqual(mcpUsage.length, 1);
		assert.strictEqual(extUsage[0].extensionId, sameId);
		assert.strictEqual(mcpUsage[0].mcpServerId, sameId);
		assert.notDeepStrictEqual(extUsage[0].scopes, mcpUsage[0].scopes);

		// Test preference isolation
		queryService.provider('github').extension(sameId).setPreferredAccount({ id: 'ext-user', label: 'ext@example.com' });
		queryService.provider('github').mcpServer(sameId).setPreferredAccount({ id: 'mcp-user', label: 'mcp@example.com' });

		assert.strictEqual(queryService.provider('github').extension(sameId).getPreferredAccount(), 'ext@example.com');
		assert.strictEqual(queryService.provider('github').mcpServer(sameId).getPreferredAccount(), 'mcp@example.com');
	});

	/**
	 * Service Call Verification Tests
	 * These tests verify that the AuthenticationQueryService properly delegates to underlying services
	 * with the correct parameters. This is important for ensuring the facade works correctly.
	 */
	test('setAccessAllowed calls updateAllowedExtensions with correct parameters', () => {
		const extensionQuery = queryService.provider('github').account('user@example.com').extension('my-extension');

		// Clear any previous calls
		accessService.clearCallHistory();

		// Call setAccessAllowed
		extensionQuery.setAccessAllowed(true, 'My Extension');

		// Verify the underlying service was called correctly
		const calls = accessService.getCallsFor('updateAllowedExtensions');
		assert.strictEqual(calls.length, 1);

		const [providerId, accountName, extensions] = calls[0].args;
		assert.strictEqual(providerId, 'github');
		assert.strictEqual(accountName, 'user@example.com');
		assert.strictEqual(extensions.length, 1);
		assert.strictEqual(extensions[0].id, 'my-extension');
		assert.strictEqual(extensions[0].name, 'My Extension');
		assert.strictEqual(extensions[0].allowed, true);
	});

	test('getUsage calls readAccountUsages with correct parameters', () => {
		const extensionQuery = queryService.provider('github').account('user@example.com').extension('my-extension');

		// Clear any previous calls
		usageService.clearCallHistory();

		// Call getUsage
		extensionQuery.getUsage();

		// Verify the underlying service was called correctly
		const calls = usageService.getCallsFor('readAccountUsages');
		assert.strictEqual(calls.length, 1);

		const [providerId, accountName] = calls[0].args;
		assert.strictEqual(providerId, 'github');
		assert.strictEqual(accountName, 'user@example.com');
	});

	test('MCP setAccessAllowed calls updateAllowedMcpServers with correct parameters', () => {
		const mcpQuery = queryService.provider('github').account('user@example.com').mcpServer('my-server');

		// Clear any previous calls
		mcpAccessService.clearCallHistory();

		// Call setAccessAllowed
		mcpQuery.setAccessAllowed(false, 'My MCP Server');

		// Verify the underlying service was called correctly
		const calls = mcpAccessService.getCallsFor('updateAllowedMcpServers');
		assert.strictEqual(calls.length, 1);

		const [providerId, accountName, servers] = calls[0].args;
		assert.strictEqual(providerId, 'github');
		assert.strictEqual(accountName, 'user@example.com');
		assert.strictEqual(servers.length, 1);
		assert.strictEqual(servers[0].id, 'my-server');
		assert.strictEqual(servers[0].name, 'My MCP Server');
		assert.strictEqual(servers[0].allowed, false);
	});

	test('getProvidersWithAccess filters internal providers by default', async () => {
		// Register multiple providers including internal ones
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const azureProvider = createProvider({ id: 'azure', label: 'Azure' });
		const internalProvider1 = createProvider({ id: '__internal1', label: 'Internal Provider 1' });
		const internalProvider2 = createProvider({ id: '__internal2', label: 'Internal Provider 2' });

		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('azure', azureProvider);
		authService.registerAuthenticationProvider('__internal1', internalProvider1);
		authService.registerAuthenticationProvider('__internal2', internalProvider2);

		// Add accounts to all providers
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);
		authService.addAccounts('azure', [{ id: 'user2', label: 'user@azure.com' }]);
		authService.addAccounts('__internal1', [{ id: 'user3', label: 'internal1@example.com' }]);
		authService.addAccounts('__internal2', [{ id: 'user4', label: 'internal2@example.com' }]);

		// Set up access for all providers
		queryService.provider('github').account('user@github.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('azure').account('user@azure.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('__internal1').account('internal1@example.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('__internal2').account('internal2@example.com').extension('my-extension').setAccessAllowed(true, 'My Extension');

		// Test extension query - should exclude internal providers by default
		const extensionQuery = queryService.extension('my-extension');
		const providersWithAccess = await extensionQuery.getProvidersWithAccess();

		assert.strictEqual(providersWithAccess.length, 2);
		assert.ok(providersWithAccess.includes('github'));
		assert.ok(providersWithAccess.includes('azure'));
		assert.ok(!providersWithAccess.includes('__internal1'));
		assert.ok(!providersWithAccess.includes('__internal2'));
	});

	test('getProvidersWithAccess includes internal providers when requested', async () => {
		// Register multiple providers including internal ones
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const internalProvider = createProvider({ id: '__internal1', label: 'Internal Provider' });

		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('__internal1', internalProvider);

		// Add accounts to all providers
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);
		authService.addAccounts('__internal1', [{ id: 'user2', label: 'internal@example.com' }]);

		// Set up access for all providers
		queryService.provider('github').account('user@github.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('__internal1').account('internal@example.com').extension('my-extension').setAccessAllowed(true, 'My Extension');

		// Test extension query - should include internal providers when requested
		const extensionQuery = queryService.extension('my-extension');
		const providersWithAccess = await extensionQuery.getProvidersWithAccess(true);

		assert.strictEqual(providersWithAccess.length, 2);
		assert.ok(providersWithAccess.includes('github'));
		assert.ok(providersWithAccess.includes('__internal1'));
	});

	test('MCP server getProvidersWithAccess filters internal providers by default', async () => {
		// Register multiple providers including internal ones
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const azureProvider = createProvider({ id: 'azure', label: 'Azure' });
		const internalProvider1 = createProvider({ id: '__internal1', label: 'Internal Provider 1' });
		const internalProvider2 = createProvider({ id: '__internal2', label: 'Internal Provider 2' });

		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('azure', azureProvider);
		authService.registerAuthenticationProvider('__internal1', internalProvider1);
		authService.registerAuthenticationProvider('__internal2', internalProvider2);

		// Add accounts to all providers
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);
		authService.addAccounts('azure', [{ id: 'user2', label: 'user@azure.com' }]);
		authService.addAccounts('__internal1', [{ id: 'user3', label: 'internal1@example.com' }]);
		authService.addAccounts('__internal2', [{ id: 'user4', label: 'internal2@example.com' }]);

		// Set up MCP access for all providers
		queryService.provider('github').account('user@github.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');
		queryService.provider('azure').account('user@azure.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');
		queryService.provider('__internal1').account('internal1@example.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');
		queryService.provider('__internal2').account('internal2@example.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');

		// Test MCP server query - should exclude internal providers by default
		const mcpServerQuery = queryService.mcpServer('my-server');
		const providersWithAccess = await mcpServerQuery.getProvidersWithAccess();

		assert.strictEqual(providersWithAccess.length, 2);
		assert.ok(providersWithAccess.includes('github'));
		assert.ok(providersWithAccess.includes('azure'));
		assert.ok(!providersWithAccess.includes('__internal1'));
		assert.ok(!providersWithAccess.includes('__internal2'));
	});

	test('MCP server getProvidersWithAccess includes internal providers when requested', async () => {
		// Register multiple providers including internal ones
		const githubProvider = createProvider({ id: 'github', label: 'GitHub' });
		const internalProvider = createProvider({ id: '__internal1', label: 'Internal Provider' });

		authService.registerAuthenticationProvider('github', githubProvider);
		authService.registerAuthenticationProvider('__internal1', internalProvider);

		// Add accounts to all providers
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);
		authService.addAccounts('__internal1', [{ id: 'user2', label: 'internal@example.com' }]);

		// Set up MCP access for all providers
		queryService.provider('github').account('user@github.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');
		queryService.provider('__internal1').account('internal@example.com').mcpServer('my-server').setAccessAllowed(true, 'My Server');

		// Test MCP server query - should include internal providers when requested
		const mcpServerQuery = queryService.mcpServer('my-server');
		const providersWithAccess = await mcpServerQuery.getProvidersWithAccess(true);

		assert.strictEqual(providersWithAccess.length, 2);
		assert.ok(providersWithAccess.includes('github'));
		assert.ok(providersWithAccess.includes('__internal1'));
	});

	test('internal provider filtering works with mixed access patterns', async () => {
		// Register mixed providers
		const normalProvider = createProvider({ id: 'normal', label: 'Normal Provider' });
		const internalProvider = createProvider({ id: '__internal', label: 'Internal Provider' });
		const noAccessProvider = createProvider({ id: 'no-access', label: 'No Access Provider' });

		authService.registerAuthenticationProvider('normal', normalProvider);
		authService.registerAuthenticationProvider('__internal', internalProvider);
		authService.registerAuthenticationProvider('no-access', noAccessProvider);

		// Add accounts to all providers
		authService.addAccounts('normal', [{ id: 'user1', label: 'user@normal.com' }]);
		authService.addAccounts('__internal', [{ id: 'user2', label: 'internal@example.com' }]);
		authService.addAccounts('no-access', [{ id: 'user3', label: 'user@noaccess.com' }]);

		// Set up access only for normal and internal providers
		queryService.provider('normal').account('user@normal.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('__internal').account('internal@example.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		// Note: no-access provider deliberately has no access set

		const extensionQuery = queryService.extension('my-extension');

		// Without includeInternal: should only return normal provider
		const providersWithoutInternal = await extensionQuery.getProvidersWithAccess(false);
		assert.strictEqual(providersWithoutInternal.length, 1);
		assert.ok(providersWithoutInternal.includes('normal'));
		assert.ok(!providersWithoutInternal.includes('__internal'));
		assert.ok(!providersWithoutInternal.includes('no-access'));

		// With includeInternal: should return both normal and internal
		const providersWithInternal = await extensionQuery.getProvidersWithAccess(true);
		assert.strictEqual(providersWithInternal.length, 2);
		assert.ok(providersWithInternal.includes('normal'));
		assert.ok(providersWithInternal.includes('__internal'));
		assert.ok(!providersWithInternal.includes('no-access'));
	});

	test('internal provider filtering respects the __ prefix exactly', async () => {
		// Register providers with various naming patterns
		const regularProvider = createProvider({ id: 'regular', label: 'Regular Provider' });
		const underscoreProvider = createProvider({ id: '_single', label: 'Single Underscore Provider' });
		const doubleUnderscoreProvider = createProvider({ id: '__double', label: 'Double Underscore Provider' });
		const tripleUnderscoreProvider = createProvider({ id: '___triple', label: 'Triple Underscore Provider' });
		const underscoreInMiddleProvider = createProvider({ id: 'mid_underscore', label: 'Middle Underscore Provider' });

		authService.registerAuthenticationProvider('regular', regularProvider);
		authService.registerAuthenticationProvider('_single', underscoreProvider);
		authService.registerAuthenticationProvider('__double', doubleUnderscoreProvider);
		authService.registerAuthenticationProvider('___triple', tripleUnderscoreProvider);
		authService.registerAuthenticationProvider('mid_underscore', underscoreInMiddleProvider);

		// Add accounts to all providers
		authService.addAccounts('regular', [{ id: 'user1', label: 'user@regular.com' }]);
		authService.addAccounts('_single', [{ id: 'user2', label: 'user@single.com' }]);
		authService.addAccounts('__double', [{ id: 'user3', label: 'user@double.com' }]);
		authService.addAccounts('___triple', [{ id: 'user4', label: 'user@triple.com' }]);
		authService.addAccounts('mid_underscore', [{ id: 'user5', label: 'user@middle.com' }]);

		// Set up access for all providers
		queryService.provider('regular').account('user@regular.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('_single').account('user@single.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('__double').account('user@double.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('___triple').account('user@triple.com').extension('my-extension').setAccessAllowed(true, 'My Extension');
		queryService.provider('mid_underscore').account('user@middle.com').extension('my-extension').setAccessAllowed(true, 'My Extension');

		const extensionQuery = queryService.extension('my-extension');

		// Without includeInternal: should exclude only providers starting with exactly "__"
		const providersWithoutInternal = await extensionQuery.getProvidersWithAccess(false);
		assert.strictEqual(providersWithoutInternal.length, 3);
		assert.ok(providersWithoutInternal.includes('regular'));
		assert.ok(providersWithoutInternal.includes('_single'));
		assert.ok(!providersWithoutInternal.includes('__double'));
		assert.ok(!providersWithoutInternal.includes('___triple')); // This starts with __, so should be filtered
		assert.ok(providersWithoutInternal.includes('mid_underscore'));

		// With includeInternal: should include all providers
		const providersWithInternal = await extensionQuery.getProvidersWithAccess(true);
		assert.strictEqual(providersWithInternal.length, 5);
		assert.ok(providersWithInternal.includes('regular'));
		assert.ok(providersWithInternal.includes('_single'));
		assert.ok(providersWithInternal.includes('__double'));
		assert.ok(providersWithInternal.includes('___triple'));
		assert.ok(providersWithInternal.includes('mid_underscore'));
	});

	test('getAllAccountPreferences filters internal providers by default for extensions', () => {
		// Register providers
		authService.registerAuthenticationProvider('github', createProvider({ id: 'github', label: 'GitHub' }));
		authService.registerAuthenticationProvider('azure', createProvider({ id: 'azure', label: 'Azure' }));
		authService.registerAuthenticationProvider('__internal', createProvider({ id: '__internal', label: 'Internal' }));

		// Set preferences
		queryService.provider('github').extension('my-extension').setPreferredAccount({ id: 'user1', label: 'user@github.com' });
		queryService.provider('azure').extension('my-extension').setPreferredAccount({ id: 'user2', label: 'user@azure.com' });
		queryService.provider('__internal').extension('my-extension').setPreferredAccount({ id: 'user3', label: 'internal@example.com' });
		const extensionQuery = queryService.extension('my-extension');

		// Without includeInternal: should exclude internal providers
		const prefsWithoutInternal = extensionQuery.getAllAccountPreferences(false);
		assert.strictEqual(prefsWithoutInternal.size, 2);
		assert.strictEqual(prefsWithoutInternal.get('github'), 'user@github.com');
		assert.strictEqual(prefsWithoutInternal.get('azure'), 'user@azure.com');
		assert.strictEqual(prefsWithoutInternal.get('__internal'), undefined);

		// With includeInternal: should include all providers
		const prefsWithInternal = extensionQuery.getAllAccountPreferences(true);
		assert.strictEqual(prefsWithInternal.size, 3);
		assert.strictEqual(prefsWithInternal.get('github'), 'user@github.com');
		assert.strictEqual(prefsWithInternal.get('azure'), 'user@azure.com');
		assert.strictEqual(prefsWithInternal.get('__internal'), 'internal@example.com');

		// Default behavior: should exclude internal providers
		const prefsDefault = extensionQuery.getAllAccountPreferences();
		assert.strictEqual(prefsDefault.size, 2);
		assert.strictEqual(prefsDefault.get('__internal'), undefined);
	});

	test('getAllAccountPreferences filters internal providers by default for MCP servers', () => {
		// Register providers
		authService.registerAuthenticationProvider('github', createProvider({ id: 'github', label: 'GitHub' }));
		authService.registerAuthenticationProvider('azure', createProvider({ id: 'azure', label: 'Azure' }));
		authService.registerAuthenticationProvider('__internal', createProvider({ id: '__internal', label: 'Internal' }));

		// Set preferences
		queryService.provider('github').mcpServer('my-server').setPreferredAccount({ id: 'user1', label: 'user@github.com' });
		queryService.provider('azure').mcpServer('my-server').setPreferredAccount({ id: 'user2', label: 'user@azure.com' });
		queryService.provider('__internal').mcpServer('my-server').setPreferredAccount({ id: 'user3', label: 'internal@example.com' });
		const mcpQuery = queryService.mcpServer('my-server');

		// Without includeInternal: should exclude internal providers
		const prefsWithoutInternal = mcpQuery.getAllAccountPreferences(false);
		assert.strictEqual(prefsWithoutInternal.size, 2);
		assert.strictEqual(prefsWithoutInternal.get('github'), 'user@github.com');
		assert.strictEqual(prefsWithoutInternal.get('azure'), 'user@azure.com');
		assert.strictEqual(prefsWithoutInternal.get('__internal'), undefined);

		// With includeInternal: should include all providers
		const prefsWithInternal = mcpQuery.getAllAccountPreferences(true);
		assert.strictEqual(prefsWithInternal.size, 3);
		assert.strictEqual(prefsWithInternal.get('github'), 'user@github.com');
		assert.strictEqual(prefsWithInternal.get('azure'), 'user@azure.com');
		assert.strictEqual(prefsWithInternal.get('__internal'), 'internal@example.com');

		// Default behavior: should exclude internal providers
		const prefsDefault = mcpQuery.getAllAccountPreferences();
		assert.strictEqual(prefsDefault.size, 2);
		assert.strictEqual(prefsDefault.get('__internal'), undefined);
	});

	test('getAllowedMcpServers method returns servers with trusted state', () => {
		// Register provider and add account
		authService.registerAuthenticationProvider('github', createProvider({ id: 'github', label: 'GitHub' }));
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);

		// Add servers manually to the mock
		mcpAccessService.updateAllowedMcpServers('github', 'user@github.com', [
			{
				id: 'trusted-server',
				name: 'Trusted Server',
				allowed: true,
				trusted: true
			},
			{
				id: 'user-server',
				name: 'User Server',
				allowed: true
			}
		]);

		// Get all allowed servers
		const allowedServers = queryService.provider('github').account('user@github.com').mcpServers().getAllowedMcpServers();

		// Should have both servers
		assert.strictEqual(allowedServers.length, 2);

		// Find the trusted server
		const trustedServer = allowedServers.find(s => s.id === 'trusted-server');
		assert.ok(trustedServer);
		assert.strictEqual(trustedServer.trusted, true);
		assert.strictEqual(trustedServer.allowed, true);

		// Find the user-allowed server
		const userServer = allowedServers.find(s => s.id === 'user-server');
		assert.ok(userServer);
		assert.strictEqual(userServer.trusted, undefined);
		assert.strictEqual(userServer.allowed, true);
	});

	test('getAllowedMcpServers method exposes agentHost metadata', () => {
		authService.registerAuthenticationProvider('github', createProvider({ id: 'github', label: 'GitHub' }));
		authService.addAccounts('github', [{ id: 'user1', label: 'user@github.com' }]);

		mcpAccessService.updateAllowedMcpServers('github', 'user@github.com', [
			{ id: 'agent-host-mcp:remote/GitHub/https://api.example/mcp', name: 'GitHub', allowed: true, agentHost: { authority: 'remote', label: 'SSH: my-host' } }
		]);

		const allowedServers = queryService.provider('github').account('user@github.com').mcpServers().getAllowedMcpServers();
		const agentHostServer = allowedServers.find(s => s.id === 'agent-host-mcp:remote/GitHub/https://api.example/mcp');
		assert.deepStrictEqual(agentHostServer?.agentHost, { authority: 'remote', label: 'SSH: my-host' });
	});

	test('getAllowedExtensions returns extension data with trusted state', () => {
		// Set up some extension access data
		const accountQuery = queryService.provider('github').account('user@example.com');
		accountQuery.extension('ext1').setAccessAllowed(true, 'Extension One');
		accountQuery.extension('ext2').setAccessAllowed(true, 'Extension Two');
		usageService.addAccountUsage('github', 'user@example.com', ['read'], 'ext1', 'Extension One');

		const allowedExtensions = accountQuery.extensions().getAllowedExtensions();

		// Should have both extensions
		assert.strictEqual(allowedExtensions.length, 2);

		// Find the first extension
		const ext1 = allowedExtensions.find(e => e.id === 'ext1');
		assert.ok(ext1);
		assert.strictEqual(ext1.name, 'Extension One');
		assert.strictEqual(ext1.allowed, true);
		assert.strictEqual(ext1.trusted, false); // Not in trusted list
		assert.ok(typeof ext1.lastUsed === 'number');

		// Find the second extension
		const ext2 = allowedExtensions.find(e => e.id === 'ext2');
		assert.ok(ext2);
		assert.strictEqual(ext2.name, 'Extension Two');
		assert.strictEqual(ext2.allowed, true);
		assert.strictEqual(ext2.trusted, false); // Not in trusted list
		assert.strictEqual(ext2.lastUsed, undefined); // No usage
	});

	suite('Account entities query', () => {
		test('getEntityCount returns correct counts', () => {
			const accountQuery = queryService.provider('github').account('user@example.com');

			// Set up test data
			accountQuery.extension('ext1').setAccessAllowed(true, 'Extension One');
			accountQuery.extension('ext2').setAccessAllowed(true, 'Extension Two');
			accountQuery.mcpServer('server1').setAccessAllowed(true, 'Server One');

			const entitiesQuery = accountQuery.entities();
			const counts = entitiesQuery.getEntityCount();

			assert.strictEqual(counts.extensions, 2);
			assert.strictEqual(counts.mcpServers, 1);
			assert.strictEqual(counts.total, 3);
		});

		test('getEntityCount returns zero for clean account', () => {
			const entitiesQuery = queryService.provider('github').account('clean@example.com').entities();
			const counts = entitiesQuery.getEntityCount();

			assert.strictEqual(counts.extensions, 0);
			assert.strictEqual(counts.mcpServers, 0);
			assert.strictEqual(counts.total, 0);
		});
	});
});
