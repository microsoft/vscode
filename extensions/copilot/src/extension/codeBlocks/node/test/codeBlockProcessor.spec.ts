/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { assert, suite, test } from 'vitest';
import type { ChatVulnerability } from 'vscode';
import { URI } from '../../../../util/vs/base/common/uri';
import { MarkdownString } from '../../../../vscodeTypes';
import { CodeBlock } from '../../../prompt/common/conversation';
import { CodeBlockInfo, CodeBlockProcessor, CodeBlockTrackingChatResponseStream, LineProcessor } from '../codeBlockProcessor';

suite('CodeBlockProcessor', () => {

	type ReportedMarkdown = { markdown: string; codeBlock: CodeBlockInfo | undefined; vulnerabilities: ChatVulnerability[] | undefined };

	function newCodeBlockProcessor(reportedCodeblocks: CodeBlock[] = [], reportedMarkdown: ReportedMarkdown[] = [], lineProcessor?: LineProcessor) {
		return new CodeBlockProcessor(
			(path) => URI.file(path),
			(markdown, codeBlockInfo, vulnerabilities) => reportedMarkdown.push({ markdown: markdown.value, codeBlock: codeBlockInfo, vulnerabilities }),
			(codeblock) => reportedCodeblocks.push(codeblock),
			lineProcessor
		);
	}

	test('flush right after an opening fence does not emit the fence twice', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];
		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);

		tracker.processMarkdown('```ts\n', undefined);
		tracker.flush(); // e.g. a reference or progress part arrives mid-stream
		tracker.flush(); // e.g. a usage part, then finish
		tracker.processMarkdown('const x = 1;\n```\n', undefined);
		tracker.flush();

		assert.deepEqual(reportedMarkdown.map(m => m.markdown), ['```ts\n', 'const x = 1;\n', '```\n']);
		assert.deepEqual(reportedCodeblocks, [{ code: 'const x = 1;\n', markdownBeforeBlock: '', language: 'ts', resource: undefined }]);
	});

	test('a file path line after a mid-stream flush is still recognized', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];
		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);

		tracker.processMarkdown('```ts\n', undefined);
		tracker.flush();
		tracker.processMarkdown('// filepath: /a/b.ts\nconst x = 1;\n```\n', undefined);
		tracker.flush();

		assert.deepEqual(reportedMarkdown.map(m => m.markdown), ['```ts\n', 'const x = 1;\n', '```\n']);
		assert.strictEqual(reportedCodeblocks[0].resource?.path, '/a/b.ts');
	});

	test('reports the resource of a file path resolved after the fence was flushed', () => {
		const reportedMarkdown: ReportedMarkdown[] = [];
		const reportedResources: { index: number; path: string | undefined }[] = [];
		const tracker = new CodeBlockProcessor(
			(path) => URI.file(path),
			(markdown, codeBlock, vulnerabilities) => reportedMarkdown.push({ markdown: markdown.value, codeBlock, vulnerabilities }),
			() => { },
			undefined,
			// capture the values when the callback runs, the info object is updated later
			(codeBlock) => reportedResources.push({ index: codeBlock.index, path: codeBlock.resource?.path })
		);

		tracker.processMarkdown('```ts\n', undefined);
		tracker.flush();
		tracker.processMarkdown('// filepath: /a/b.ts\n', undefined);
		tracker.flush(); // the stream ends right after the file path

		assert.deepEqual(reportedMarkdown.map(m => m.markdown), ['```ts\n']);
		assert.deepEqual(reportedResources, [{ index: 0, path: '/a/b.ts' }]);
	});

	test('does not report the resource separately when the fence was not flushed early', () => {
		const reportedResources: string[] = [];
		const tracker = new CodeBlockProcessor(
			(path) => URI.file(path),
			() => { },
			() => { },
			undefined,
			(codeBlock) => reportedResources.push(codeBlock.resource!.path)
		);

		tracker.processMarkdown('```ts\n// filepath: /a/b.ts\nconst x = 1;\n```\n', undefined);
		tracker.flush();

		assert.deepEqual(reportedResources, []);
	});

	test('reports the resource of a file path that arrives without a trailing newline after a flush', () => {
		const reportedResources: (string | undefined)[] = [];
		const tracker = new CodeBlockProcessor((path) => URI.file(path), () => { }, () => { }, undefined, (codeBlock) => reportedResources.push(codeBlock.resource?.path));

		tracker.processMarkdown('```ts\n', undefined);
		tracker.flush();
		tracker.processMarkdown('// filepath: /a/b.ts', undefined);
		tracker.flush();

		assert.deepEqual(reportedResources, ['/a/b.ts']);
	});

	test('reports nothing when a flushed block names a file path that cannot be resolved', () => {
		const reportedMarkdown: ReportedMarkdown[] = [];
		const reportedResources: unknown[] = [];
		const tracker = new CodeBlockProcessor(
			() => undefined,
			(markdown, codeBlock, vulnerabilities) => reportedMarkdown.push({ markdown: markdown.value, codeBlock, vulnerabilities }),
			() => { },
			undefined,
			(codeBlock) => reportedResources.push(codeBlock)
		);

		tracker.processMarkdown('```ts\n', undefined);
		tracker.flush();
		tracker.processMarkdown('// filepath: /a/b.ts\nconst x = 1;\n```\n', undefined);
		tracker.flush();

		assert.deepEqual(reportedMarkdown.map(m => m.markdown), ['```ts\n', 'const x = 1;\n', '```\n']);
		assert.deepEqual(reportedResources, []);
	});

	suite('CodeBlockTrackingChatResponseStream', () => {
		function newTrackingStream() {
			const calls: string[] = [];
			const wrapped = new Proxy({}, {
				get: (_target, name) => (...args: unknown[]) => {
					const arg = args[0];
					const value = URI.isUri(arg) ? arg.path : typeof arg === 'object' && arg && 'value' in arg ? (arg as { value: unknown }).value : arg;
					calls.push(`${String(name)}:${typeof value === 'string' ? value : ''}`);
				}
			});
			const pathService = { resolveFilePath: (path: string) => URI.file(path) };
			const stream = new CodeBlockTrackingChatResponseStream(wrapped as any, false, pathService as any);
			return { stream, calls };
		}

		test('reports the code block uri once when the stream ends right after a file path that follows a flush', () => {
			const { stream, calls } = newTrackingStream();

			stream.markdown('```ts\n');
			stream.thinkingProgress({ text: '' } as any);
			stream.markdown('// filepath: /a/b.ts\n');
			stream.finish();

			assert.deepEqual(calls, ['markdown:```ts\n', 'thinkingProgress:', 'codeblockUri:/a/b.ts']);
		});

		test('does not report the code block uri twice when the block continues after the file path', () => {
			const { stream, calls } = newTrackingStream();

			stream.markdown('```ts\n');
			stream.thinkingProgress({ text: '' } as any);
			stream.markdown('// filepath: /a/b.ts\nconst x = 1;\n```\n');
			const metadata = stream.finish();

			assert.deepEqual(calls, ['markdown:```ts\n', 'thinkingProgress:', 'codeblockUri:/a/b.ts', 'markdown:const x = 1;\n', 'markdown:```\n']);
			assert.strictEqual(metadata.codeBlocks[0].resource?.path, '/a/b.ts');
		});

		test('reports the code block uri with the fence when nothing flushes in between', () => {
			const { stream, calls } = newTrackingStream();

			stream.markdown('```ts\n// filepath: /a/b.ts\nconst x = 1;\n```\n');
			stream.finish();

			assert.deepEqual(calls, ['markdown:```ts\n', 'codeblockUri:/a/b.ts', 'markdown:const x = 1;\n', 'markdown:```\n']);
		});
	});

	test('append multi line text', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];
		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);

		const lines = [
			'hello\n',
			'```ts\n',
			'console.log("Hello, world!");\n',
			'```'
		].join('');
		tracker.processMarkdown(lines, undefined);
		tracker.flush();

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello, world!");\n',
			markdownBeforeBlock: 'hello\n',
			language: 'ts',
			resource: undefined
		});

		const resource = undefined;
		const language = 'ts';

		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello, world!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);

	});

	test('append muliple lines', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		[
			'hello\n',
			'```ts\n',
			'console.log("Hello!");\n',
			'console.log("World!");\n',
			'```'
		].forEach(line => tracker.processMarkdown(line, undefined));
		tracker.flush();

		const resource = undefined;
		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello!");\nconsole.log("World!");\n',
			markdownBeforeBlock: 'hello\n',
			language,
			resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("World!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);

	});

	test('append muliple partial lines', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		[
			'he', 'llo\n',
			'```', 'ts\n',
			'console', '.log("Hello!");\nconsole',
			'.log("World!");\n',
			'```'
		].forEach(line => tracker.processMarkdown(line, undefined));
		tracker.flush();

		const resource = undefined;
		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello!");\nconsole.log("World!");\n',
			markdownBeforeBlock: 'hello\n',
			language,
			resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'he', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'llo\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '.log("World!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);
	});

	test('append partial lines 1', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		[
			'12', '345\n',
			'`123`', '```456```\n',
			'`', '`', '123\n``\n',
			'`', '`', '`', 'ts\n',
			'# filepath: /project/foo\n',
			'`', '`', '123``',
			'456\n',
			'```'
		].forEach(line => tracker.processMarkdown(line, undefined));
		tracker.flush();

		const resource = URI.file('/project/foo');
		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: '``123``456\n',
			markdownBeforeBlock: '12345\n`123````456```\n``123\n``\n',
			language,
			resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: '12', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '345\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '`123`', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```456```\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '``123\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '``\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '``123``456\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);
	});


	test('multiple code blocks', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		tracker.processMarkdown([
			'hello\n',
			'```ts\n',
			'console.log("Hello, world!");\n',
			'```\n',
			'more\n',
			'more\n',
			'more\n',
			'```ts\n',
			'console.log("more");\n',
			'```'
		].join(''));
		tracker.flush();

		const language = 'ts';
		const resource = undefined;

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello, world!");\n',
			markdownBeforeBlock: 'hello\n',
			language,
			resource
		});
		assert.deepEqual(reportedCodeblocks[1], {
			code: 'console.log("more");\n',
			markdownBeforeBlock: 'more\nmore\nmore\n',
			language,
			resource
		});


		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello, world!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("more");\n', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
		]);


	});

	test('code blocks with tildes', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);

		tracker.processMarkdown([
			'~~~ts\n',
			'// using tilde\n',
			'~~~\n',
			'````ts\n',
			'// using 4 backticks\n',
			'````\n',
		].join(''));
		tracker.flush();

		const resource = undefined;
		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: '// using tilde\n',
			markdownBeforeBlock: '',
			language,
			resource
		});
		assert.deepEqual(reportedCodeblocks[1], {
			code: '// using 4 backticks\n',
			markdownBeforeBlock: '',
			language,
			resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: '~~~ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '// using tilde\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '~~~\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '````ts\n', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
			{ markdown: '// using 4 backticks\n', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
			{ markdown: '````\n', codeBlock: { index: 1, resource, language }, vulnerabilities: undefined },
		]);
	});

	test('nested code blocks', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		tracker.processMarkdown([
			'````ts\n',
			'// using 4 backticks\n',
			'```ts\n',
			'// nested using 3 backticks\n',
			'```\n',
			'````\n',
		].join(''));
		tracker.flush();

		const resource = undefined;
		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: [
				'// using 4 backticks\n',
				'```ts\n',
				'// nested using 3 backticks\n',
				'```\n',
			].join(''),
			markdownBeforeBlock: '',
			language,
			resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: '````ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '// using 4 backticks\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '// nested using 3 backticks\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '````\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);
	});

	test('file marker', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		tracker.processMarkdown([
			'hello\n',
			'```ts\n',
			'// filepath: /project/foo0\n',
			'console.log("Hello, world!");\n',
			'```\n',
			'more\n',
			'more\n',
			'more\n',
			'```html\n',
			'<!-- filepath: /project/foo1 -->\n',
			'<html>more</html>\n',
			'```'
		].join(''));
		tracker.flush();

		const resource0 = URI.file('/project/foo0');
		const language0 = 'ts';
		const resource1 = URI.file('/project/foo1');
		const language1 = 'html';

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello, world!");\n',
			markdownBeforeBlock: 'hello\n',
			language: language0,
			resource: resource0
		});
		assert.deepEqual(reportedCodeblocks[1], {
			code: '<html>more</html>\n',
			markdownBeforeBlock: 'more\nmore\nmore\n',
			language: language1,
			resource: resource1
		});



		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello, world!");\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: '```\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```html\n', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
			{ markdown: '<html>more</html>\n', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
		]);
	});

	test('new line after file marker', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		tracker.processMarkdown([
			'hello\n',
			'```ts\n',
			'// filepath: /project/foo0\n',
			'\n',
			'console.log("Hello, world!");\n',
			'```\n',
			'more\n',
			'more\n',
			'more\n',
			'```html\n',
			'<!-- filepath: /project/foo1 -->\n',
			'\n',
			'\n',
			'<html>more</html>\n',
			'```'
		].join(''));
		tracker.flush();

		const resource0 = URI.file('/project/foo0');
		const language0 = 'ts';
		const resource1 = URI.file('/project/foo1');
		const language1 = 'html';

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello, world!");\n',
			markdownBeforeBlock: 'hello\n',
			language: language0,
			resource: resource0
		});
		assert.deepEqual(reportedCodeblocks[1], {
			code: '\n<html>more</html>\n',
			markdownBeforeBlock: 'more\nmore\nmore\n',
			language: language1,
			resource: resource1
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello, world!");\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: '```\n', codeBlock: { index: 0, resource: resource0, language: language0 }, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: 'more\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```html\n', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
			{ markdown: '\n', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
			{ markdown: '<html>more</html>\n', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
			{ markdown: '```', codeBlock: { index: 1, resource: resource1, language: language1 }, vulnerabilities: undefined },
		]);
	});


	test('file marker reported', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const resource = URI.file('/project/foo');

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		tracker.processMarkdown([
			'hello\n',
			'```ts\n',
		].join(''));
		tracker.processCodeblockUri(resource);
		tracker.processMarkdown([
			'console.log("Hello, world!");\n',
			'```\n',
		].join(''));
		tracker.flush();

		const language = 'ts';

		assert.deepEqual(reportedCodeblocks[0], {
			code: 'console.log("Hello, world!");\n',
			markdownBeforeBlock: 'hello\n',
			language: language,
			resource: resource
		});

		assert.deepEqual(reportedMarkdown, [
			{ markdown: 'hello\n', codeBlock: undefined, vulnerabilities: undefined },
			{ markdown: '```ts\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: 'console.log("Hello, world!");\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
			{ markdown: '```\n', codeBlock: { index: 0, resource, language }, vulnerabilities: undefined },
		]);

	});

	test('nested codeblocks with the same separator', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown);
		const lines = [
			'```markdown\n',
			'# Example Markdown Document\n',
			'\n',
			'This is an example of a Markdown document that contains a code block.\n',
			'\n',
			'## Code Block\n',
			'\n',
			'Here is a code block in TypeScript:\n',
			'\n',
			'```typescript\n',
			'// Generated by Copilot\n',
			'class Example {\n',
			'    private _value: number;\n',
			'}\n',
			'```\n',
			'```\n'
		];
		tracker.processMarkdown(lines.join(''));
		tracker.flush();

		const resource = undefined;
		const language = 'markdown';

		assert.deepEqual(reportedCodeblocks[0], {
			code: lines.slice(1, lines.length - 1).join(''),
			markdownBeforeBlock: '',
			language: language,
			resource: resource
		});

		assert.deepEqual(reportedMarkdown, lines.map(markdown => ({ markdown, codeBlock: { index: 0, resource, language }, vulnerabilities: undefined })));


	});

	test('line handler', () => {
		const reportedCodeblocks: CodeBlock[] = [];
		const reportedMarkdown: ReportedMarkdown[] = [];

		const lineProcessor = {
			matchesLineStart(linePart: string, inCodeBlock: boolean): boolean {
				return linePart.startsWith('###'.substring(0, linePart.length));
			},
			process(line: MarkdownString, inCodeBlock: boolean): MarkdownString {
				return new MarkdownString(inCodeBlock ? line.value.toLowerCase() : line.value.toUpperCase());
			}
		};

		const tracker = newCodeBlockProcessor(reportedCodeblocks, reportedMarkdown, lineProcessor);
		const lines = [
			'# Big Header\n',
			'### Example Header\n',
			'\n',
			'This is an example of a Markdown document that contains a code block.\n',
			'\n',
			'#### Outside\n',
			'\n',
			'Here is a code block:\n',
			'\n',
			'```markdown\n', // line 9
			'# Unrelated\n',
			'## Unrelated\n',
			'### Inside\n',
			'```\n',
		];
		// process character by character to simulate streaming
		lines.join('').split('').forEach(s =>
			tracker.processMarkdown(s)
		);
		tracker.flush();

		const resource = undefined;
		const language = 'markdown';

		const expectedLines = [...lines];
		expectedLines[1] = '### EXAMPLE HEADER\n';
		expectedLines[5] = '#### OUTSIDE\n';
		expectedLines[12] = '### inside\n';


		assert.deepEqual(reportedCodeblocks[0], {
			code: expectedLines.slice(10, 13).join(''),
			markdownBeforeBlock: expectedLines.slice(0, 9).join(''),
			language: language,
			resource: resource
		});

		assert.deepEqual(reportedMarkdown.map(m => m.markdown).join(''), expectedLines.join(''));


	});

});
