/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as matchers from '../../common/problemMatcher.js';

import assert from 'assert';
import { ValidationState, IProblemReporter, ValidationStatus } from '../../../../../base/common/parsers.js';
import { MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

class ProblemReporter implements IProblemReporter {
	private _validationStatus: ValidationStatus;
	private _messages: string[];

	constructor() {
		this._validationStatus = new ValidationStatus();
		this._messages = [];
	}

	public info(message: string): void {
		this._messages.push(message);
		this._validationStatus.state = ValidationState.Info;
	}

	public warn(message: string): void {
		this._messages.push(message);
		this._validationStatus.state = ValidationState.Warning;
	}

	public error(message: string): void {
		this._messages.push(message);
		this._validationStatus.state = ValidationState.Error;
	}

	public fatal(message: string): void {
		this._messages.push(message);
		this._validationStatus.state = ValidationState.Fatal;
	}

	public hasMessage(message: string): boolean {
		return this._messages.indexOf(message) !== null;
	}
	public get messages(): string[] {
		return this._messages;
	}
	public get state(): ValidationState {
		return this._validationStatus.state;
	}

	public isOK(): boolean {
		return this._validationStatus.isOK();
	}

	public get status(): ValidationStatus {
		return this._validationStatus;
	}
}

suite('ProblemPatternParser', () => {
	let reporter: ProblemReporter;
	let parser: matchers.ProblemPatternParser;
	const testRegexp = new RegExp('test');

	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		reporter = new ProblemReporter();
		parser = new matchers.ProblemPatternParser(reporter);
	});

	suite('single-pattern definitions', () => {
		test('parses a pattern defined by only a regexp', () => {
			const problemPattern: matchers.Config.IProblemPattern = {
				regexp: 'test'
			};
			const parsed = parser.parse(problemPattern);
			assert(reporter.isOK());
			assert.deepStrictEqual(parsed, {
				regexp: testRegexp,
				kind: matchers.ProblemLocationKind.Location,
				file: 1,
				line: 2,
				character: 3,
				message: 0
			});
		});
		test('does not sets defaults for line and character if kind is File', () => {
			const problemPattern: matchers.Config.IProblemPattern = {
				regexp: 'test',
				kind: 'file'
			};
			const parsed = parser.parse(problemPattern);
			assert.deepStrictEqual(parsed, {
				regexp: testRegexp,
				kind: matchers.ProblemLocationKind.File,
				file: 1,
				message: 0
			});
		});
	});

	suite('multi-pattern definitions', () => {
		test('defines a pattern based on regexp and property fields, with file/line location', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3, line: 4, column: 5, message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert(reporter.isOK());
			assert.deepStrictEqual(parsed,
				[{
					regexp: testRegexp,
					kind: matchers.ProblemLocationKind.Location,
					file: 3,
					line: 4,
					character: 5,
					message: 6
				}]
			);
		});
		test('defines a pattern bsaed on regexp and property fields, with location', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3, location: 4, message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert(reporter.isOK());
			assert.deepStrictEqual(parsed,
				[{
					regexp: testRegexp,
					kind: matchers.ProblemLocationKind.Location,
					file: 3,
					location: 4,
					message: 6
				}]
			);
		});
		test('accepts a pattern that provides the fields from multiple entries', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3 },
				{ regexp: 'test1', line: 4 },
				{ regexp: 'test2', column: 5 },
				{ regexp: 'test3', message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert(reporter.isOK());
			assert.deepStrictEqual(parsed, [
				{ regexp: testRegexp, kind: matchers.ProblemLocationKind.Location, file: 3 },
				{ regexp: new RegExp('test1'), line: 4 },
				{ regexp: new RegExp('test2'), character: 5 },
				{ regexp: new RegExp('test3'), message: 6 }
			]);
		});
		test('forbids setting the loop flag outside of the last element in the array', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3, loop: true },
				{ regexp: 'test1', line: 4 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The loop property is only supported on the last line matcher.'));
		});
		test('forbids setting the kind outside of the first element of the array', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3 },
				{ regexp: 'test1', kind: 'file', line: 4 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. The kind property must be provided only in the first element'));
		});

		test('kind: Location requires a regexp', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ file: 0, line: 1, column: 20, message: 0 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is missing a regular expression.'));
		});
		test('kind: Location requires a regexp on every entry', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 3 },
				{ line: 4 },
				{ regexp: 'test2', column: 5 },
				{ regexp: 'test3', message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is missing a regular expression.'));
		});
		test('kind: Location requires a message', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 0, line: 1, column: 20 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must have at least have a file and a message.'));
		});

		test('kind: Location requires a file', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', line: 1, column: 20, message: 0 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must either have kind: "file" or have a line or location match group.'));
		});

		test('kind: Location requires either a line or location', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 1, column: 20, message: 0 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must either have kind: "file" or have a line or location match group.'));
		});

		test('kind: File accepts a regexp, file and message', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', file: 2, kind: 'file', message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert(reporter.isOK());
			assert.deepStrictEqual(parsed,
				[{
					regexp: testRegexp,
					kind: matchers.ProblemLocationKind.File,
					file: 2,
					message: 6
				}]
			);
		});

		test('kind: File requires a file', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', kind: 'file', message: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must have at least have a file and a message.'));
		});

		test('kind: File requires a message', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [
				{ regexp: 'test', kind: 'file', file: 6 }
			];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must have at least have a file and a message.'));
		});

		test('empty pattern array should be handled gracefully', () => {
			const problemPattern: matchers.Config.MultiLineProblemPattern = [];
			const parsed = parser.parse(problemPattern);
			assert.strictEqual(null, parsed);
			assert.strictEqual(ValidationState.Error, reporter.state);
			assert(reporter.hasMessage('The problem pattern is invalid. It must contain at least one pattern.'));
		});
	});
});

