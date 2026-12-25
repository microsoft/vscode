/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { EditorConfiguration, IEnvConfiguration } from '../../../browser/config/editorConfiguration.js';
import { migrateOptions } from '../../../browser/config/migrateOptions.js';
import { TabFocus } from '../../../browser/config/tabFocus.js';
import { ConfigurationChangedEvent, EditorExperimentalGpuAcceleration, EditorOption, IEditorHoverOptions, IQuickSuggestionsOptions } from '../../../common/config/editorOptions.js';
import { BareFontInfo, FontInfo } from '../../../common/config/fontInfo.js';
import { EditorZoom } from '../../../common/config/editorZoom.js';
import { TestConfiguration } from './testConfiguration.js';
import { AccessibilitySupport, IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';

suite('Common Editor Config', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// The editor zoom level is global, so restore it for the tests that run later
	let zoomLevel: number;
	setup(() => zoomLevel = EditorZoom.getZoomLevel());
	teardown(() => EditorZoom.setZoomLevel(zoomLevel));

	test('editor-view failure makes editorView validate to off, keeps the schema and notifies once', () => {
		const option = disposables.add(new EditorExperimentalGpuAcceleration());
		const before = ['off', 'on', 'editorView', 'invalid'].map(value => option.validate(value));
		let changes = 0;
		disposables.add(option.onDidChangeAvailability(() => changes++));
		option.disableEditorView();
		option.disableEditorView();
		assert.deepStrictEqual({
			before,
			after: ['off', 'on', 'editorView', 'invalid'].map(value => option.validate(value)),
			values: option.schema?.enum,
			changes
		}, {
			before: ['off', 'editorView', 'editorView', 'off'],
			after: ['off', 'off', 'off', 'off'],
			values: ['off', 'on', 'editorView'],
			changes: 1
		});
	});

	test('Zoom Level', () => {

		//Zoom levels are defined to go between -5, 20 inclusive
		const zoom = EditorZoom;

		zoom.setZoomLevel(0);
		assert.strictEqual(zoom.getZoomLevel(), 0);

		zoom.setZoomLevel(-0);
		assert.strictEqual(zoom.getZoomLevel(), 0);

		zoom.setZoomLevel(5);
		assert.strictEqual(zoom.getZoomLevel(), 5);

		zoom.setZoomLevel(-1);
		assert.strictEqual(zoom.getZoomLevel(), -1);

		zoom.setZoomLevel(9);
		assert.strictEqual(zoom.getZoomLevel(), 9);

		zoom.setZoomLevel(-9);
		assert.strictEqual(zoom.getZoomLevel(), -5);

		zoom.setZoomLevel(20);
		assert.strictEqual(zoom.getZoomLevel(), 20);

		zoom.setZoomLevel(-10);
		assert.strictEqual(zoom.getZoomLevel(), -5);

		zoom.setZoomLevel(9.1);
		assert.strictEqual(zoom.getZoomLevel(), 9.1);

		zoom.setZoomLevel(-9.1);
		assert.strictEqual(zoom.getZoomLevel(), -5);

		zoom.setZoomLevel(Infinity);
		assert.strictEqual(zoom.getZoomLevel(), 20);

		zoom.setZoomLevel(Number.NEGATIVE_INFINITY);
		assert.strictEqual(zoom.getZoomLevel(), -5);
	});

	class TestWrappingConfiguration extends TestConfiguration {
		protected override _readEnvConfiguration(): IEnvConfiguration {
			return {
				extraEditorClassName: '',
				outerWidth: 1000,
				outerHeight: 100,
				emptySelectionClipboard: true,
				pixelRatio: 1,
				accessibilitySupport: AccessibilitySupport.Unknown,
				editContextSupported: true,
			};
		}
	}

	function assertWrapping(config: TestConfiguration, isViewportWrapping: boolean, wrappingColumn: number): void {
		const options = config.options;
		const wrappingInfo = options.get(EditorOption.wrappingInfo);
		assert.strictEqual(wrappingInfo.isViewportWrapping, isViewportWrapping);
		assert.strictEqual(wrappingInfo.wrappingColumn, wrappingColumn);
	}

	test('wordWrap default', () => {
		const config = new TestWrappingConfiguration({});
		assertWrapping(config, false, -1);
		config.dispose();
	});

	test('wordWrap compat false', () => {
		const config = new TestWrappingConfiguration({
			// eslint-disable-next-line local/code-no-any-casts
			wordWrap: <any>false
		});
		assertWrapping(config, false, -1);
		config.dispose();
	});

	test('wordWrap compat true', () => {
		const config = new TestWrappingConfiguration({
			// eslint-disable-next-line local/code-no-any-casts
			wordWrap: <any>true
		});
		assertWrapping(config, true, 80);
		config.dispose();
	});

	test('wordWrap on', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'on'
		});
		assertWrapping(config, true, 80);
		config.dispose();
	});

	test('wordWrap on without minimap', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'on',
			minimap: {
				enabled: false
			}
		});
		assertWrapping(config, true, 88);
		config.dispose();
	});

	test('wordWrap on does not use wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'on',
			wordWrapColumn: 10
		});
		assertWrapping(config, true, 80);
		config.dispose();
	});

	test('wordWrap off', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'off'
		});
		assertWrapping(config, false, -1);
		config.dispose();
	});

	test('wordWrap off does not use wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'off',
			wordWrapColumn: 10
		});
		assertWrapping(config, false, -1);
		config.dispose();
	});

	test('wordWrap wordWrapColumn uses default wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'wordWrapColumn'
		});
		assertWrapping(config, false, 80);
		config.dispose();
	});

	test('wordWrap wordWrapColumn uses wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'wordWrapColumn',
			wordWrapColumn: 100
		});
		assertWrapping(config, false, 100);
		config.dispose();
	});

	test('wordWrap wordWrapColumn validates wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'wordWrapColumn',
			wordWrapColumn: -1
		});
		assertWrapping(config, false, 1);
		config.dispose();
	});

	test('wordWrap bounded uses default wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'bounded'
		});
		assertWrapping(config, true, 80);
		config.dispose();
	});

	test('wordWrap bounded uses wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'bounded',
			wordWrapColumn: 40
		});
		assertWrapping(config, true, 40);
		config.dispose();
	});

	test('wordWrap bounded validates wordWrapColumn', () => {
		const config = new TestWrappingConfiguration({
			wordWrap: 'bounded',
			wordWrapColumn: -1
		});
		assertWrapping(config, true, 1);
		config.dispose();
	});

	test('issue #53152: Cannot assign to read only property \'enabled\' of object', () => {
		const hoverOptions: IEditorHoverOptions = {};
		Object.defineProperty(hoverOptions, 'enabled', {
			writable: false,
			value: 'on'
		});
		const config = new TestConfiguration({ hover: hoverOptions });

		assert.strictEqual(config.options.get(EditorOption.hover).enabled, 'on');
		config.updateOptions({ hover: { enabled: 'off' } });
		assert.strictEqual(config.options.get(EditorOption.hover).enabled, 'off');

		config.dispose();
	});

	test('does not emit event when nothing changes', () => {
		const config = new TestConfiguration({ glyphMargin: true, roundedSelection: false });
		let event: ConfigurationChangedEvent | null = null;
		const disposable = config.onDidChange(e => event = e);
		assert.strictEqual(config.options.get(EditorOption.glyphMargin), true);

		config.updateOptions({ glyphMargin: true });
		config.updateOptions({ roundedSelection: false });
		assert.strictEqual(event, null);
		config.dispose();
		disposable.dispose();
	});

	test('issue #94931: Unable to open source file', () => {
		const config = new TestConfiguration({ quickSuggestions: null! });
		const actual = <Readonly<Required<IQuickSuggestionsOptions>>>config.options.get(EditorOption.quickSuggestions);
		assert.deepStrictEqual(actual, {
			other: 'offWhenInlineCompletions',
			comments: 'off',
			strings: 'off'
		});
		config.dispose();
	});

	test('issue #102920: Can\'t snap or split view with JSON files', () => {
		const config = new TestConfiguration({ quickSuggestions: null! });
		config.updateOptions({ quickSuggestions: { strings: true } });
		const actual = <Readonly<Required<IQuickSuggestionsOptions>>>config.options.get(EditorOption.quickSuggestions);
		assert.deepStrictEqual(actual, {
			other: 'offWhenInlineCompletions',
			comments: 'off',
			strings: 'on'
		});
		config.dispose();
	});

	test('issue #151926: Untyped editor options apply', () => {
		const config = new TestConfiguration({});
		config.updateOptions({ unicodeHighlight: { allowedCharacters: { 'x': true } } });
		const actual = config.options.get(EditorOption.unicodeHighlighting);
		assert.deepStrictEqual(actual,
			{
				nonBasicASCII: 'inUntrustedWorkspace',
				invisibleCharacters: true,
				ambiguousCharacters: true,
				includeComments: 'inUntrustedWorkspace',
				includeStrings: 'inUntrustedWorkspace',
				allowedCharacters: { 'x': true },
				allowedLocales: { '_os': true, '_vscode': true }
			}
		);
		config.dispose();
	});

	suite('tabFocusMode', () => {
		let originalTabFocusMode: boolean;
		setup(() => originalTabFocusMode = TabFocus.getTabFocusMode());
		teardown(() => TabFocus.setTabFocusMode(originalTabFocusMode));

		test('inherits the global mode unless explicitly enabled', () => {
			TabFocus.setTabFocusMode(true);
			const configs = [undefined, false, true].map(tabFocusMode => disposables.add(new TestConfiguration({ tabFocusMode })));
			const initialValues = configs.map(config => config.options.get(EditorOption.tabFocusMode));
			const changes = configs.map(config => {
				const changes: { changed: boolean; value: boolean }[] = [];
				disposables.add(config.onDidChange(e => changes.push({
					changed: e.hasChanged(EditorOption.tabFocusMode),
					value: config.options.get(EditorOption.tabFocusMode)
				})));
				return changes;
			});

			TabFocus.setTabFocusMode(false);
			TabFocus.setTabFocusMode(false);
			TabFocus.setTabFocusMode(true);
			TabFocus.setTabFocusMode(true);

			const expectedChanges = [{ changed: true, value: false }, { changed: true, value: true }];
			assert.deepStrictEqual({ initialValues, changes }, {
				initialValues: [true, true, true],
				changes: [expectedChanges, expectedChanges, []]
			});
		});

		test('emits only effective changes when updating the editor option', () => {
			TabFocus.setTabFocusMode(true);
			const config = disposables.add(new TestConfiguration({ tabFocusMode: false }));
			const changes: { changed: boolean; value: boolean }[] = [];
			disposables.add(config.onDidChange(e => changes.push({
				changed: e.hasChanged(EditorOption.tabFocusMode),
				value: config.options.get(EditorOption.tabFocusMode)
			})));

			config.updateOptions({ tabFocusMode: true });
			config.updateOptions({ tabFocusMode: false });
			TabFocus.setTabFocusMode(false);
			config.updateOptions({ tabFocusMode: true });
			config.updateOptions({ tabFocusMode: false });

			assert.deepStrictEqual(changes, [
				{ changed: true, value: false },
				{ changed: true, value: true },
				{ changed: true, value: false }
			]);
		});
	});

	test('accessibilitySupport on auto honors a detected screen reader that is turned off', () => {
		class FixedAccessibilityService extends TestAccessibilityService {
			constructor(private readonly _isScreenReaderOptimized: boolean, private readonly _platformSupport: AccessibilitySupport) {
				super();
			}
			override isScreenReaderOptimized(): boolean { return this._isScreenReaderOptimized; }
			override getAccessibilitySupport(): AccessibilitySupport { return this._platformSupport; }
		}
		class EnvAccessibilityConfiguration extends EditorConfiguration {
			constructor(accessibilityService: IAccessibilityService) {
				super(false, MenuId.EditorContext, {}, null, undefined, accessibilityService);
			}
			protected override _readFontInfo(bareFontInfo: BareFontInfo): FontInfo {
				return new FontInfo({ ...bareFontInfo, isMonospace: true, typicalHalfwidthCharacterWidth: 10, typicalFullwidthCharacterWidth: 20, canUseHalfwidthRightwardsArrow: true, spaceWidth: 10, middotWidth: 10, wsmiddotWidth: 10, maxDigitWidth: 10 }, true);
			}
		}
		const read = (isScreenReaderOptimized: boolean, platformSupport: AccessibilitySupport) => {
			const config = disposables.add(new EnvAccessibilityConfiguration(new FixedAccessibilityService(isScreenReaderOptimized, platformSupport)));
			return config.options.get(EditorOption.accessibilitySupport);
		};

		assert.deepStrictEqual({
			offWithDetectedScreenReader: read(false, AccessibilitySupport.Enabled),
			detectedScreenReader: read(true, AccessibilitySupport.Enabled),
			onWithoutDetection: read(true, AccessibilitySupport.Unknown),
			noDetection: read(false, AccessibilitySupport.Unknown),
			noScreenReader: read(false, AccessibilitySupport.Disabled),
		}, {
			offWithDetectedScreenReader: AccessibilitySupport.Disabled,
			detectedScreenReader: AccessibilitySupport.Enabled,
			onWithoutDetection: AccessibilitySupport.Enabled,
			noDetection: AccessibilitySupport.Unknown,
			noScreenReader: AccessibilitySupport.Disabled,
		});
	});
});