suite('LineMatcher - location', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const maxColumn = 2 ** 31 - 1;

	function getRange(pattern: matchers.IProblemPattern | matchers.IProblemPattern[], lines: string[]): number[] | undefined {
		const matcher = matchers.createLineMatcher({
			owner: 'test',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern
		});
		const marker = matcher.handle(lines).match?.marker;
		return marker && [marker.startLineNumber, marker.startColumn, marker.endLineNumber, marker.endColumn];
	}

	test('uses the end line when there is no end column', () => {
		const lineRange: matchers.IProblemPattern[] = [
			{ regexp: /^Check: (.*)$/, message: 1 },
			{ regexp: /^\s+File: (.*):(\d+)-(\d+)$/, file: 1, line: 2, endLine: 3 }
		];
		const columnAndEndLine: matchers.IProblemPattern = { regexp: /^(.*):(\d+):(\d+)-(\d+): (.*)$/, file: 1, line: 2, character: 3, endLine: 4, message: 5 };

		assert.deepStrictEqual({
			lineRange: getRange(lineRange, ['Check: Sample message', '\tFile: /main.tf:5-10']),
			singleLineRange: getRange(lineRange, ['Check: Sample message', '\tFile: /main.tf:5-5']),
			columnAndEndLine: getRange(columnAndEndLine, ['/main.tf:5:3-10: Sample message']),
			columnAndSameEndLine: getRange(columnAndEndLine, ['/main.tf:5:3-5: Sample message']),
		}, {
			lineRange: [5, 1, 10, maxColumn],
			singleLineRange: [5, 1, 5, maxColumn],
			columnAndEndLine: [5, 3, 10, maxColumn],
			columnAndSameEndLine: [5, 3, 5, 3],
		});
	});

	test('keeps the range of a problem without an end line', () => {
		const line: matchers.IProblemPattern = { regexp: /^(.*):(\d+): (.*)$/, file: 1, line: 2, message: 3 };
		const lineAndColumn: matchers.IProblemPattern = { regexp: /^(.*):(\d+):(\d+): (.*)$/, file: 1, line: 2, character: 3, message: 4 };

		assert.deepStrictEqual({
			line: getRange(line, ['/main.tf:5: Sample message']),
			lineAndColumn: getRange(lineAndColumn, ['/main.tf:5:3: Sample message']),
		}, {
			line: [5, 1, 5, maxColumn],
			lineAndColumn: [5, 3, 5, 3],
		});
	});
});

suite('ProblemPatternRegistry - msCompile', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('matches lines with leading whitespace', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = '    /workspace/app.cs(5,10): error CS1001: Sample message';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'CS1001');
		assert.strictEqual(marker.message, 'Sample message');
	});

	test('matches lines without diagnostic code', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = '/workspace/app.cs(3,7): warning : Message without code';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, undefined);
		assert.strictEqual(marker.message, 'Message without code');
	});

	test('matches lines without location information', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = 'Main.cs: warning CS0168: The variable \'x\' is declared but never used';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'CS0168');
		assert.strictEqual(marker.message, 'The variable \'x\' is declared but never used');
		assert.strictEqual(marker.severity, MarkerSeverity.Warning);
	});

	test('matches lines with build prefixes and fatal errors', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = '  1>c:/workspace/app.cs(12): fatal error C1002: Fatal diagnostics';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'C1002');
		assert.strictEqual(marker.message, 'Fatal diagnostics');
		assert.strictEqual(marker.severity, MarkerSeverity.Error);
	});

	test('matches info diagnostics with codes', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = '2>/workspace/app.cs(20,5): info INF1001: Informational diagnostics';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'INF1001');
		assert.strictEqual(marker.message, 'Informational diagnostics');
		assert.strictEqual(marker.severity, MarkerSeverity.Info);
	});

	test('matches lines with subcategory prefixes', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = 'Main.cs(17,20): subcategory warning CS0168: The variable \'x\' is declared but never used';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'CS0168');
		assert.strictEqual(marker.message, 'The variable \'x\' is declared but never used');
		assert.strictEqual(marker.severity, MarkerSeverity.Warning);
	});

	test('matches complex diagnostics with all qualifiers', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = '  12>c:/workspace/Main.cs(42,7,43,2): subcategory fatal error CS9999: Complex diagnostics';
		const result = matcher.handle([line]);
		assert.ok(result.match);
		const marker = result.match!.marker;
		assert.strictEqual(marker.code, 'CS9999');
		assert.strictEqual(marker.message, 'Complex diagnostics');
		assert.strictEqual(marker.severity, MarkerSeverity.Error);
		assert.strictEqual(marker.startLineNumber, 42);
		assert.strictEqual(marker.startColumn, 7);
		assert.strictEqual(marker.endLineNumber, 43);
		assert.strictEqual(marker.endColumn, 2);
	});

	test('ignores diagnostics without origin', () => {
		const matcher = matchers.createLineMatcher({
			owner: 'msCompile',
			applyTo: matchers.ApplyToKind.allDocuments,
			fileLocation: matchers.FileLocationKind.Absolute,
			pattern: matchers.ProblemPatternRegistry.get('msCompile')
		});
		const line = 'warning: The variable \'x\' is declared but never used';
		const result = matcher.handle([line]);
		assert.strictEqual(result.match, null);
	});
});