suite('migrateOptions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function migrate(options: any): any {
		migrateOptions(options);
		return options;
	}

	test('wordWrap', () => {
		assert.deepStrictEqual(migrate({ wordWrap: true }), { wordWrap: 'on' });
		assert.deepStrictEqual(migrate({ wordWrap: false }), { wordWrap: 'off' });
	});
	test('lineNumbers', () => {
		assert.deepStrictEqual(migrate({ lineNumbers: true }), { lineNumbers: 'on' });
		assert.deepStrictEqual(migrate({ lineNumbers: false }), { lineNumbers: 'off' });
	});
	test('autoClosingBrackets', () => {
		assert.deepStrictEqual(migrate({ autoClosingBrackets: false }), { autoClosingBrackets: 'never', autoClosingQuotes: 'never', autoSurround: 'never' });
	});
	test('cursorBlinking', () => {
		assert.deepStrictEqual(migrate({ cursorBlinking: 'visible' }), { cursorBlinking: 'solid' });
	});
	test('renderWhitespace', () => {
		assert.deepStrictEqual(migrate({ renderWhitespace: true }), { renderWhitespace: 'boundary' });
		assert.deepStrictEqual(migrate({ renderWhitespace: false }), { renderWhitespace: 'none' });
	});
	test('renderLineHighlight', () => {
		assert.deepStrictEqual(migrate({ renderLineHighlight: true }), { renderLineHighlight: 'line' });
		assert.deepStrictEqual(migrate({ renderLineHighlight: false }), { renderLineHighlight: 'none' });
	});
	test('acceptSuggestionOnEnter', () => {
		assert.deepStrictEqual(migrate({ acceptSuggestionOnEnter: true }), { acceptSuggestionOnEnter: 'on' });
		assert.deepStrictEqual(migrate({ acceptSuggestionOnEnter: false }), { acceptSuggestionOnEnter: 'off' });
	});
	test('tabCompletion', () => {
		assert.deepStrictEqual(migrate({ tabCompletion: true }), { tabCompletion: 'onlySnippets' });
		assert.deepStrictEqual(migrate({ tabCompletion: false }), { tabCompletion: 'off' });
	});
	test('suggest.filteredTypes', () => {
		assert.deepStrictEqual(
			migrate({
				suggest: {
					filteredTypes: {
						method: false,
						function: false,
						constructor: false,
						deprecated: false,
						field: false,
						variable: false,
						class: false,
						struct: false,
						interface: false,
						module: false,
						property: false,
						event: false,
						operator: false,
						unit: false,
						value: false,
						constant: false,
						enum: false,
						enumMember: false,
						keyword: false,
						text: false,
						color: false,
						file: false,
						reference: false,
						folder: false,
						typeParameter: false,
						snippet: false,
					}
				}
			}), {
			suggest: {
				filteredTypes: undefined,
				showMethods: false,
				showFunctions: false,
				showConstructors: false,
				showDeprecated: false,
				showFields: false,
				showVariables: false,
				showClasses: false,
				showStructs: false,
				showInterfaces: false,
				showModules: false,
				showProperties: false,
				showEvents: false,
				showOperators: false,
				showUnits: false,
				showValues: false,
				showConstants: false,
				showEnums: false,
				showEnumMembers: false,
				showKeywords: false,
				showWords: false,
				showColors: false,
				showFiles: false,
				showReferences: false,
				showFolders: false,
				showTypeParameters: false,
				showSnippets: false,
			}
		});
	});
	test('quickSuggestions', () => {
		assert.deepStrictEqual(migrate({ quickSuggestions: true }), { quickSuggestions: { comments: 'on', strings: 'on', other: 'on' } });
		assert.deepStrictEqual(migrate({ quickSuggestions: false }), { quickSuggestions: { comments: 'off', strings: 'off', other: 'off' } });
		assert.deepStrictEqual(migrate({ quickSuggestions: { comments: 'on', strings: 'off' } }), { quickSuggestions: { comments: 'on', strings: 'off' } });
	});
	test('hover', () => {
		assert.deepStrictEqual(migrate({ hover: true }), { hover: { enabled: 'on' } });
		assert.deepStrictEqual(migrate({ hover: false }), { hover: { enabled: 'off' } });
	});
	test('parameterHints', () => {
		assert.deepStrictEqual(migrate({ parameterHints: true }), { parameterHints: { enabled: true } });
		assert.deepStrictEqual(migrate({ parameterHints: false }), { parameterHints: { enabled: false } });
	});
	test('autoIndent', () => {
		assert.deepStrictEqual(migrate({ autoIndent: true }), { autoIndent: 'full' });
		assert.deepStrictEqual(migrate({ autoIndent: false }), { autoIndent: 'advanced' });
	});
	test('matchBrackets', () => {
		assert.deepStrictEqual(migrate({ matchBrackets: true }), { matchBrackets: 'always' });
		assert.deepStrictEqual(migrate({ matchBrackets: false }), { matchBrackets: 'never' });
	});
	test('renderIndentGuides, highlightActiveIndentGuide', () => {
		assert.deepStrictEqual(migrate({ renderIndentGuides: true }), { renderIndentGuides: undefined, guides: { indentation: true } });
		assert.deepStrictEqual(migrate({ renderIndentGuides: false }), { renderIndentGuides: undefined, guides: { indentation: false } });
		assert.deepStrictEqual(migrate({ highlightActiveIndentGuide: true }), { highlightActiveIndentGuide: undefined, guides: { highlightActiveIndentation: true } });
		assert.deepStrictEqual(migrate({ highlightActiveIndentGuide: false }), { highlightActiveIndentGuide: undefined, guides: { highlightActiveIndentation: false } });
	});

	test('migration does not overwrite new setting', () => {
		assert.deepStrictEqual(migrate({ renderIndentGuides: true, guides: { indentation: false } }), { renderIndentGuides: undefined, guides: { indentation: false } });
		assert.deepStrictEqual(migrate({ highlightActiveIndentGuide: true, guides: { highlightActiveIndentation: false } }), { highlightActiveIndentGuide: undefined, guides: { highlightActiveIndentation: false } });
	});
});
