/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { isSafari } from '../../../../../../../base/browser/browser.js';
import { getWindow } from '../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../../base/common/platform.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../../../editor/browser/services/codeEditorService.js';
import { ContentHoverController } from '../../../../../../../editor/contrib/hover/browser/contentHoverController.js';
import '../../../../../../../editor/contrib/hover/browser/hoverContribution.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatQuestionCarouselPart, IChatQuestionCarouselOptions } from '../../../../browser/widget/chatContentParts/chatQuestionCarouselPart.js';
import { IChatQuestionAnswerValue, IChatQuestionCarousel } from '../../../../common/chatService/chatService.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatQuestionCarouselData } from '../../../../common/model/chatProgressTypes/chatQuestionCarouselData.js';
import { IChatInputSuggestionService } from '../../../../common/sessionObserver/chatSessionObserver.js';
import { CHAT_QUESTION_ANSWER_SCHEME } from '../../../../browser/widget/chatContentParts/chatQuestionAnswerEditor.js';
import { AgentHostAutoReplyAnswer } from '../../../../../../../platform/agentHost/common/agentHostSchema.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { IUserInteractionService, MockUserInteractionService } from '../../../../../../../platform/userInteraction/browser/userInteractionService.js';
import '../../../../../../browser/media/style.css';
import '../../../../browser/widget/media/chat.css';

function createMockCarousel(questions: IChatQuestionCarousel['questions'], allowSkip: boolean = true): IChatQuestionCarousel {
	return {
		kind: 'questionCarousel',
		questions,
		allowSkip,
	};
}

function createMockContext(): IChatContentPartRenderContext {
	const element = { sessionResource: URI.parse('vscode-chat-session://local/test') } as IChatContentPartRenderContext['element'];
	const context: Partial<IChatContentPartRenderContext> = { element, content: [], contentIndex: 0 };
	return context as IChatContentPartRenderContext;
}

suite('ChatQuestionCarouselPart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let widget: ChatQuestionCarouselPart;
	let submittedAnswers: Map<string, IChatQuestionAnswerValue> | undefined | null = null;
	let submittedByUser: boolean | undefined;
	let codeEditorService: ICodeEditorService;

	/** Returns the answer editors rendered under the given root, in DOM order. */
	function getAnswerEditors(root: HTMLElement = widget.domNode): ICodeEditor[] {
		return codeEditorService.listCodeEditors()
			.filter(editor => root.contains(editor.getDomNode()))
			.sort((a, b) => a.getDomNode()!.compareDocumentPosition(b.getDomNode()!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
	}

	function getAnswerEditor(root: HTMLElement = widget.domNode, index: number = 0): ICodeEditor {
		const editor = getAnswerEditors(root)[index];
		assert.ok(editor, 'answer editor should exist');
		return editor;
	}

	function setAnswer(text: string, root: HTMLElement = widget.domNode, index: number = 0): void {
		getAnswerEditor(root, index).getModel()!.setValue(text);
	}

	function createWidget(
		carousel: IChatQuestionCarousel,
		onSubmit?: () => void,
		container: HTMLElement = mainWindow.document.body,
		configureServices?: (instantiationService: ReturnType<typeof workbenchInstantiationService>) => void,
		optionsOverrides: Partial<IChatQuestionCarouselOptions> = {},
	): ChatQuestionCarouselPart {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IUserInteractionService, new MockUserInteractionService());
		configureServices?.(instantiationService);
		codeEditorService = instantiationService.get(ICodeEditorService);
		const options: IChatQuestionCarouselOptions = {
			...optionsOverrides,
			onSubmit: (answers, byUser) => {
				submittedAnswers = answers;
				submittedByUser = byUser;
				onSubmit?.();
			}
		};
		widget = store.add(instantiationService.createInstance(ChatQuestionCarouselPart, carousel, createMockContext(), options));
		container.appendChild(widget.domNode);
		// Tests can create several widgets, and a widget left in the page shifts the layout of later suites.
		const domNode = widget.domNode;
		store.add(toDisposable(() => domNode.remove()));
		return widget;
	}

	teardown(() => {
		submittedAnswers = null;
		submittedByUser = undefined;
	});

	suite('Basic Rendering', () => {
		test('renders carousel container with proper structure', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			]);
			createWidget(carousel);

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-container'));
			assert.ok(widget.domNode.querySelector('.chat-question-title-row'));
			assert.ok(widget.domNode.querySelector('.chat-question-carousel-content'));
		});

		test('keeps only the title row pinned and renders everything else in one scroll body', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					description: 'Field description',
					detailedMessage: 'Detailed message',
					options: [{ id: 'a', label: 'Option A', value: 'a' }],
				}
			]);
			carousel.message = 'Carousel message';
			createWidget(carousel);

			const body = widget.domNode.querySelectorAll('.chat-question-body-scrollable');
			const isInBody = (selector: string) => body[0].contains(widget.domNode.querySelector(selector));
			assert.deepStrictEqual({
				scrollBodies: body.length,
				titleRowInBody: isInBody('.chat-question-title-row'),
				carouselMessageInBody: isInBody('.chat-question-carousel-message'),
				descriptionInBody: isInBody('.chat-question-description'),
				detailedMessageInBody: isInBody('.chat-question-detailed-message'),
				answersInBody: isInBody('.chat-question-answers'),
			}, {
				scrollBodies: 1,
				titleRowInBody: false,
				carouselMessageInBody: true,
				descriptionInBody: true,
				detailedMessageInBody: true,
				answersInBody: true,
			});
		});

		test('renders question title', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'What is your name?', message: 'What is your name?' }
			]);
			createWidget(carousel);

			const title = widget.domNode.querySelector('.chat-question-title');
			assert.ok(title);
			// Title includes progress prefix like "(1/1) What is your name?"
			assert.ok(title?.textContent?.includes('What is your name?'));
		});

		test('renders question title when message is not provided', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Fallback title text' }
			]);
			createWidget(carousel);

			const title = widget.domNode.querySelector('.chat-question-title');
			assert.ok(title, 'title element should exist when only title is provided');
			// Title should fall back to title property when message is not provided
			assert.ok(title?.textContent?.includes('Fallback title text'));
		});

		test('renders markdown in question message', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'text',
					title: 'Question',
					message: new MarkdownString('Please review **details** in [docs](https://example.com)')
				}
			]);
			createWidget(carousel);

			const message = widget.domNode.querySelector('.chat-question-message');
			assert.ok(message, 'message element should exist');
			assert.ok(message?.querySelector('.rendered-markdown'), 'markdown content should be rendered');
		});

		for (const newline of ['\n', '\r\n']) {
			for (const markdown of [false, true]) {
				test(`preserves ${newline === '\n' ? 'LF' : 'CRLF'} line breaks in ${markdown ? 'markdown' : 'string'} messages`, () => {
					const message = ['Findings:', '\u2022 First finding', '\u2022 Second finding'].join(newline);
					const content = (prefix: string) => markdown ? new MarkdownString(`${prefix}${message}`) : `${prefix}${message}`;
					const carousel = createMockCarousel([{
						id: 'q1',
						type: 'text',
						title: 'Question',
						message: content('Question '),
						detailedMessage: content('Detailed '),
					}]);
					carousel.message = content('Carousel ');
					createWidget(carousel);

					assert.deepStrictEqual(
						['.chat-question-carousel-message', '.chat-question-message', '.chat-question-detailed-message'].map(selector => ({
							breaks: widget.domNode.querySelectorAll(`${selector} br`).length,
							paragraphs: widget.domNode.querySelectorAll(`${selector} p`).length,
						})),
						Array.from({ length: 3 }, () => ({ breaks: 2, paragraphs: 1 })),
					);
				});
			}
		}

		test('preserves markdown lists and code blocks when rendering message line breaks', () => {
			const message = 'First line\nSecond line\n\n- First item\n- Second item\n\n```text\nfirst code line\nsecond code line\n```';
			const codeBlocks: string[] = [];
			const carousel = createMockCarousel([{
				id: 'q1',
				type: 'text',
				title: 'Question',
				message: `Question ${message}`,
				detailedMessage: `Detailed ${message}`,
			}]);
			carousel.message = `Carousel ${message}`;
			createWidget(carousel, undefined, mainWindow.document.body, instantiationService => {
				instantiationService.get(IMarkdownRendererService).setDefaultCodeBlockRenderer({
					renderCodeBlock: async (_language, value) => {
						codeBlocks.push(value);
						return mainWindow.document.createElement('span');
					},
				});
			});

			assert.deepStrictEqual({
				messages: ['.chat-question-carousel-message', '.chat-question-message', '.chat-question-detailed-message'].map(selector => {
					const element = widget.domNode.querySelector(selector)!;
					return {
						breaks: element.querySelectorAll('br').length,
						items: [...element.querySelectorAll('li')].map(item => item.textContent),
					};
				}),
				codeBlocks,
			}, {
				messages: Array.from({ length: 3 }, () => ({
					breaks: 1,
					items: ['First item', 'Second item'],
				})),
				codeBlocks: Array<string>(3).fill('first code line\nsecond code line'),
			});
		});

		test('separates carousel message paragraphs without adding outer or nested paragraph margins', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.setProperty('--vscode-spacing-size80', '8px');
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Question' }]);
			carousel.message = 'First section\n\nSecond section\n\n> First quoted paragraph\n>\n> Second quoted paragraph\n\nFinal section';
			createWidget(carousel, undefined, container);

			const paragraphs = [...widget.domNode.querySelectorAll<HTMLElement>('.chat-question-carousel-message p')];
			assert.deepStrictEqual({
				margins: paragraphs.map(paragraph => {
					const style = getWindow(paragraph).getComputedStyle(paragraph);
					return { top: style.marginTop, bottom: style.marginBottom };
				}),
				paragraphGap: paragraphs[1].getBoundingClientRect().top - paragraphs[0].getBoundingClientRect().bottom,
			}, {
				margins: [
					{ top: '0px', bottom: '8px' },
					{ top: '0px', bottom: '8px' },
					{ top: '0px', bottom: '0px' },
					{ top: '0px', bottom: '0px' },
					{ top: '0px', bottom: '0px' },
				],
				paragraphGap: 8,
			});
		});

		test('separates carousel context from the first question-specific content', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.cssText = 'width: 400px; --vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px; --vscode-strokeThickness: 1px; --vscode-chat-requestBorder: rgb(80, 90, 100);';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));

			const cases: { name: string; fields: Partial<IChatQuestionCarousel['questions'][number]>; selector: string }[] = [
				{ name: 'message', fields: { message: 'What should happen?' }, selector: '.chat-question-message' },
				{ name: 'context', fields: { context: 'Command details' }, selector: '.chat-question-context' },
				{ name: 'description', fields: { description: 'Field details' }, selector: '.chat-question-description' },
				{ name: 'detailed message', fields: { detailedMessage: 'What should happen?' }, selector: '.chat-question-detailed-message' },
				{ name: 'note', fields: { note: { text: 'A note' } }, selector: '.chat-question-note' },
				{ name: 'answers', fields: {}, selector: '.chat-question-answers' },
			];
			const rendered = cases.map(({ name, fields, selector }) => {
				const carousel = createMockCarousel([{ id: name, type: 'text', title: 'Question', ...fields }]);
				carousel.message = 'Supporting context';
				createWidget(carousel, undefined, container);
				const context = widget.domNode.querySelector<HTMLElement>('.chat-question-carousel-message')!;
				const contextText = context.querySelector<HTMLElement>('.rendered-markdown')!;
				const section = widget.domNode.querySelector<HTMLElement>(selector)!;
				const style = getWindow(section).getComputedStyle(section);
				const sectionBounds = section.getBoundingClientRect();
				const contextBounds = contextText.getBoundingClientRect();
				return {
					name,
					followsContext: section.previousElementSibling === context,
					border: style.borderTop,
					gap: sectionBounds.top - context.getBoundingClientRect().bottom,
					paddingTop: style.paddingTop,
					aligned: sectionBounds.left === contextBounds.left && sectionBounds.right === contextBounds.right,
				};
			});
			assert.deepStrictEqual(rendered, cases.map(({ name }) => ({
				name,
				followsContext: true,
				border: '1px solid rgb(80, 90, 100)',
				gap: 12,
				paddingTop: '12px',
				aligned: true,
			})));
		});

		test('omits the context divider when the carousel message is absent or blank', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.cssText = '--vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px; --vscode-strokeThickness: 1px; --vscode-chat-requestBorder: rgb(80, 90, 100);';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));

			const rendered = [undefined, '', ' \n ', new MarkdownString(' \n ')].map(message => {
				const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Question', detailedMessage: 'What should happen?' }]);
				carousel.message = message;
				createWidget(carousel, undefined, container);
				const question = widget.domNode.querySelector<HTMLElement>('.chat-question-detailed-message')!;
				return {
					context: !!widget.domNode.querySelector('.chat-question-carousel-message'),
					border: getWindow(question).getComputedStyle(question).borderTopWidth,
				};
			});
			assert.deepStrictEqual(rendered, Array.from({ length: 4 }, () => ({ context: false, border: '0px' })));
		});

		test('updates the context divider when navigating between questions', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.cssText = '--vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px; --vscode-strokeThickness: 1px; --vscode-chat-requestBorder: rgb(80, 90, 100);';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'First question', detailedMessage: 'First details' },
				{ id: 'q2', type: 'text', title: 'Second question', detailedMessage: 'Second details' },
			]);
			carousel.message = 'Supporting context';
			createWidget(carousel, undefined, container);

			const state = () => {
				const question = widget.domNode.querySelector<HTMLElement>('.chat-question-detailed-message')!;
				return {
					context: !!widget.domNode.querySelector('.chat-question-carousel-message'),
					border: getWindow(question).getComputedStyle(question).borderTopWidth,
				};
			};
			const first = state();
			widget.navigateToNextQuestion();
			const second = state();
			widget.navigateToPreviousQuestion();
			const restored = state();
			assert.deepStrictEqual({ first, second, restored }, {
				first: { context: true, border: '1px' },
				second: { context: false, border: '0px' },
				restored: { context: true, border: '1px' },
			});
		});

		for (const { theme, placement } of ['vs', 'vs-dark', 'hc-black', 'hc-light'].flatMap(theme => ['input', 'transcript'].map(placement => ({ theme, placement })))) {
			test(`renders question markdown like transcript text in ${theme} ${placement}`, () => {
				const root = mainWindow.document.createElement('div');
				root.className = `monaco-workbench ${theme}`;
				root.style.cssText = 'font-size: 16px; color: var(--vscode-foreground); --vscode-foreground: rgb(10, 20, 30); --vscode-descriptionForeground: rgb(100, 110, 120); --vscode-chat-requestBorder: rgb(80, 90, 100); --vscode-strokeThickness: 1px; --vscode-spacing-size80: 8px; --vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px; --vscode-cornerRadius-medium: 4px;';
				const container = mainWindow.document.createElement('div');
				container.className = 'interactive-session';
				root.appendChild(container);
				mainWindow.document.body.appendChild(root);
				store.add(toDisposable(() => root.remove()));

				const message = 'First paragraph\n\nSecond paragraph\n\n| Name | Value |\n| --- | --- |\n| One | Two |\n| Three | Four |\n\nLast paragraph';
				const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Question', message, detailedMessage: `Details\n\n${message}` }]);
				carousel.message = message;
				const carouselContainer = mainWindow.document.createElement('div');
				if (placement === 'transcript') {
					const item = mainWindow.document.createElement('div');
					item.className = 'interactive-item-container';
					carouselContainer.className = 'value';
					item.appendChild(carouselContainer);
					container.appendChild(item);
				} else {
					container.appendChild(carouselContainer);
				}
				createWidget(carousel, undefined, carouselContainer);

				const transcript = mainWindow.document.createElement('div');
				transcript.className = 'interactive-item-container';
				const value = mainWindow.document.createElement('div');
				value.className = 'value';
				value.appendChild(widget.domNode.querySelector('.chat-question-carousel-message .rendered-markdown')!.cloneNode(true));
				transcript.appendChild(value);
				container.appendChild(transcript);

				const inspect = (markdown: Element) => {
					const style = getWindow(markdown).getComputedStyle(markdown);
					const table = getWindow(markdown).getComputedStyle(markdown.querySelector('table')!);
					const header = getWindow(markdown).getComputedStyle(markdown.querySelector('th')!);
					const cell = getWindow(markdown).getComputedStyle(markdown.querySelector('td')!);
					return {
						color: style.color,
						fontSize: style.fontSize,
						lineHeight: style.lineHeight,
						tableBorder: table.borderTop,
						headerBorder: header.borderBottom,
						cellBorder: cell.borderRight,
						cellPadding: cell.padding,
					};
				};
				const expected = inspect(value.querySelector('.rendered-markdown')!);
				assert.deepStrictEqual(
					['.chat-question-carousel-message', '.chat-question-message', '.chat-question-detailed-message'].map(selector => inspect(widget.domNode.querySelector(`${selector} .rendered-markdown`)!)),
					[expected, expected, expected],
				);
				assert.deepStrictEqual({
					color: expected.color,
					fontSize: expected.fontSize,
					tableBorder: expected.tableBorder,
					headerBorder: expected.headerBorder,
					cellBorder: expected.cellBorder,
				}, {
					color: 'rgb(10, 20, 30)',
					fontSize: '16px',
					tableBorder: '1px solid rgb(80, 90, 100)',
					headerBorder: '1px solid rgb(80, 90, 100)',
					cellBorder: '1px solid rgb(80, 90, 100)',
				});
				const question = widget.domNode.querySelector<HTMLElement>('.chat-question-message')!;
				const detail = widget.domNode.querySelector<HTMLElement>('.chat-question-detailed-message')!;
				assert.deepStrictEqual({
					questionBorder: getWindow(question).getComputedStyle(question).borderTop,
					detailBorder: getWindow(detail).getComputedStyle(detail).borderTopWidth,
				}, {
					questionBorder: '1px solid rgb(80, 90, 100)',
					detailBorder: '0px',
				});
			});
		}

		test('keeps wide question tables horizontally scrollable', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.width = '200px';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			const columns = Array<string>(30).fill('Column');
			const row = `| ${columns.join(' | ')} |`;
			const separator = `| ${columns.map(() => '---').join(' | ')} |`;
			const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Question', message: `${row}\n${separator}\n${row}` }]);
			createWidget(carousel, undefined, container);

			const table = widget.domNode.querySelector<HTMLElement>('.chat-question-message .rendered-markdown-table-scroll-wrapper table')!;
			const scrollContainer = table.parentElement!;
			scrollContainer.scrollLeft = 50;
			assert.deepStrictEqual({
				hasOverflow: scrollContainer.scrollWidth > scrollContainer.clientWidth,
				scrolled: scrollContainer.scrollLeft > 0,
			}, { hasOverflow: true, scrolled: true });
		});

		for (const { name, question, expectedDetail } of [
			{ name: 'duplicate title', question: { title: 'Accent color', detailedMessage: 'Accent color' }, expectedDetail: undefined },
			{ name: 'duplicate message', question: { title: 'Layout', message: 'Layout choice', detailedMessage: 'Layout choice' }, expectedDetail: undefined },
			{ name: 'duplicate markdown with surrounding whitespace', question: { title: 'Layout', message: new MarkdownString('Layout choice'), detailedMessage: new MarkdownString('  Layout choice\n') }, expectedDetail: undefined },
			{ name: 'duplicate required heading', question: { title: 'Accent color', required: true, detailedMessage: 'Accent color' }, expectedDetail: undefined },
			{ name: 'different explanation', question: { title: 'Accent color', detailedMessage: 'Choose the accent used by buttons.' }, expectedDetail: 'Choose the accent used by buttons.' },
			{ name: 'duplicate title with a different message', question: { title: 'Accent color', message: 'Choose a color', detailedMessage: 'Accent color' }, expectedDetail: undefined },
			{ name: 'different from title and message', question: { title: 'Accent color', message: 'Choose a color', detailedMessage: 'Choose the accent used by buttons.' }, expectedDetail: 'Choose the accent used by buttons.' },
			{ name: 'distinct links with identical labels', question: { title: 'Docs', message: new MarkdownString('[Docs](https://example.com/question)'), detailedMessage: new MarkdownString('[Docs](https://example.com/details)') }, expectedDetail: 'Docs' },
		]) {
			test(`question details: ${name}`, () => {
				createWidget(createMockCarousel([{ id: 'q1', type: 'text', ...question }]));
				assert.deepStrictEqual({
					headings: widget.domNode.querySelectorAll('.chat-question-title').length,
					detail: widget.domNode.querySelector('.chat-question-detailed-message')?.textContent?.trim(),
					inputs: widget.domNode.querySelectorAll('.chat-question-input-container .chat-question-answer-editor').length,
				}, { headings: 1, detail: expectedDetail, inputs: 1 });
			});
		}

		test('pins only the short title and scrolls the full message in the body', () => {
			createWidget(createMockCarousel([{ id: 'q1', type: 'text', title: 'Region', message: 'Which region should this deploy to?' }]));
			const body = widget.domNode.querySelector('.chat-question-body-scrollable')!;
			const message = widget.domNode.querySelector('.chat-question-message');
			assert.deepStrictEqual({
				title: widget.domNode.querySelector('.chat-question-title')?.textContent?.trim(),
				message: message?.textContent?.trim(),
				messageInBody: body.contains(message),
				ariaLabel: widget.domNode.getAttribute('aria-label'),
			}, {
				title: 'Region',
				message: 'Which region should this deploy to?',
				messageInBody: true,
				ariaLabel: 'Chat question: Which region should this deploy to?',
			});
		});

		test('renders titles that start with list markers as inline text', () => {
			const titles = ['6. Timeframe', '- Option', '# Heading'];
			const rendered = titles.map(title => {
				createWidget(createMockCarousel([{ id: 'q1', type: 'text', title }]));
				const element = widget.domNode.querySelector('.chat-question-title .rendered-markdown')!;
				return { blocks: element.querySelectorAll('ol, ul, h1').length, text: element.textContent?.trim() };
			});
			assert.deepStrictEqual(rendered, titles.map(text => ({ blocks: 0, text })));
		});

		test('uses workbench hovers for markdown links', () => {
			const carousel = createMockCarousel([{
				id: 'q1',
				type: 'text',
				title: 'Question',
				message: new MarkdownString('[Question docs](https://example.com/question)'),
				detailedMessage: new MarkdownString('[Detailed docs](https://example.com/detailed)')
			}]);
			carousel.message = new MarkdownString('[Carousel docs](https://example.com/carousel)');
			const hoverContents: Parameters<IHoverService['setupManagedHover']>[2][] = [];

			createWidget(carousel, undefined, mainWindow.document.body, instantiationService => {
				instantiationService.stub(IHoverService, {
					...NullHoverService,
					setupManagedHover: (...args: Parameters<IHoverService['setupManagedHover']>) => {
						hoverContents.push(args[2]);
						return NullHoverService.setupManagedHover(...args);
					}
				});
			});

			assert.deepStrictEqual({
				nativeTitles: Array.from(widget.domNode.querySelectorAll<HTMLAnchorElement>('.rendered-markdown a'), link => link.title),
				hoverContents,
			}, {
				nativeTitles: ['', '', ''],
				hoverContents: [
					'https://example.com/carousel',
					'https://example.com/question',
					'https://example.com/detailed',
				],
			});
		});

		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			for (const underlineLinks of [false, true]) {
				test(`preserves carousel markdown link underlines in ${theme} with underline links ${underlineLinks}`, () => {
					const root = mainWindow.document.createElement('div');
					store.add(toDisposable(() => root.remove()));
					root.className = `monaco-workbench ${theme}${underlineLinks ? ' underline-links' : ''}`;
					const container = mainWindow.document.createElement('div');
					container.className = 'interactive-session';
					root.appendChild(container);
					mainWindow.document.body.appendChild(root);

					const markdown = new MarkdownString([
						'[Plain](https://example.com/plain)',
						'',
						'**[Bold](https://example.com/bold)** and *[Italic](https://example.com/italic)*',
						'',
						'## [Heading](https://example.com/heading)',
						'',
						'- [List](https://example.com/list)',
					].join('\n'));
					const carousel = createMockCarousel([{
						id: 'q1',
						type: 'text',
						title: 'Question',
						message: markdown,
						detailedMessage: new MarkdownString(`Additional details\n\n${markdown.value}`),
					}]);
					carousel.message = markdown;
					createWidget(carousel, undefined, container);

					const linkDecorations = (selector: string) => [...widget.domNode.querySelectorAll(`${selector} a`)]
						.map(link => getWindow(link).getComputedStyle(link).textDecorationLine);
					const highContrast = theme === 'hc-black' || theme === 'hc-light';
					const expected = [
						highContrast || underlineLinks ? 'underline' : 'none',
						...Array<string>(4).fill(highContrast ? 'underline' : 'none'),
					];
					assert.deepStrictEqual({
						message: linkDecorations('.chat-question-carousel-message'),
						question: linkDecorations('.chat-question-message'),
						details: linkDecorations('.chat-question-detailed-message'),
					}, {
						message: expected,
						question: expected,
						details: expected,
					});
				});
			}
		}

		test('sanitizes agent-provided markdown', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'text',
					title: 'Question',
					message: new MarkdownString('![remote](https://example.com/question.png)'),
					detailedMessage: new MarkdownString('![remote](https://example.com/details.png)')
				}
			]);
			carousel.message = new MarkdownString('![remote](https://example.com/carousel.png)');
			createWidget(carousel);

			assert.deepStrictEqual({
				carouselMessageImages: widget.domNode.querySelectorAll('.chat-question-carousel-message img').length,
				questionMessageImages: widget.domNode.querySelectorAll('.chat-question-message img').length,
				detailedMessageImages: widget.domNode.querySelectorAll('.chat-question-detailed-message img').length,
			}, {
				carouselMessageImages: 0,
				questionMessageImages: 0,
				detailedMessageImages: 0,
			});
		});

		test('renders plain string question message as text', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'text',
					title: 'Question',
					message: 'Please review **details** in [docs](https://example.com)'
				}
			]);
			createWidget(carousel);

			const message = widget.domNode.querySelector('.chat-question-message');
			assert.ok(message, 'message element should exist');
			assert.ok(message?.textContent?.includes('details'), 'content should be rendered');
		});

		test('option labels inherit the selected row foreground', () => {
			const root = mainWindow.document.createElement('div');
			store.add(toDisposable(() => root.remove()));
			root.className = 'monaco-workbench vs';
			root.style.setProperty('--vscode-foreground', '#3B3B3B');
			root.style.setProperty('--vscode-list-activeSelectionForeground', '#FFFFFF');
			root.style.setProperty('--vscode-list-inactiveSelectionBackground', '#E4E6F1');
			root.style.setProperty('--vscode-list-hoverBackground', '#F2F2F2');

			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			root.appendChild(container);
			mainWindow.document.body.appendChild(root);

			const carousel = createMockCarousel([{
				id: 'q1',
				type: 'singleSelect',
				title: 'Choose one',
				defaultValue: 'a',
				options: [{ id: 'a', label: 'Option A - Recommended', value: 'a' }]
			}]);
			createWidget(carousel, undefined, container);

			const item = widget.domNode.querySelector('.chat-question-list-item') as HTMLElement;
			const label = item.querySelector('.chat-question-list-label') as HTMLElement;
			const title = item.querySelector('.chat-question-list-label-title') as HTMLElement;
			const getForegrounds = () => ({
				item: getWindow(item).getComputedStyle(item).color,
				label: getWindow(label).getComputedStyle(label).color,
				title: getWindow(title).getComputedStyle(title).color,
			});

			const inactive = getForegrounds();
			item.style.color = 'var(--vscode-list-activeSelectionForeground)';
			const active = getForegrounds();

			assert.deepStrictEqual({ inactive, active }, {
				inactive: {
					item: 'rgb(59, 59, 59)',
					label: 'rgb(59, 59, 59)',
					title: 'rgb(59, 59, 59)',
				},
				active: {
					item: 'rgb(255, 255, 255)',
					label: 'rgb(255, 255, 255)',
					title: 'rgb(255, 255, 255)',
				},
			});
		});

		test('renders progress indicator correctly', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1', message: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2', message: 'Question 2' },
				{ id: 'q3', type: 'text', title: 'Question 3', message: 'Question 3' }
			]);
			createWidget(carousel);

			// Progress is shown in the step indicator in the footer as "1/3"
			const stepIndicator = widget.domNode.querySelector('.chat-question-step-indicator');
			assert.strictEqual(stepIndicator?.textContent, '1/3');
		});

		test('renders close button in title row for multi-question carousels', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);
			createWidget(carousel);

			const titleRow = widget.domNode.querySelector('.chat-question-title-row');
			assert.ok(titleRow, 'title row should exist');

			const closeContainer = titleRow?.querySelector('.chat-question-close-container');
			assert.ok(closeContainer, 'close button container should be rendered in the title row');

			const directChildCloseContainer = widget.domNode.querySelector(':scope > .chat-question-close-container');
			assert.strictEqual(directChildCloseContainer, null, 'close button container should not be positioned as a direct child of the carousel container');
		});

		test('uses a caller-provided dismiss label', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);
			createWidget(carousel, undefined, mainWindow.document.body, undefined, { dismissLabel: 'Dismiss Survey' });

			assert.strictEqual(widget.domNode.querySelector('.chat-question-close')?.getAttribute('aria-label'), 'Dismiss Survey');
		});

		test('renders collapse button in title row even when skip is disabled', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], false);
			createWidget(carousel);

			const titleRow = widget.domNode.querySelector('.chat-question-title-row');
			assert.ok(titleRow, 'title row should exist');

			const collapseButton = titleRow?.querySelector('.chat-question-collapse-toggle');
			assert.ok(collapseButton, 'collapse button should be rendered even when skip is disabled');
		});

		test('renders the close button last in the header', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);
			createWidget(carousel);

			const actionsContainer = widget.domNode.querySelector('.chat-question-header-actions');
			assert.ok(actionsContainer, 'actions container should exist');
			if (!actionsContainer) {
				return;
			}

			const actionButtons = Array.from(actionsContainer.querySelectorAll('.monaco-button'));
			const closeIndex = actionButtons.findIndex(button => button.classList.contains('chat-question-close'));
			const collapseIndex = actionButtons.findIndex(button => button.classList.contains('chat-question-collapse-toggle'));

			assert.ok(collapseIndex >= 0, 'collapse button should exist');
			assert.strictEqual(closeIndex, actionButtons.length - 1, 'close button should come last, as on every pending request card');
		});

		test('toggles collapsed state and updates aria-expanded', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);
			createWidget(carousel);

			const collapseButton = widget.domNode.querySelector('.chat-question-collapse-toggle') as HTMLElement;
			assert.ok(collapseButton, 'collapse button should exist');
			assert.strictEqual(collapseButton.getAttribute('aria-expanded'), 'true');

			collapseButton.click();
			assert.ok(widget.domNode.classList.contains('chat-question-carousel-collapsed'), 'widget should enter collapsed state');
			assert.strictEqual(collapseButton.getAttribute('aria-expanded'), 'false');
			const collapsedSummary = widget.domNode.querySelector('.chat-question-collapsed-summary');
			assert.strictEqual(collapsedSummary, null, 'collapsed mode should not render an additional summary section');

			const titleRow = widget.domNode.querySelector('.chat-question-title-row');
			assert.ok(titleRow, 'header should remain visible when collapsed');

			const bodyScrollable = widget.domNode.querySelector('.chat-question-body-scrollable');
			assert.ok(bodyScrollable, 'body section exists in DOM but is hidden while collapsed');

			collapseButton.click();
			assert.ok(!widget.domNode.classList.contains('chat-question-carousel-collapsed'), 'widget should exit collapsed state');
			assert.strictEqual(collapseButton.getAttribute('aria-expanded'), 'true');
		});

		test('restores draft collapsed state from carousel data', () => {
			const carousel = new ChatQuestionCarouselData([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);
			carousel.draftCollapsed = true;
			createWidget(carousel);

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-collapsed'), 'widget should restore collapsed draft state');
			const collapseButton = widget.domNode.querySelector('.chat-question-collapse-toggle');
			assert.strictEqual(collapseButton?.getAttribute('aria-expanded'), 'false');
		});

		test('maximize button toggles the maximized state and Escape restores size', () => {
			createWidget(createMockCarousel([{ id: 'q1', type: 'text', title: 'Question 1' }]));

			const maximizeButton = widget.domNode.querySelector<HTMLElement>('.chat-question-maximize-toggle')!;
			const getState = () => ({
				maximized: widget.domNode.classList.contains('chat-question-carousel-maximized'),
				expanded: maximizeButton.getAttribute('aria-expanded'),
				label: maximizeButton.getAttribute('aria-label'),
			});
			const initial = getState();

			maximizeButton.click();
			const maximized = getState();

			widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));

			assert.deepStrictEqual({ initial, maximized, restored: getState(), submittedAnswers }, {
				initial: { maximized: false, expanded: 'false', label: 'Maximize' },
				maximized: { maximized: true, expanded: 'true', label: 'Restore Size' },
				restored: { maximized: false, expanded: 'false', label: 'Maximize' },
				submittedAnswers: null,
			});
		});
	});

	suite('Layout', () => {
		const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		const settleLayout = async () => {
			await nextFrame();
			await nextFrame();
			await nextFrame();
		};
		const maxHeight = () => Math.min(420, mainWindow.innerHeight * 0.45);

		function createLayoutWidget(carousel: IChatQuestionCarousel, motionReduced = true, shouldAutoFocus?: boolean): void {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.width = '400px';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			createWidget(carousel, undefined, container, instantiationService => {
				instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
					override isMotionReduced(): boolean { return motionReduced; }
				});
			}, { shouldAutoFocus });
		}

		test('reveals offscreen handoff options selected with arrows and digits', async () => {
			createLayoutWidget(createMockCarousel([{
				id: 'handoff',
				type: 'singleSelect',
				title: 'Hand Off',
				allowFreeformInput: false,
				submitOnOptionSelection: false,
				options: Array.from({ length: 5 }, (_, index) => ({
					id: String(index),
					label: `Option ${index + 1}`,
					value: String(index),
					description: 'Review the plan before continuing with the next step. '.repeat(12),
				})),
			}]), true, false);
			await settleLayout();

			const body = widget.domNode.querySelector('.chat-question-body-scrollable')!;
			const list = widget.domNode.querySelector('.chat-question-list')!;
			const options = list.querySelectorAll('.chat-question-list-item');
			const visible = (option: Element) => {
				const viewport = body.getBoundingClientRect();
				const row = option.getBoundingClientRect();
				return row.top >= viewport.top - 1 && row.top < viewport.bottom;
			};
			const press = (key: string, keyCode: number) => list.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));

			const initiallyVisible = visible(options[4]);
			press('5', 53);
			const digitRevealed = visible(options[4]);
			press('ArrowUp', 38);
			assert.deepStrictEqual({
				initiallyVisible,
				digitRevealed,
				arrowRevealed: visible(options[3]),
				activeOption: list.getAttribute('aria-activedescendant'),
				submittedAnswers,
			}, {
				initiallyVisible: false,
				digitRevealed: true,
				arrowRevealed: true,
				activeOption: options[3].id,
				submittedAnswers: null,
			});
		});

		test('aligns the title with header actions across resizing and acknowledgement', () => {
			const container = mainWindow.document.createElement('div');
			container.className = 'interactive-session';
			container.style.cssText = 'width: 400px; --vscode-fontSize-heading3: 13px; --vscode-fontWeight-semiBold: 600; --vscode-spacing-size40: 4px; --vscode-spacing-size80: 8px; --vscode-spacing-size100: 10px; --vscode-spacing-size120: 12px; --vscode-spacing-size160: 16px; --vscode-strokeThickness: 1px; --vscode-chat-requestBorder: #888;';
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => container.remove()));
			createWidget(createMockCarousel([{ id: 'q1', type: 'text', title: 'Verification option' }]), undefined, container, undefined, {
				submissionAcknowledgement: {
					message: 'Thank you',
					dismissLabel: 'Dismiss',
					onDidDismiss: () => { },
				},
			});

			const layout = () => {
				const title = widget.domNode.querySelector<HTMLElement>('.chat-question-title')!;
				const actions = widget.domNode.querySelector<HTMLElement>('.chat-question-header-actions')!;
				const titleBounds = title.getBoundingClientRect();
				const actionBounds = actions.getBoundingClientRect();
				const iconBounds = widget.domNode.querySelector('.chat-card-title-icon')?.getBoundingClientRect();
				const lineHeight = parseFloat(getWindow(title).getComputedStyle(title).lineHeight);
				const firstLineCenter = titleBounds.top + lineHeight / 2;
				const centeredOnFirstLine = (bounds: DOMRect) => Math.abs(bounds.top + bounds.height / 2 - firstLineCenter) < 0.5;
				return {
					wrapped: titleBounds.height > lineHeight + 0.5,
					actionsAligned: centeredOnFirstLine(actionBounds),
					iconAligned: iconBounds && centeredOnFirstLine(iconBounds),
				};
			};

			const wide = layout();
			container.style.width = '140px';
			const narrow = layout();
			container.style.width = '400px';
			const restored = layout();
			widget.skip();
			const acknowledgement = layout();

			const singleLine = { wrapped: false, actionsAligned: true, iconAligned: true };
			assert.deepStrictEqual({ wide, narrow, restored, acknowledgement }, {
				wide: singleLine,
				narrow: { ...singleLine, wrapped: true },
				restored: singleLine,
				acknowledgement: { ...singleLine, iconAligned: undefined },
			});
		});

		for (const longContent of ['carousel message', 'question message', 'detailed message', 'description']) {
			test(`scrolls a long ${longContent} in the single body below the pinned title`, async () => {
				const longText = 'Review the deployment requirements before choosing an option. '.repeat(80);
				const carousel = createMockCarousel([{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose a deployment strategy',
					message: longContent === 'question message' ? longText : undefined,
					detailedMessage: longContent === 'detailed message' ? longText : undefined,
					description: longContent === 'description' ? longText : undefined,
					options: Array.from({ length: 20 }, (_, index) => ({
						id: `option-${index}`,
						label: `Deployment option ${index}`,
						value: `option-${index}`,
					})),
				}, {
					id: 'q2',
					type: 'text',
					title: 'Reviewer',
				}]);
				carousel.message = longContent === 'carousel message' ? longText : undefined;
				createLayoutWidget(carousel);
				await settleLayout();

				const getLayout = () => {
					const titleRow = widget.domNode.querySelector<HTMLElement>('.chat-question-title-row')!;
					const bodyNode = widget.domNode.querySelector<HTMLElement>('.chat-question-body-scrollable')!;
					const body = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container')!;
					const footer = widget.domNode.querySelector<HTMLElement>('.chat-question-footer-row')!;
					const maximizeButton = widget.domNode.querySelector<HTMLElement>('.chat-question-maximize-toggle')!;
					return {
						titleVisible: titleRow.getBoundingClientRect().bottom <= bodyNode.getBoundingClientRect().top,
						bodyScrolls: body.scrollHeight > body.clientHeight,
						bodyKeyboardFocusable: bodyNode.tabIndex === 0,
						maximizeVisible: maximizeButton.style.display !== 'none',
						footerVisible: footer.getBoundingClientRect().bottom <= widget.domNode.getBoundingClientRect().bottom,
						withinMaxHeight: widget.domNode.clientHeight <= Math.ceil(maxHeight()),
					};
				};
				const initialLayout = getLayout();

				widget.navigateToNextQuestion();
				await settleLayout();
				const shortLayout = getLayout();

				assert.deepStrictEqual({ initialLayout, shortLayout }, {
					initialLayout: {
						titleVisible: true,
						bodyScrolls: true,
						bodyKeyboardFocusable: true,
						maximizeVisible: true,
						footerVisible: true,
						withinMaxHeight: true,
					},
					shortLayout: {
						titleVisible: true,
						bodyScrolls: false,
						bodyKeyboardFocusable: false,
						maximizeVisible: false,
						footerVisible: true,
						withinMaxHeight: true,
					},
				});
			});
		}

		for (const placement of ['carousel message', 'question message', 'detailed message']) {
			test(`allows horizontal wheel scrolling of wide tables in the ${placement}`, async () => {
				const columns = Array<string>(30).fill('Column');
				const row = `| ${columns.join(' | ')} |`;
				const separator = `| ${columns.map(() => '---').join(' | ')} |`;
				const message = `${row}\n${separator}\n${row}\n\n${'Details. '.repeat(400)}`;
				const carousel = createMockCarousel([{
					id: 'q1',
					type: 'singleSelect',
					title: 'Question',
					message: placement === 'question message' ? message : undefined,
					detailedMessage: placement === 'detailed message' ? message : undefined,
					options: [{ id: 'a', label: 'Option A', value: 'a' }],
				}, {
					id: 'q2',
					type: 'singleSelect',
					title: 'Another question',
					message: 'Details. '.repeat(400),
					options: [{ id: 'b', label: 'Option B', value: 'b' }],
				}]);
				carousel.message = placement === 'carousel message' ? message : undefined;
				createLayoutWidget(carousel, true, false);
				await settleLayout();

				const markdown = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container .rendered-markdown')!;
				const table = markdown.querySelector('table')!;
				const tableContainer = table.parentElement!;
				const body = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container')!;
				const bodyNode = widget.domNode.querySelector<HTMLElement>('.chat-question-body-scrollable')!;
				bodyNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', keyCode: 36, bubbles: true, cancelable: true }));
				const wheel = (target: HTMLElement, options: WheelEventInit) => {
					const event = new WheelEvent('wheel', { ...options, bubbles: true, cancelable: true });
					Object.defineProperties(event, {
						wheelDeltaX: { value: -(options.deltaX ?? 0) },
						wheelDeltaY: { value: -(options.deltaY ?? 0) },
					});
					target.dispatchEvent(event);
					return event.defaultPrevented;
				};
				const initialScrollTop = body.scrollTop;
				const horizontalPrevented = wheel(table, { deltaX: 100 });
				const horizontalScrollLeft = tableContainer.scrollLeft;
				const shiftedPrevented = wheel(table, isMacintosh ? { deltaX: 100, shiftKey: true } : { deltaY: 100, shiftKey: true });
				const shiftedScrollLeft = tableContainer.scrollLeft;
				const verticalPrevented = wheel(table, { deltaY: 100 });
				const bodyScrolled = body.scrollTop > initialScrollTop;
				const tableOverflows = tableContainer.scrollWidth > tableContainer.clientWidth;
				const bodyOverflows = body.scrollHeight > body.clientHeight;

				widget.navigateToNextQuestion();
				await settleLayout();
				const narrowMarkdown = widget.domNode.querySelector<HTMLElement>('.chat-question-message .rendered-markdown')!;
				const narrowBody = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container')!;

				assert.deepStrictEqual({
					tableOverflows,
					bodyOverflows,
					horizontalPrevented,
					horizontalScrolled: horizontalScrollLeft > 0,
					shiftedPrevented,
					shiftedScrolled: shiftedScrollLeft > horizontalScrollLeft,
					verticalPrevented,
					bodyScrolled,
					narrowOverflows: narrowMarkdown.scrollWidth > narrowMarkdown.clientWidth,
					narrowBodyOverflows: narrowBody.scrollHeight > narrowBody.clientHeight,
					narrowHorizontalPrevented: wheel(narrowMarkdown, { deltaX: 100 }),
				}, {
					tableOverflows: true,
					bodyOverflows: true,
					horizontalPrevented: true,
					horizontalScrolled: true,
					shiftedPrevented: true,
					shiftedScrolled: true,
					verticalPrevented: true,
					bodyScrolled: true,
					narrowOverflows: false,
					narrowBodyOverflows: true,
					narrowHorizontalPrevented: true,
				});
			});
		}

		for (const placement of ['carousel message', 'question message', 'detailed message']) {
			test(`makes overflowing tables keyboard accessible in the ${placement}`, async () => {
				const columns = Array<string>(12).fill('Column');
				const row = `| ${columns.join(' | ')} |`;
				const separator = `| ${columns.map(() => '---').join(' | ')} |`;
				const linkedRow = `| ${columns.slice(0, -1).join(' | ')} | [Details](https://code.visualstudio.com) |`;
				const message = `${row}\n${separator}\n${row}\n\n| Link |\n| --- |\n| [Details](https://code.visualstudio.com) |\n\n${row}\n${separator}\n${linkedRow}`;
				const carousel = createMockCarousel([{
					id: 'q1',
					type: 'text',
					title: 'Question',
					message: placement === 'question message' ? message : undefined,
					detailedMessage: placement === 'detailed message' ? message : undefined,
				}]);
				carousel.message = placement === 'carousel message' ? message : undefined;

				const container = mainWindow.document.createElement('div');
				container.className = 'monaco-workbench interactive-session';
				container.style.cssText = 'width: 400px; --vscode-focusBorder: rgb(80, 90, 100);';
				mainWindow.document.body.appendChild(container);
				store.add(toDisposable(() => container.remove()));
				createWidget(carousel, undefined, container, undefined, { shouldAutoFocus: false });
				await settleLayout();

				const [wide, narrow, linkedWide] = widget.domNode.querySelectorAll<HTMLElement>('.rendered-markdown-table-scroll-wrapper');
				const table = wide.querySelector('table')!;
				const tableContainer = table.parentElement!;
				const linkedTableContainer = linkedWide.querySelector('table')!.parentElement!;
				const state = (wrapper: HTMLElement) => ({
					tabIndex: wrapper.tabIndex,
					role: wrapper.getAttribute('role'),
					label: wrapper.getAttribute('aria-label'),
				});
				const initial = { wide: state(wide), narrow: state(narrow), linkedWide: state(linkedWide), wideHasLinks: !!table.querySelector('a') };

				wide.focus();
				const focusStyle = getWindow(wide).getComputedStyle(wide);
				const canAssertFocusStyles = mainWindow.document.hasFocus();
				const focus = {
					active: mainWindow.document.activeElement === wide,
					...(canAssertFocusStyles ? {
						outlineStyle: focusStyle.outlineStyle,
						outlineWidth: focusStyle.outlineWidth,
						outlineColor: focusStyle.outlineColor,
					} : {}),
				};
				const press = (target: HTMLElement, key: string, keyCode: number, options: KeyboardEventInit = {}) => {
					const event = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true, ...options });
					target.dispatchEvent(event);
					return event.defaultPrevented;
				};
				const rightPrevented = press(wide, 'ArrowRight', 39);
				const afterRight = tableContainer.scrollLeft;
				const modifiedPrevented = [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]
					.map(options => press(wide, 'ArrowRight', 39, options));
				const afterModified = tableContainer.scrollLeft;
				const endPrevented = press(wide, 'End', 35);
				const afterEnd = tableContainer.scrollLeft;
				const leftPrevented = press(wide, 'ArrowLeft', 37);
				const afterLeft = tableContainer.scrollLeft;
				const homePrevented = press(wide, 'Home', 36);
				const afterHome = tableContainer.scrollLeft;
				const linkPrevented = press(linkedWide.querySelector('a')!, 'ArrowRight', 39);
				const linkScrollLeft = linkedTableContainer.scrollLeft;
				linkedWide.querySelector('a')!.focus();
				await settleLayout();
				const revealedLinkScrollLeft = linkedTableContainer.scrollLeft;
				const wheel = new WheelEvent('wheel', { deltaX: -100, bubbles: true, cancelable: true });
				Object.defineProperties(wheel, { wheelDeltaX: { value: 100 }, wheelDeltaY: { value: 0 } });
				linkedWide.querySelector('table')!.dispatchEvent(wheel);
				const afterLinkWheel = linkedTableContainer.scrollLeft;
				linkedTableContainer.scrollLeft = revealedLinkScrollLeft - 20;
				const beforeLinkLeft = linkedTableContainer.scrollLeft;
				linkedWide.focus();
				const leftAfterLinkPrevented = press(linkedWide, 'ArrowLeft', 37);
				const afterLinkLeft = linkedTableContainer.scrollLeft;

				container.style.width = '900px';
				await settleLayout();
				const expanded = state(wide);
				container.style.width = '400px';
				await settleLayout();
				const restored = state(wide);

				const accessible = { tabIndex: 0, role: 'region', label: 'Scrollable question table' };
				const notScrollable = { tabIndex: -1, role: 'presentation', label: null };
				assert.deepStrictEqual({
					initial, focus, rightPrevented, movedRight: afterRight > 0, modifiedPrevented, modifiedMoved: afterModified !== afterRight,
					endPrevented, reachedEnd: afterEnd >= tableContainer.scrollWidth - tableContainer.clientWidth - 1,
					leftPrevented, movedLeft: afterLeft < afterEnd, homePrevented, afterHome, linkPrevented, linkScrollLeft,
					revealedLink: revealedLinkScrollLeft > 0, scrolledWheelAfterLink: afterLinkWheel < revealedLinkScrollLeft,
					leftAfterLinkPrevented, movedLeftAfterLink: afterLinkLeft === Math.max(0, beforeLinkLeft - afterRight),
					expanded, restored,
				}, {
					initial: { wide: accessible, narrow: notScrollable, linkedWide: accessible, wideHasLinks: false },
					focus: {
						active: true,
						...(canAssertFocusStyles ? { outlineStyle: 'solid', outlineWidth: '1px', outlineColor: 'rgb(80, 90, 100)' } : {}),
					},
					rightPrevented: true, movedRight: true, modifiedPrevented: [false, false, false, false], modifiedMoved: false,
					endPrevented: true, reachedEnd: true,
					leftPrevented: true, movedLeft: true, homePrevented: true, afterHome: 0,
					linkPrevented: false, linkScrollLeft: 0, revealedLink: true, scrolledWheelAfterLink: true,
					leftAfterLinkPrevented: true, movedLeftAfterLink: true,
					expanded: notScrollable, restored: accessible,
				});
			});
		}

		test('keeps body scrolling in sync after focusing a table below the viewport', async () => {
			const columns = Array<string>(12).fill('Column');
			const row = `| ${columns.join(' | ')} |`;
			const separator = `| ${columns.map(() => '---').join(' | ')} |`;
			const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Question' }]);
			carousel.message = `${'Earlier context before the table. '.repeat(60)}\n\n${row}\n${separator}\n${row}\n\n${'Details after the table. '.repeat(60)}`;
			createLayoutWidget(carousel, true, false);
			await settleLayout();

			const bodyNode = widget.domNode.querySelector<HTMLElement>('.chat-question-body-scrollable')!;
			const body = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container')!;
			const table = widget.domNode.querySelector<HTMLElement>('.rendered-markdown-table-scroll-wrapper')!;
			const initiallyBelowViewport = table.getBoundingClientRect().top > bodyNode.getBoundingClientRect().bottom;
			table.focus();
			await settleLayout();
			const revealedScrollTop = body.scrollTop;
			const tableFocused = mainWindow.document.activeElement === table;

			body.scrollTop = revealedScrollTop + 40;
			const immediateScrollTop = body.scrollTop;
			bodyNode.focus();
			bodyNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true }));
			const afterDown = body.scrollTop;

			body.scrollTop = Math.min(revealedScrollTop + 200, body.scrollHeight - body.clientHeight - 100);
			await settleLayout();
			const beforeWheel = body.scrollTop;
			const wheel = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
			Object.defineProperties(wheel, { wheelDeltaX: { value: 0 }, wheelDeltaY: { value: -100 } });
			bodyNode.dispatchEvent(wheel);

			assert.deepStrictEqual({
				initiallyBelowViewport,
				tableFocused,
				revealed: revealedScrollTop > 0,
				continuedDown: afterDown > immediateScrollTop,
				nativeScrollMoved: beforeWheel > afterDown,
				continuedWheel: body.scrollTop > beforeWheel,
			}, {
				initiallyBelowViewport: true,
				tableFocused: true,
				revealed: true,
				continuedDown: true,
				nativeScrollMoved: true,
				continuedWheel: true,
			});
		});

		// In WebKit, auto-focusing the answer control scrolls the body's overflowing content natively, after the frame
		// in which the carousel resets it to the top, so the DOM and the body's scrollable disagree on the scroll position
		// (`scrollTop` is already near the bottom before any key or click). Skipped there until #346600's behavior is fixed for WebKit.
		const layoutTestUnlessWebKit = isSafari ? test.skip : test;

		layoutTestUnlessWebKit('Page Down scrolls the focused overflowing body', async () => {
			const carousel = createMockCarousel([{ id: 'q1', type: 'text', title: 'Choose a deployment strategy' }]);
			carousel.message = 'Review the deployment requirements before choosing an option. '.repeat(80);
			createLayoutWidget(carousel);
			await settleLayout();

			const bodyNode = widget.domNode.querySelector<HTMLElement>('.chat-question-body-scrollable')!;
			const body = widget.domNode.querySelector<HTMLElement>('.chat-question-input-container')!;
			const before = body.scrollTop;
			bodyNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', keyCode: 34, bubbles: true, cancelable: true }));

			assert.deepStrictEqual({ before, scrolled: body.scrollTop > before }, { before: 0, scrolled: true });
		});

		layoutTestUnlessWebKit('primary button points at the answers while they are below the fold and becomes the action once revealed', async () => {
			const carousel = createMockCarousel([{
				id: 'q1',
				type: 'singleSelect',
				title: 'Choose a deployment strategy',
				options: Array.from({ length: 3 }, (_, index) => ({ id: `option-${index}`, label: `Option ${index}`, value: `option-${index}` })),
			}]);
			carousel.message = 'Review the deployment requirements before choosing an option. '.repeat(80);
			createLayoutWidget(carousel);
			await settleLayout();

			const button = widget.domNode.querySelector<HTMLElement>('.chat-question-submit-button')!;
			const getLabel = () => button.getAttribute('aria-label');
			const initial = getLabel();
			button.click();

			assert.deepStrictEqual({ initial, revealed: getLabel(), animations: button.getAnimations({ subtree: true }).length, submittedAnswers }, {
				initial: 'Scroll to Answers',
				revealed: 'Submit',
				animations: 0,
				submittedAnswers: null,
			});
		});

		layoutTestUnlessWebKit('primary button morphs its painted radius continuously in both directions and when interrupted', async () => {
			const carousel = createMockCarousel([{
				id: 'q1',
				type: 'singleSelect',
				title: 'Choose a deployment strategy',
				options: [{ id: 'a', label: 'Option A', value: 'a' }],
			}]);
			carousel.message = 'Review the deployment requirements before choosing an option. '.repeat(80);
			createLayoutWidget(carousel, false);
			widget.domNode.style.setProperty('--vscode-cornerRadius-circle', '9999px');
			await settleLayout();

			const button = widget.domNode.querySelector<HTMLElement>('.chat-question-submit-button')!;
			const radius = () => parseFloat(mainWindow.getComputedStyle(button).borderTopLeftRadius);
			const circleRadius = button.getBoundingClientRect().height / 2;
			button.click();
			const expanding = button.getAnimations()[0];
			expanding.pause();
			expanding.currentTime = 100;
			const expandingRadius = radius();
			expanding.finish();
			const actionRadius = radius();

			const bodyNode = widget.domNode.querySelector<HTMLElement>('.chat-question-body-scrollable')!;
			bodyNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', keyCode: 36, bubbles: true, cancelable: true }));
			const shrinking = button.getAnimations()[0];
			shrinking.pause();
			shrinking.currentTime = 100;
			const shrinkingRadius = radius();
			const interruptedWidth = button.getBoundingClientRect().width;

			button.click();
			const resuming = button.getAnimations()[0];
			resuming.pause();
			resuming.currentTime = 0;
			const resumedRadius = radius();
			const resumedWidth = button.getBoundingClientRect().width;
			resuming.finish();

			assert.deepStrictEqual({
				expandingMorphs: expandingRadius > actionRadius && expandingRadius < circleRadius,
				shrinkingMorphs: shrinkingRadius > actionRadius && shrinkingRadius < circleRadius,
				radiusContinuous: Math.abs(resumedRadius - shrinkingRadius) < 0.01,
				widthContinuous: Math.abs(resumedWidth - interruptedWidth) < 0.1,
				finalRadius: radius(),
				label: button.getAttribute('aria-label'),
				submittedAnswers,
			}, {
				expandingMorphs: true,
				shrinkingMorphs: true,
				radiusContinuous: true,
				widthContinuous: true,
				finalRadius: actionRadius,
				label: 'Submit',
				submittedAnswers: null,
			});
		});
	});

	suite('Question Types', () => {
		const booleanOptions = [
			{ id: 'no', label: 'false', value: 'false' },
			{ id: 'yes', label: 'true', value: 'true' },
		];
		const getFooterButtons = () => [...widget.domNode.querySelectorAll<HTMLElement>('.chat-question-footer-right .monaco-button')];

		test('renders boolean questions as Yes/No options and submits No', () => {
			createWidget(createMockCarousel([{ id: 'q1', type: 'singleSelect', title: 'Proceed?', options: booleanOptions }]));
			const list = widget.domNode.querySelector('.chat-question-list')!;
			const listItems = [...list.querySelectorAll<HTMLElement>('.chat-question-list-item')];
			const rendered = {
				role: list.getAttribute('role'),
				labels: listItems.map(item => item.querySelector('.chat-question-list-label')?.textContent),
				freeformBelow: list.nextElementSibling?.classList.contains('chat-question-freeform'),
				footer: getFooterButtons().map(button => button.textContent),
			};
			listItems[1].click();

			assert.deepStrictEqual({ ...rendered, submitted: submittedAnswers?.get('q1') }, {
				role: 'listbox',
				labels: ['Yes', 'No'],
				freeformBelow: true,
				footer: ['Submit'],
				submitted: { selectedValue: 'false', freeformValue: undefined },
			});
		});

		test('keeps handoff option selection separate from explicit submission', () => {
			createWidget(createMockCarousel([{
				id: 'handoff',
				type: 'singleSelect',
				title: 'Hand Off',
				submitOnOptionSelection: false,
				allowFreeformInput: false,
				options: [{
					id: 'writer',
					label: 'Write the Message',
					value: 'writer',
					description: 'Agent: Writer\nPrompt: Write the message.',
				}],
			}]));
			const list = widget.domNode.querySelector('.chat-question-list')!;
			const option = list.querySelector<HTMLElement>('.chat-question-list-item')!;
			option.click();
			const afterClick = submittedAnswers?.get('handoff');
			list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			const afterKeyboardActivation = submittedAnswers?.get('handoff');
			getFooterButtons()[0].click();

			assert.deepStrictEqual({
				afterClick,
				afterKeyboardActivation,
				submitted: submittedAnswers?.get('handoff'),
				description: option.querySelector('.chat-question-list-label-desc')?.textContent,
				ariaLabel: option.getAttribute('aria-label'),
			}, {
				afterClick: undefined,
				afterKeyboardActivation: undefined,
				submitted: { selectedValue: 'writer', freeformValue: undefined },
				description: 'Agent: Writer\nPrompt: Write the message.',
				ariaLabel: 'Option 1: Write the Message. Agent: Writer\nPrompt: Write the message.',
			});
		});

		test('boolean default selects No without reordering options or enabling disallowed freeform input', () => {
			createWidget(createMockCarousel([{ id: 'q1', type: 'singleSelect', title: 'Proceed?', options: booleanOptions, defaultValue: 'no', allowFreeformInput: false }]));
			const options = [...widget.domNode.querySelectorAll('.chat-question-list-item')].map(item => ({
				label: item.querySelector('.chat-question-list-label')?.textContent,
				selected: item.classList.contains('selected'),
			}));
			const hasFreeform = !!widget.domNode.querySelector('.chat-question-freeform');
			getFooterButtons()[0].click();

			assert.deepStrictEqual({ options, hasFreeform, submitted: submittedAnswers?.get('q1') }, {
				options: [{ label: 'Yes', selected: false }, { label: 'No', selected: true }],
				hasFreeform: false,
				submitted: { selectedValue: 'false', freeformValue: undefined },
			});
		});

		test('renders the context and note as plain text around the description and answer', () => {
			const context = 'Command:\nsudo -A tee "$(whoami)" <<\'EOF\'\n\n# Heading\n[link](https://example.com) $(lock) <b>bold</b>\nEOF';
			createWidget(createMockCarousel([{ id: 'q1', type: 'text', title: 'sudo needs a password', context, description: 'Password:', note: { icon: Codicon.lock, text: 'Your answer goes only to sudo.' } }]));
			const body = widget.domNode.querySelector('.chat-question-body-scrollable')!;
			const contextElement = body.querySelector('.chat-question-context');
			const note = body.querySelector('.chat-question-note');

			assert.deepStrictEqual({
				context: contextElement?.textContent,
				contextElements: contextElement?.childElementCount,
				note: note?.textContent,
				noteIcon: [...note?.querySelectorAll('.codicon') ?? []].map(icon => ({ lock: icon.classList.contains('codicon-lock'), ariaHidden: icon.getAttribute('aria-hidden') })),
				order: [...body.querySelectorAll('.chat-question-description, .chat-question-note, .chat-question-answers')].map(element => element.classList.contains('chat-question-context') ? 'context' : element.className),
			}, {
				context,
				contextElements: 0,
				note: 'Your answer goes only to sudo.',
				noteIcon: [{ lock: true, ariaHidden: 'true' }],
				order: ['context', 'chat-question-description', 'chat-question-note', 'chat-question-answers'],
			});
		});

		test('password questions use a masked input whose answer only submitting passes on', () => {
			const carousel = new ChatQuestionCarouselData([{ id: 'secret', type: 'text', title: 'Password', required: true, password: true, defaultValue: 'prefilled' }], true);
			createWidget(carousel);
			const input = widget.domNode.querySelector<HTMLInputElement>('.chat-question-answers input')!;
			const rendered = { type: input.type, value: input.value, autocomplete: input.autocomplete, answerEditors: getAnswerEditors().length };
			input.value = 'private-password';
			input.dispatchEvent(new Event('input'));
			const drafts = carousel.draftAnswers;
			getFooterButtons()[0].click();

			assert.deepStrictEqual({ rendered, drafts, submitted: submittedAnswers?.get('secret'), shown: widget.domNode.textContent?.includes('private-password') }, {
				rendered: { type: 'password', value: '', autocomplete: 'off', answerEditors: 0 },
				drafts: {},
				submitted: 'private-password',
				shown: false,
			});
		});

		test('boolean custom answers use the single-select freeform input and normal primary button', () => {
			createWidget(createMockCarousel([{ id: 'q1', type: 'singleSelect', title: 'Proceed?', options: booleanOptions, allowFreeformInput: true }]));
			setAnswer('Only on staging');
			const selectedOptions = widget.domNode.querySelectorAll('.chat-question-list-item.selected').length;
			const footer = getFooterButtons().map(button => button.textContent);
			getFooterButtons()[0].click();

			assert.deepStrictEqual({ selectedOptions, footer, submitted: submittedAnswers?.get('q1') }, {
				selectedOptions: 0,
				footer: ['Submit'],
				submitted: { selectedValue: undefined, freeformValue: 'Only on staging' },
			});
		});

		test('renders text input for text type questions', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Enter your name' }
			]);
			createWidget(carousel);

			const inputContainer = widget.domNode.querySelector('.chat-question-input-container');
			assert.ok(inputContainer);
			const answerEditor = inputContainer?.querySelector('.chat-question-answer-editor');
			assert.ok(answerEditor, 'Should have an answer editor for text questions');
		});

		test('renders list items for singleSelect type questions', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel);

			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item');
			assert.strictEqual(listItems.length, 2, 'Should have 2 list items');
		});

		test('renders list items with checkboxes for multiSelect type questions', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' },
						{ id: 'c', label: 'Option C', value: 'c' }
					]
				}
			]);
			createWidget(carousel);

			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item.multi-select');
			assert.strictEqual(listItems.length, 3, 'Should have 3 list items for multiSelect');
			const checkboxes = widget.domNode.querySelectorAll('.chat-question-list-checkbox');
			assert.strictEqual(checkboxes.length, 3, 'Should have 3 checkboxes');
		});

		test('freeform answer editor is rendered for singleSelect by default', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' }
					]
				}
			]);
			createWidget(carousel);

			const freeformEditor = widget.domNode.querySelector('.chat-question-freeform .chat-question-answer-editor');
			assert.ok(freeformEditor, 'Freeform answer editor should be rendered by default for singleSelect');
		});

		test('freeform answer editor is rendered for multiSelect by default', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' }
					]
				}
			]);
			createWidget(carousel);

			const freeformEditor = widget.domNode.querySelector('.chat-question-freeform .chat-question-answer-editor');
			assert.ok(freeformEditor, 'Freeform answer editor should be rendered by default for multiSelect');
		});

		test('freeform answer editor is hidden when allowFreeformInput is false for singleSelect', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					allowFreeformInput: false,
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel);

			const freeformEditor = widget.domNode.querySelector('.chat-question-freeform .chat-question-answer-editor');
			assert.strictEqual(freeformEditor, null, 'Freeform answer editor should not be rendered when allowFreeformInput is false');
		});

		test('freeform answer editor is hidden when allowFreeformInput is false for multiSelect', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					allowFreeformInput: false,
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel);

			const freeformEditor = widget.domNode.querySelector('.chat-question-freeform .chat-question-answer-editor');
			assert.strictEqual(freeformEditor, null, 'Freeform answer editor should not be rendered when allowFreeformInput is false');
		});

		test('default options are pre-selected for singleSelect', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					],
					defaultValue: 'b'
				}
			]);
			createWidget(carousel);

			// Default option 'b' is re-sorted to appear first
			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item') as NodeListOf<HTMLElement>;
			assert.strictEqual(listItems[0].classList.contains('selected'), true, 'Default option should be re-sorted to first and selected');
			assert.strictEqual(listItems[1].classList.contains('selected'), false);
		});

		test('default options are pre-selected for multiSelect', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' },
						{ id: 'c', label: 'Option C', value: 'c' }
					],
					defaultValue: ['a', 'c']
				}
			]);
			createWidget(carousel);

			// Default options 'a' and 'c' are re-sorted to appear first
			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item') as NodeListOf<HTMLElement>;
			assert.strictEqual(listItems[0].classList.contains('checked'), true, 'First default option should be checked');
			assert.strictEqual(listItems[1].classList.contains('checked'), true, 'Second default option should be checked (re-sorted from third)');
			assert.strictEqual(listItems[2].classList.contains('checked'), false, 'Non-default option should not be checked');
		});

		test('singleSelect keeps value mapping after default-first reordering', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'value_a' },
						{ id: 'b', label: 'Option B', value: 'value_b' }
					],
					defaultValue: 'b'
				}
			]);
			createWidget(carousel);

			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item') as NodeListOf<HTMLElement>;
			assert.strictEqual(listItems.length, 2, 'Expected two options');
			listItems[1].click(); // Option A after default-first ordering

			const answer = submittedAnswers?.get('q1') as { selectedValue: unknown; freeformValue: unknown };
			assert.strictEqual(answer.selectedValue, 'value_a');
			assert.strictEqual(answer.freeformValue, undefined);
		});

		test('multiSelect keeps value mapping after default-first reordering', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					options: [
						{ id: 'a', label: 'Option A', value: 'value_a' },
						{ id: 'b', label: 'Option B', value: 'value_b' },
						{ id: 'c', label: 'Option C', value: 'value_c' }
					],
					defaultValue: 'c'
				}
			]);
			createWidget(carousel);

			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item') as NodeListOf<HTMLElement>;
			assert.strictEqual(listItems.length, 3, 'Expected three options');
			listItems[1].click(); // Option A after default-first ordering

			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLButtonElement;
			assert.ok(submitButton, 'Submit button should exist');
			submitButton.click();

			const answer = submittedAnswers?.get('q1') as { selectedValues: unknown[]; freeformValue: unknown };
			assert.ok(Array.isArray(answer.selectedValues));
			assert.ok(answer.selectedValues.includes('value_a'));
			assert.ok(answer.selectedValues.includes('value_c'));
			assert.strictEqual(answer.selectedValues.length, 2);
			assert.strictEqual(answer.freeformValue, undefined);
		});

		test('does not render a summary after onSubmit disposes the part', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question', defaultValue: 'answer' }
			]);
			createWidget(carousel, () => widget.dispose());

			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLButtonElement;
			submitButton.click();

			assert.strictEqual(widget.domNode.querySelector('.chat-question-carousel-summary'), null);
		});
	});

	suite('Navigation', () => {
		test('previous button is disabled on first question', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			]);
			createWidget(carousel);

			const navArrows = widget.domNode.querySelectorAll('.chat-question-nav-arrow') as NodeListOf<HTMLButtonElement>;
			const prevButton = navArrows[0];
			assert.ok(prevButton, 'Previous button should exist');
			assert.ok(prevButton.classList.contains('disabled') || prevButton.disabled, 'Previous button should be disabled on first question');
		});

		test('next button stays as arrow and is disabled on last question', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Only Question' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			]);
			createWidget(carousel);

			// Navigate to last question
			widget.navigateToNextQuestion();

			const navArrows = widget.domNode.querySelectorAll('.chat-question-nav-arrow') as NodeListOf<HTMLButtonElement>;
			const nextButton = navArrows[1];
			assert.ok(nextButton, 'Next button should exist');
			assert.ok(nextButton.classList.contains('disabled') || nextButton.disabled, 'Next button should be disabled on last question');
		});

		test('primary button reads Next until the last question, then Submit', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			]);
			createWidget(carousel);

			const getLabel = () => widget.domNode.querySelector('.chat-question-submit-button')!.getAttribute('aria-label');
			const first = getLabel();
			widget.navigateToNextQuestion();

			assert.deepStrictEqual({ first, last: getLabel() }, { first: 'Next', last: 'Submit' });
		});
	});

	suite('Skip Functionality', () => {
		test('skip succeeds when allowSkip is true and returns defaults', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1', defaultValue: 'default answer' }
			], true);
			createWidget(carousel);

			const result = widget.skip();
			assert.strictEqual(result, true, 'skip() should return true when allowSkip is true');
			assert.ok(submittedAnswers instanceof Map, 'Skip should call onSubmit with a Map');
			assert.strictEqual(submittedAnswers?.get('q1'), 'default answer', 'Skip should return default values');
		});

		test('only the person\'s own submission or dismissal is reported as theirs', () => {
			const outcomes: { answers: unknown; byUser: boolean | undefined }[] = [];
			const settle = (act: () => void) => {
				createWidget(createMockCarousel([{ id: 'q1', type: 'text', title: 'Question 1', defaultValue: 'default answer' }], true));
				act();
				outcomes.push({ answers: submittedAnswers && [...submittedAnswers], byUser: submittedByUser });
			};

			settle(() => widget.domNode.querySelector<HTMLElement>('.chat-question-submit-button')!.click());
			settle(() => widget.domNode.querySelector<HTMLElement>('.chat-question-close')!.click());
			settle(() => widget.domNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true })));
			// Defaults submitted when another message is sent, and a dismissal made for the person.
			settle(() => widget.skip());
			settle(() => widget.ignore());

			assert.deepStrictEqual(outcomes, [
				{ answers: [['q1', 'default answer']], byUser: true },
				{ answers: undefined, byUser: true },
				{ answers: undefined, byUser: true },
				{ answers: [['q1', 'default answer']], byUser: undefined },
				{ answers: undefined, byUser: false },
			]);
		});

		test('skip fails when allowSkip is false', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], false);
			createWidget(carousel);

			const result = widget.skip();
			assert.strictEqual(result, false, 'skip() should return false when allowSkip is false');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not have been called');
		});

		test('skip can only be called once', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			widget.skip();
			submittedAnswers = null; // reset
			const result = widget.skip();
			assert.strictEqual(result, false, 'Second skip() should return false');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not be called again');
		});

		test('skip no-ops when the carousel was already resolved externally', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1', defaultValue: 'default answer' }
			], true);
			createWidget(carousel);

			// A voice answer resolves the carousel directly, after this part has
			// already rendered interactively. The auto-skip that fires on the next
			// request submit must not overwrite it with defaults.
			carousel.isUsed = true;

			const result = widget.skip();
			assert.strictEqual(result, false, 'skip() must not re-submit a carousel resolved elsewhere');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not overwrite the external answers');
		});
	});

	suite('Ignore Functionality', () => {
		test('ignore succeeds when allowSkip is true and returns undefined', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			const result = widget.ignore();
			assert.strictEqual(result, true, 'ignore() should return true when allowSkip is true');
			assert.strictEqual(submittedAnswers, undefined, 'Ignore should call onSubmit with undefined');
		});

		test('ignore fails when allowSkip is false', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], false);
			createWidget(carousel);

			const result = widget.ignore();
			assert.strictEqual(result, false, 'ignore() should return false when allowSkip is false');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not have been called');
		});

		test('ignore exposes draft answers to the caller', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			let dismissedAnswers: ReadonlyMap<string, IChatQuestionAnswerValue> | undefined;
			createWidget(carousel, undefined, mainWindow.document.body, undefined, {
				onDidDismiss: answers => dismissedAnswers = answers,
			});
			setAnswer('draft answer');

			widget.ignore();

			assert.deepStrictEqual({
				submittedAnswers,
				dismissedAnswers: dismissedAnswers ? [...dismissedAnswers] : undefined,
			}, {
				submittedAnswers: undefined,
				dismissedAnswers: [['q1', 'draft answer']],
			});
		});

		test('ignore can only be called once', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			widget.ignore();
			submittedAnswers = null; // reset
			const result = widget.ignore();
			assert.strictEqual(result, false, 'Second ignore() should return false');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not be called again');
		});

		test('ignore no-ops when the carousel was already resolved externally', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			carousel.isUsed = true;

			const result = widget.ignore();
			assert.strictEqual(result, false, 'ignore() must not re-submit a carousel resolved elsewhere');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not overwrite the external answers');
		});

		test('skip and ignore are mutually exclusive', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			widget.skip();
			submittedAnswers = null; // reset
			const result = widget.ignore();
			assert.strictEqual(result, false, 'ignore() should return false after skip()');
			assert.strictEqual(submittedAnswers, null, 'onSubmit should not be called again');
		});
	});

	suite('Accessibility', () => {
		test('navigation area has proper role and aria-label', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			]);
			createWidget(carousel);

			const nav = widget.domNode.querySelector('.chat-question-carousel-nav');
			assert.strictEqual(nav?.getAttribute('role'), 'navigation');
			assert.ok(nav?.getAttribute('aria-label'), 'Navigation should have aria-label');
		});

		test('single select list has proper role and aria-label', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel);

			const list = widget.domNode.querySelector('.chat-question-list');
			assert.strictEqual(list?.getAttribute('role'), 'listbox');
			assert.strictEqual(list?.getAttribute('aria-label'), 'Choose one');
		});

		test('list items have proper role and aria-selected', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel);

			const listItems = widget.domNode.querySelectorAll('.chat-question-list-item');
			assert.strictEqual(listItems.length, 2, 'Should have 2 list items');

			// First item should be auto-selected (no default value, so first is selected)
			const firstItem = listItems[0] as HTMLElement;
			assert.strictEqual(firstItem.getAttribute('role'), 'option');
			assert.ok(firstItem.id, 'List item should have an id');
			assert.strictEqual(firstItem.getAttribute('aria-selected'), 'true', 'First item should be auto-selected');

			// Second item should not be selected
			const secondItem = listItems[1] as HTMLElement;
			assert.strictEqual(secondItem.getAttribute('role'), 'option');
			assert.strictEqual(secondItem.getAttribute('aria-selected'), 'false', 'Unselected item should have aria-selected=false');
		});

		test('auto focus can leave every single-select option unselected', async () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'a' },
						{ id: 'b', label: 'Option B', value: 'b' }
					]
				}
			]);
			createWidget(carousel, undefined, mainWindow.document.body, undefined, { shouldAutoSelectFirstOption: false });
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));

			const list = widget.domNode.querySelector('.chat-question-list');
			const options = [...widget.domNode.querySelectorAll('.chat-question-list-item')];

			assert.deepStrictEqual({
				focusedList: mainWindow.document.activeElement === list,
				activeDescendant: list?.getAttribute('aria-activedescendant'),
				selectedOptions: options.filter(option => option.classList.contains('selected')).length,
				ariaSelected: options.map(option => option.getAttribute('aria-selected')),
			}, {
				focusedList: true,
				activeDescendant: null,
				selectedOptions: 0,
				ariaSelected: ['false', 'false'],
			});
		});
	});

	suite('Single Select Keyboard Navigation', () => {
		function createSelectWidget(optionCount: number = 3, allowFreeformInput: boolean = true) {
			const options = Array.from({ length: optionCount }, (_, i) => ({
				id: String.fromCharCode(97 + i),
				label: `Option ${String.fromCharCode(65 + i)}`,
				value: String.fromCharCode(97 + i),
			}));
			createWidget(createMockCarousel([{ id: 'q1', type: 'singleSelect', title: 'Choose one', options, allowFreeformInput }]));
			return widget.domNode.querySelector('.chat-question-list') as HTMLElement;
		}

		/**
		 * `keyCode` is a legacy read-only property. Chromium does accept it in the init dict, but
		 * that is non-standard and would need a cast, so define it explicitly as the survey test
		 * helper does. `StandardKeyboardEvent` reads it to derive its own key code.
		 */
		function press(target: HTMLElement, keyCode: number, key: string): void {
			const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			Object.defineProperty(event, 'keyCode', { get: () => keyCode });
			target.dispatchEvent(event);
		}

		/** The option index the list reports as selected, via the class the styling keys off. */
		function selectedIndex(): number {
			const items = [...widget.domNode.querySelectorAll('.chat-question-list-item')];
			return items.findIndex(i => i.classList.contains('selected'));
		}

		/** The option index `aria-activedescendant` points at, which is what a screen reader reads. */
		function activeDescendantIndex(list: HTMLElement): number {
			const id = list.getAttribute('aria-activedescendant');
			const items = [...widget.domNode.querySelectorAll('.chat-question-list-item')];
			return items.findIndex(i => i.id === id);
		}

		test('arrow keys move the selection and clamp at both ends', () => {
			const list = createSelectWidget(3, false);

			const start = selectedIndex();
			press(list, 40 /* DownArrow */, 'ArrowDown');
			const afterDown = selectedIndex();
			press(list, 38 /* UpArrow */, 'ArrowUp');
			press(list, 38 /* UpArrow */, 'ArrowUp');
			const clampedAtTop = selectedIndex();
			press(list, 40 /* DownArrow */, 'ArrowDown');
			press(list, 40 /* DownArrow */, 'ArrowDown');
			press(list, 40 /* DownArrow */, 'ArrowDown');
			const clampedAtBottom = selectedIndex();

			assert.deepStrictEqual({ start, afterDown, clampedAtTop, clampedAtBottom }, {
				start: 0,
				afterDown: 1,
				clampedAtTop: 0,
				clampedAtBottom: 2,
			});
		});

		test('number keys select the matching option, and the one past the last focuses freeform', () => {
			const list = createSelectWidget(3);

			press(list, 51 /* Digit3 */, '3');
			const afterDigit3 = selectedIndex();
			press(list, 52 /* Digit4 */, '4');
			const afterDigitPastEnd = selectedIndex();
			const freeformFocused = getAnswerEditor().hasTextFocus();

			assert.deepStrictEqual({ afterDigit3, afterDigitPastEnd, freeformFocused }, {
				afterDigit3: 2,
				afterDigitPastEnd: -1,
				freeformFocused: true,
			});
		});

		test('down from the last option moves to the custom answer, and up from its start returns to the last option', () => {
			const list = createSelectWidget(2);
			const freeform = getAnswerEditor();
			const freeformInput = freeform.getDomNode()!.querySelector<HTMLElement>('.native-edit-context') ?? freeform.getDomNode()!.querySelector<HTMLElement>('textarea')!;

			press(list, 40 /* DownArrow */, 'ArrowDown');
			press(list, 40 /* DownArrow */, 'ArrowDown');
			const afterDown = { selected: selectedIndex(), freeformFocused: freeform.hasTextFocus() };

			freeform.getModel()!.setValue('custom');
			freeform.setPosition({ lineNumber: 1, column: 7 });
			press(freeformInput, 38 /* UpArrow */, 'ArrowUp');
			const upWithinText = { selected: selectedIndex(), freeformFocused: freeform.hasTextFocus() };

			freeform.setPosition({ lineNumber: 1, column: 1 });
			press(freeformInput, 38 /* UpArrow */, 'ArrowUp');
			const upAtStart = { selected: selectedIndex(), listFocused: mainWindow.document.activeElement === list, freeformValue: freeform.getValue() };
			press(list, 13 /* Enter */, 'Enter');
			const answer = submittedAnswers?.get('q1');

			assert.deepStrictEqual({ afterDown, upWithinText, upAtStart, answer }, {
				afterDown: { selected: -1, freeformFocused: true },
				upWithinText: { selected: -1, freeformFocused: true },
				upAtStart: { selected: 1, listFocused: true, freeformValue: 'custom' },
				answer: { selectedValue: 'b', freeformValue: undefined },
			});
		});

		test('custom answer text that a selected option overrides survives navigating to another question and back', () => {
			createWidget(createMockCarousel([
				{ id: 'q1', type: 'singleSelect', title: 'Choose one', options: [{ id: 'a', label: 'Option A', value: 'a' }], allowFreeformInput: true },
				{ id: 'q2', type: 'text', title: 'Anything else?' },
			]));

			setAnswer('custom');
			// Selects the option, which goes to the next question
			(widget.domNode.querySelector('.chat-question-list-item') as HTMLElement).click();
			(widget.domNode.querySelector('.chat-question-nav-prev') as HTMLElement).click();

			assert.deepStrictEqual({ selected: selectedIndex(), freeform: getAnswerEditor().getValue() }, { selected: 0, freeform: 'custom' });
		});

		test('aria-activedescendant follows the selection', () => {
			const list = createSelectWidget(3);

			const initial = activeDescendantIndex(list);
			press(list, 40 /* DownArrow */, 'ArrowDown');
			const afterDown = activeDescendantIndex(list);

			assert.deepStrictEqual({ initial, afterDown, matchesSelection: afterDown === selectedIndex() }, {
				initial: 0,
				afterDown: 1,
				matchesSelection: true,
			});
		});

		/**
		 * `aria-activedescendant` is only honoured on the element that actually has DOM focus. The
		 * list declares it, so the list is what has to be focused for the active option to be
		 * announced as the user arrows through the options.
		 */
		test('auto focus lands on the listbox that owns aria-activedescendant', async () => {
			const list = createSelectWidget(3);
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));

			const items = [...widget.domNode.querySelectorAll('.chat-question-list-item')] as HTMLElement[];
			const active = mainWindow.document.activeElement as HTMLElement | null;

			assert.deepStrictEqual({
				focusedElementOwnsActiveDescendant: !!active?.hasAttribute('aria-activedescendant'),
				focusIsOnList: active === list,
				focusIsOnAnOption: items.includes(active as HTMLElement),
				optionsAreNotTabStops: items.every(i => i.tabIndex === -1),
			}, {
				focusedElementOwnsActiveDescendant: true,
				focusIsOnList: true,
				focusIsOnAnOption: false,
				optionsAreNotTabStops: true,
			});
		});
	});

	suite('hasSameContent', () => {
		test('returns true for same carousel instance', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			]);
			createWidget(carousel);

			assert.strictEqual(widget.hasSameContent(carousel, [], {} as never), true);
		});

		test('returns false for different content type', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			]);
			createWidget(carousel);

			const differentContent = { kind: 'markdown' as const } as never;
			assert.strictEqual(widget.hasSameContent(differentContent, [], {} as never), false);
		});
	});

	suite('Auto-Approve (Yolo Mode)', () => {
		test('skip returns default values for text questions', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1', defaultValue: 'default text' }
			], true);
			createWidget(carousel);

			widget.skip();
			assert.ok(submittedAnswers instanceof Map);
			assert.strictEqual(submittedAnswers?.get('q1'), 'default text');
		});

		test('skip returns default values for singleSelect questions', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'singleSelect',
					title: 'Choose one',
					options: [
						{ id: 'a', label: 'Option A', value: 'value_a' },
						{ id: 'b', label: 'Option B', value: 'value_b' }
					],
					defaultValue: 'b'
				}
			], true);
			createWidget(carousel);

			widget.skip();
			assert.ok(submittedAnswers instanceof Map);
			// singleSelect always returns structured format with freeformValue
			const answer = submittedAnswers?.get('q1') as { selectedValue: unknown; freeformValue: unknown };
			assert.strictEqual(answer.selectedValue, 'value_b');
			assert.strictEqual(answer.freeformValue, undefined);
		});

		test('skip returns default values for multiSelect questions', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'multiSelect',
					title: 'Choose multiple',
					options: [
						{ id: 'a', label: 'Option A', value: 'value_a' },
						{ id: 'b', label: 'Option B', value: 'value_b' },
						{ id: 'c', label: 'Option C', value: 'value_c' }
					],
					defaultValue: ['a', 'c']
				}
			], true);
			createWidget(carousel);

			widget.skip();
			assert.ok(submittedAnswers instanceof Map);
			// multiSelect always returns structured format with freeformValue
			const answer = submittedAnswers?.get('q1') as { selectedValues: unknown[]; freeformValue: unknown };
			assert.ok(Array.isArray(answer.selectedValues));
			assert.strictEqual(answer.selectedValues.length, 2);
			assert.ok(answer.selectedValues.includes('value_a'));
			assert.ok(answer.selectedValues.includes('value_c'));
			assert.strictEqual(answer.freeformValue, undefined);
		});

		test('skip returns defaults for multiple questions', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Text Question', defaultValue: 'text default' },
				{
					id: 'q2',
					type: 'singleSelect',
					title: 'Single Select',
					options: [
						{ id: 'opt1', label: 'First', value: 'first_value' }
					],
					defaultValue: 'opt1'
				}
			], true);
			createWidget(carousel);

			widget.skip();
			assert.ok(submittedAnswers instanceof Map);
			assert.strictEqual(submittedAnswers?.get('q1'), 'text default');
			// singleSelect always returns structured format with freeformValue
			const answer = submittedAnswers?.get('q2') as { selectedValue: unknown; freeformValue: unknown };
			assert.strictEqual(answer.selectedValue, 'first_value');
			assert.strictEqual(answer.freeformValue, undefined);
		});

		test('skip returns empty map when no defaults are provided', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question without default' }
			], true);
			createWidget(carousel);

			widget.skip();
			assert.ok(submittedAnswers instanceof Map);
			assert.strictEqual(submittedAnswers?.size, 0, 'Should return empty map when no defaults');
		});
	});

	suite('Used Carousel Summary', () => {
		test('retains current question after navigation without editing', () => {
			const carousel = new ChatQuestionCarouselData([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);

			const firstWidget = createWidget(carousel);
			const nextButton = firstWidget.domNode.querySelector('.chat-question-nav-next') as HTMLElement | null;
			assert.ok(nextButton, 'next button should exist');
			nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));

			firstWidget.dispose();
			firstWidget.domNode.remove();

			const recreatedWidget = createWidget(carousel);
			const stepIndicator = recreatedWidget.domNode.querySelector('.chat-question-step-indicator');
			assert.strictEqual(stepIndicator?.textContent, '2/2', 'should restore the current question index after navigation');

			const title = recreatedWidget.domNode.querySelector('.chat-question-title');
			assert.ok(title?.textContent?.includes('Question 2'), 'should restore to the second question view');
		});

		test('retains draft answers and current question after widget recreation', () => {
			const carousel = new ChatQuestionCarouselData([
				{ id: 'q1', type: 'text', title: 'Question 1' },
				{ id: 'q2', type: 'text', title: 'Question 2' }
			], true);

			const firstWidget = createWidget(carousel);
			setAnswer('first draft answer', firstWidget.domNode);

			const nextButton = firstWidget.domNode.querySelector('.chat-question-nav-next') as HTMLElement | null;
			assert.ok(nextButton, 'next button should exist');
			nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));

			setAnswer('second draft answer', firstWidget.domNode);

			firstWidget.dispose();
			firstWidget.domNode.remove();

			const recreatedWidget = createWidget(carousel);
			const stepIndicator = recreatedWidget.domNode.querySelector('.chat-question-step-indicator');
			assert.strictEqual(stepIndicator?.textContent, '2/2', 'should restore the current question index');

			assert.strictEqual(getAnswerEditor(recreatedWidget.domNode).getModel()!.getValue(), 'second draft answer', 'should restore draft input for current question');

			const prevButton = recreatedWidget.domNode.querySelector('.chat-question-nav-prev') as HTMLElement | null;
			assert.ok(prevButton, 'previous button should exist');
			prevButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));

			assert.strictEqual(getAnswerEditor(recreatedWidget.domNode).getModel()!.getValue(), 'first draft answer', 'should restore draft input for previous question');
		});

		test('shows summary with answers after skip()', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1', defaultValue: 'default answer' }
			], true);
			createWidget(carousel);

			widget.skip();

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-used'), 'Should have used class');
			const summary = widget.domNode.querySelector('.chat-question-carousel-summary');
			assert.ok(summary, 'Should show summary container after skip');
			const summaryItem = summary?.querySelector('.chat-question-summary-item');
			assert.ok(summaryItem, 'Should have summary item for the question');
			const summaryValue = summaryItem?.querySelector('.chat-question-summary-answer-title');
			assert.ok(summaryValue?.textContent?.includes('default answer'), 'Summary should show the default answer');
		});

		test('shows a dismissible acknowledgement instead of the answer summary when configured', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Any feedback?' }
			], true);
			let acknowledgementDismissed = 0;
			createWidget(carousel, undefined, mainWindow.document.body, undefined, {
				submissionAcknowledgement: {
					message: 'Thanks, your feedback has been recorded.',
					dismissLabel: 'Dismiss Feedback Acknowledgement',
					onDidDismiss: () => acknowledgementDismissed++,
				},
			});

			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLElement;
			submitButton.click();
			const closeButton = widget.domNode.querySelector('.chat-question-close') as HTMLElement;
			closeButton.click();

			assert.deepStrictEqual({
				text: widget.domNode.textContent,
				hasSummary: !!widget.domNode.querySelector('.chat-question-carousel-summary'),
				closeLabel: closeButton.getAttribute('aria-label'),
				acknowledgementDismissed,
			}, {
				text: 'Thanks, your feedback has been recorded.',
				hasSummary: false,
				closeLabel: 'Dismiss Feedback Acknowledgement',
				acknowledgementDismissed: 1,
			});
		});

		test('submits a single-choice survey and exposes a keyboard-accessible feedback link', async () => {
			const carousel = createMockCarousel([{
				id: 'reason',
				type: 'singleSelect',
				title: 'Why did you switch harnesses?',
				options: [{ id: 'preferLocal', label: 'I prefer the Local experience', value: 'preferLocal' }],
				allowFreeformInput: false,
				required: true,
			}]);
			const openedLinks: string[] = [];
			let acknowledgementDismissed = 0;
			createWidget(carousel, undefined, mainWindow.document.body, instantiationService => {
				instantiationService.stub(IOpenerService, {
					open: async resource => {
						openedLinks.push(resource.toString());
						return true;
					},
				});
				instantiationService.stub(IMarkdownRendererService, instantiationService.createInstance(MarkdownRendererService));
			}, {
				submissionAcknowledgement: {
					message: 'Thanks, your feedback has been recorded.',
					description: new MarkdownString('Have specific feedback? [Share it on GitHub](https://github.com/microsoft/vscode/issues).'),
					dismissLabel: 'Dismiss Feedback Acknowledgement',
					onDidDismiss: () => acknowledgementDismissed++,
				},
			});

			const option = widget.domNode.querySelector<HTMLElement>('.chat-question-list-item');
			assert.ok(option);
			option.click();
			const link = widget.domNode.querySelector<HTMLAnchorElement>('.chat-question-description a');
			assert.ok(link);
			link.focus();
			link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			await Promise.resolve();
			link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));

			assert.deepStrictEqual({
				answers: submittedAnswers,
				hasTextInput: !!widget.domNode.querySelector('.chat-question-answer-editor'),
				message: widget.domNode.querySelector('.chat-question-title')?.textContent,
				linkText: link.textContent,
				linkTabIndex: link.tabIndex,
				linkFocused: mainWindow.document.activeElement === link,
				openedLinks,
				acknowledgementDismissed,
			}, {
				answers: new Map([['reason', { selectedValue: 'preferLocal', freeformValue: undefined }]]),
				hasTextInput: false,
				message: 'Thanks, your feedback has been recorded.',
				linkText: 'Share it on GitHub',
				linkTabIndex: 0,
				linkFocused: true,
				openedLinks: ['https://github.com/microsoft/vscode/issues'],
				acknowledgementDismissed: 1,
			});
		});

		test('shows skipped message after ignore()', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Question 1' }
			], true);
			createWidget(carousel);

			widget.ignore();

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-used'), 'Should have used class');
			const summary = widget.domNode.querySelector('.chat-question-carousel-summary');
			assert.ok(summary, 'Should show summary container after ignore');
			const skippedMessage = summary?.querySelector('.chat-question-summary-skipped');
			assert.ok(skippedMessage, 'Should show skipped message when ignored');
		});

		test('renders summary when constructed with isUsed and data', () => {
			const carousel: IChatQuestionCarousel = {
				kind: 'questionCarousel',
				questions: [
					{ id: 'q1', type: 'text', title: 'Question 1' }
				],
				allowSkip: true,
				isUsed: true,
				data: { q1: 'saved answer' }
			};
			createWidget(carousel);

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-used'), 'Should have used class');
			const summary = widget.domNode.querySelector('.chat-question-carousel-summary');
			assert.ok(summary, 'Should show summary container when isUsed is true');
			const summaryValue = summary?.querySelector('.chat-question-summary-answer-title');
			assert.ok(summaryValue?.textContent?.includes('saved answer'), 'Summary should show saved answer from data');
		});

		for (const restored of [false, true]) {
			test(`does not constrain ${restored ? 'restored' : 'newly completed'} conversational summaries`, () => {
				const container = mainWindow.document.createElement('div');
				container.className = 'interactive-session';
				container.style.width = '400px';
				mainWindow.document.body.appendChild(container);
				store.add(toDisposable(() => container.remove()));
				const carousel = new ChatQuestionCarouselData(Array.from({ length: 20 }, (_, index) => ({
					id: `q${index}`,
					type: 'text',
					title: `Question ${index}`,
					defaultValue: 'Answer',
				})), true, undefined, undefined, restored);
				carousel.answerPresentation = 'conversation';
				createWidget(carousel.toJSON(), undefined, container);
				if (!restored) {
					widget.skip();
				}

				assert.deepStrictEqual({
					maxHeight: getWindow(widget.domNode).getComputedStyle(widget.domNode).maxHeight,
					exceedsInteractiveLimit: widget.domNode.clientHeight > Math.min(420, mainWindow.innerHeight * 0.45),
				}, {
					maxHeight: 'none',
					exceedsInteractiveLimit: true,
				});
			});
		}

		test('renders conversational summary with expandable selected options', () => {
			const carousel = new ChatQuestionCarouselData([{
				id: 'q1',
				type: 'singleSelect',
				title: 'What should we prioritize if the refactor affects multiple platforms and may require migration work?',
				detailedMessage: 'The plan is ready.',
				showDetailedMessageInSummary: true,
				options: [
					{ id: 'fix', label: 'Fix a bug', value: 'fix', description: 'Agent: Writer\nPrompt: Implement the plan.' },
					{ id: 'feature', label: 'Implement a feature', value: 'feature' },
				],
			}], true, undefined, { q1: { selectedValue: 'fix' } }, true);
			carousel.answerPresentation = 'conversation';
			createWidget(carousel.toJSON());

			const question = widget.domNode.querySelector('.chat-question-summary-question');
			const answerButton = widget.domNode.querySelector('.chat-question-answer-collapsible .monaco-button') as HTMLElement | null;
			assert.ok(question && answerButton);
			assert.strictEqual(widget.domNode.querySelector('.chat-question-summary-option-list'), null);
			answerButton.click();

			assert.deepStrictEqual({
				question: question.textContent,
				questionDetail: widget.domNode.querySelector('.chat-question-summary-question-detail')?.textContent,
				questionExpandable: question.hasAttribute('aria-expanded'),
				answer: answerButton.textContent,
				answerExpanded: answerButton.getAttribute('aria-expanded'),
				answerIcon: answerButton.querySelector('.chat-question-summary-answer-icon')?.classList.contains('codicon-comment-compact'),
				hasChevron: !!answerButton.querySelector('.chat-collapsible-hover-chevron'),
				optionsTitle: widget.domNode.querySelector('.chat-question-summary-options-title')?.textContent,
				options: Array.from(widget.domNode.querySelectorAll('.chat-question-summary-option')).map(option => ({
					label: option.querySelector('.chat-question-summary-option-label')?.textContent,
					description: option.querySelector('.chat-question-summary-option-description')?.textContent,
					selected: option.classList.contains('selected'),
					hasCompactCheck: !!option.querySelector('.chat-question-summary-option-selected .codicon-check-compact'),
				})),
			}, {
				question: 'Question: What should we prioritize if the refactor affects multiple platforms and may require migration work?',
				questionDetail: 'The plan is ready.',
				answer: 'Answered: Fix a bug',
				questionExpandable: false,
				answerExpanded: 'true',
				answerIcon: true,
				hasChevron: true,
				optionsTitle: 'Options',
				options: [
					{ label: 'Fix a bug', description: 'Agent: Writer\nPrompt: Implement the plan.', selected: true, hasCompactCheck: true },
					{ label: 'Implement a feature', description: undefined, selected: false, hasCompactCheck: false },
				],
			});
		});

		test('uses a non-interactive collapsible header for free responses', () => {
			const carousel = new ChatQuestionCarouselData([{
				id: 'q1',
				type: 'text',
				title: 'What would you like me to help you with?',
			}], true, undefined, { q1: 'Review the changes' }, true);
			carousel.answerPresentation = 'conversation';
			createWidget(carousel.toJSON());

			const answerButton = widget.domNode.querySelector('.chat-question-answer-collapsible .monaco-button') as HTMLElement | null;
			assert.deepStrictEqual({
				answer: answerButton?.textContent,
				disabled: answerButton?.getAttribute('aria-disabled'),
				tabIndex: answerButton?.tabIndex,
				expanded: answerButton?.getAttribute('aria-expanded'),
				hasChevron: !!answerButton?.querySelector('.chat-collapsible-hover-chevron'),
			}, {
				answer: 'Answered: Review the changes',
				disabled: 'true',
				tabIndex: -1,
				expanded: null,
				hasChevron: false,
			});
		});

		test('shows skipped message when constructed with isUsed but no data', () => {
			const carousel: IChatQuestionCarousel = {
				kind: 'questionCarousel',
				questions: [
					{ id: 'q1', type: 'text', title: 'Question 1' }
				],
				allowSkip: true,
				isUsed: true
			};
			createWidget(carousel);

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-used'), 'Should have used class');
			const summary = widget.domNode.querySelector('.chat-question-carousel-summary');
			assert.ok(summary, 'Should show summary container');
			const skippedMessage = summary?.querySelector('.chat-question-summary-skipped');
			assert.ok(skippedMessage, 'Should show skipped message when no data');
		});

		test('renders a skipped conversational question with its options', () => {
			const carousel: IChatQuestionCarousel = {
				kind: 'questionCarousel',
				questions: [{
					id: 'q1',
					type: 'singleSelect',
					title: 'Which environment?',
					options: [
						{ id: 'staging', label: 'Staging', value: 'staging' },
						{ id: 'production', label: 'Production', value: 'production' },
					],
				}],
				allowSkip: true,
				isUsed: true,
				answerPresentation: 'conversation',
			};
			createWidget(carousel);

			const answerButton = widget.domNode.querySelector('.chat-question-answer-collapsible .monaco-button') as HTMLElement | null;
			assert.ok(answerButton);
			answerButton.click();
			assert.deepStrictEqual({
				question: widget.domNode.querySelector('.chat-question-summary-question')?.textContent,
				answer: answerButton.textContent,
				answerIcon: answerButton.querySelector('.chat-question-summary-answer-icon')?.classList.contains('codicon-close-compact'),
				hasChevron: !!answerButton.querySelector('.chat-collapsible-hover-chevron'),
				options: Array.from(widget.domNode.querySelectorAll('.chat-question-summary-option-label')).map(option => option.textContent),
			}, {
				question: 'Question: Which environment?',
				answer: 'Skipped question',
				answerIcon: true,
				hasChevron: true,
				options: ['Staging', 'Production'],
			});
		});

		test('shows answered message when answeredExternally but no data', () => {
			const carousel: IChatQuestionCarousel = {
				kind: 'questionCarousel',
				questions: [
					{ id: 'q1', type: 'text', title: 'Question 1' }
				],
				allowSkip: true,
				isUsed: true,
				answeredExternally: true,
				answerPresentation: 'conversation',
			};
			createWidget(carousel);

			assert.ok(widget.domNode.classList.contains('chat-question-carousel-used'), 'Should have used class');
			const summary = widget.domNode.querySelector('.chat-question-carousel-summary');
			assert.ok(summary, 'Should show summary container');
			assert.ok(!summary?.querySelector('.chat-question-summary-skipped'), 'Should not show skipped message');
			assert.ok(summary?.querySelector('.chat-question-summary-answered'), 'Should show answered message when answered externally');
			assert.ok(!summary?.querySelector('.codicon-copilot-compact'), 'Should not present a generic external answer as an automatic reply');
		});

		test('renders a Copilot icon for a structured automatic answer', () => {
			const carousel: IChatQuestionCarousel = {
				kind: 'questionCarousel',
				questions: [
					{ id: 'q1', type: 'text', title: 'What should we work on next?' }
				],
				allowSkip: true,
				isUsed: true,
				answeredExternally: true,
				autoReply: true,
				answerPresentation: 'conversation',
				data: { q1: AgentHostAutoReplyAnswer },
			};
			createWidget(carousel);

			assert.deepStrictEqual({
				question: widget.domNode.querySelector('.chat-question-summary-question')?.textContent,
				answer: widget.domNode.querySelector('.chat-question-answer-collapsible .monaco-button')?.textContent,
				answerIcon: widget.domNode.querySelector('.chat-question-summary-answer-icon')?.classList.contains('codicon-copilot-compact'),
				hasGenericMessage: !!widget.domNode.querySelector('.chat-question-summary-answered'),
			}, {
				question: 'Question: What should we work on next?',
				answer: `Answered: ${AgentHostAutoReplyAnswer}`,
				answerIcon: true,
				hasGenericMessage: false,
			});
		});
	});

	suite('Description and Message', () => {
		test('renders question description when provided', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Email', description: 'Enter your email address' }
			]);
			createWidget(carousel);

			const desc = widget.domNode.querySelector('.chat-question-description');
			assert.ok(desc, 'Description element should be rendered');
			assert.strictEqual(desc?.textContent, 'Enter your email address');
		});

		test('does not render description element when not provided', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name' }
			]);
			createWidget(carousel);

			const desc = widget.domNode.querySelector('.chat-question-description');
			assert.strictEqual(desc, null, 'Description element should not exist when not provided');
		});

		test('renders carousel-level message on first question', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name' },
				{ id: 'q2', type: 'text', title: 'Email' }
			]);
			carousel.message = 'Please fill in the following:';
			createWidget(carousel);

			const message = widget.domNode.querySelector('.chat-question-carousel-message');
			assert.ok(message, 'Carousel message should be rendered');
			assert.ok(message?.textContent?.includes('Please fill in the following:'));
		});

		test('renders carousel-level message as markdown', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name' }
			]);
			carousel.message = new MarkdownString('**Important:** Fill this form');
			createWidget(carousel);

			const message = widget.domNode.querySelector('.chat-question-carousel-message');
			assert.ok(message, 'Carousel message should be rendered');
			assert.ok(message?.querySelector('.rendered-markdown'), 'Message should be rendered as markdown');
		});

		test('renders tables in question text inside a horizontal scroll wrapper', () => {
			createWidget(createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Pick one', detailedMessage: new MarkdownString('| Option | Cost |\n| --- | --- |\n| A | Low |\n\nAfter the table') }
			]));

			const message = widget.domNode.querySelector('.chat-question-detailed-message');
			assert.deepStrictEqual({
				wrappedTable: !!message?.querySelector('.rendered-markdown-table-scroll-wrapper table'),
				paragraphs: message?.querySelectorAll('p').length,
			}, { wrappedTable: true, paragraphs: 1 });
		});

		test('shows required indicator on required questions of MCP forms only', () => {
			const mcpCarousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name', required: true }
			]);
			mcpCarousel.source = { type: 'mcp', label: 'server', serverLabel: undefined, instructions: undefined, collectionId: 'collection', definitionId: 'definition' };
			createWidget(mcpCarousel);
			assert.ok(widget.domNode.querySelector('.chat-question-title')?.textContent?.includes('*'), 'Required indicator (*) should be shown');
			widget.dispose();

			createWidget(createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name', required: true }
			]));
			assert.ok(!widget.domNode.querySelector('.chat-question-title')?.textContent?.includes('*'), 'Agent questions should not show the indicator');
		});

		test('does not show required indicator on optional questions', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Nickname' }
			]);
			createWidget(carousel);

			const title = widget.domNode.querySelector('.chat-question-title');
			assert.ok(title?.textContent);
			assert.ok(!title?.textContent?.includes('*'), 'Required indicator should not be shown');
		});
	});

	suite('Validation', () => {
		test('renders validation message element', () => {
			const carousel = createMockCarousel([
				{
					id: 'q1',
					type: 'text',
					title: 'Email',
					validation: { format: 'email' }
				}
			]);
			createWidget(carousel);

			const validationMsg = widget.domNode.querySelector('.chat-question-validation-message') as HTMLElement | null;
			assert.ok(validationMsg, 'Validation message element should exist');
			assert.strictEqual(validationMsg?.style.display, 'none', 'Validation message should be hidden initially');
		});

		test('blocks submit on required empty text field', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name', required: true }
			]);
			createWidget(carousel);

			// Try to submit without entering a value
			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLButtonElement;
			assert.ok(submitButton, 'Submit button should exist');
			submitButton.click();

			// Should show validation error and not submit
			const validationMsg = widget.domNode.querySelector('.chat-question-validation-message');
			assert.ok(validationMsg?.textContent, 'Validation error should be shown');
			assert.strictEqual(submittedAnswers, null, 'Should not have submitted');
		});

		test('next button is disabled when required text field is empty', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name', required: true },
				{ id: 'q2', type: 'text', title: 'Age' }
			]);
			createWidget(carousel);

			// Next button should be disabled since required field has no answer
			const nextButton = widget.domNode.querySelector('.chat-question-nav-next') as HTMLButtonElement;
			assert.ok(nextButton, 'Next button should exist');
			assert.ok(nextButton.classList.contains('disabled'), 'Next button should be disabled when required field is empty');
			assert.strictEqual(widget.navigateToNextQuestion(), false);
		});

		test('allows submit on required field with value', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Name', required: true }
			]);
			createWidget(carousel);

			// Enter a value in the text input
			setAnswer('John');

			// Submit
			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLButtonElement;
			submitButton.click();

			assert.ok(submittedAnswers !== null, 'Should have submitted');
		});

		test('validates required field across questions on submit', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Optional' },
				{ id: 'q2', type: 'text', title: 'Required', required: true }
			]);
			createWidget(carousel);

			// Navigate to q2 without filling q1 (optional, so allowed)
			widget.navigateToNextQuestion();

			// Go back to q1 and try to submit (q2 required but empty)
			widget.navigateToPreviousQuestion();

			// Cmd+Enter should check all required fields
			const submitButton = widget.domNode.querySelector('.chat-question-submit-button') as HTMLButtonElement;
			if (submitButton) {
				submitButton.click();
			}

			// Should not submit because q2 is required but empty
			assert.strictEqual(submittedAnswers, null, 'Should not submit when required field is empty');
		});

		test('pages through the questions and the requests around them as one sequence', () => {
			const carousel = createMockCarousel([
				{ id: 'q1', type: 'text', title: 'Required', required: true },
				{ id: 'q2', type: 'text', title: 'Optional' },
			]);
			createWidget(carousel);
			const requests: string[] = [];
			widget.setRequestNavigation({
				stepsBefore: 1,
				stepsAfter: 2,
				hasOtherRequests: true,
				previousRequest: () => requests.push('previous'),
				nextRequest: () => requests.push('next'),
			});
			const prev = widget.domNode.querySelector<HTMLElement>('.chat-question-nav-prev')!;
			const next = widget.domNode.querySelector<HTMLElement>('.chat-question-nav-next')!;
			const state = () => ({
				step: widget.domNode.querySelector('.chat-question-step-indicator')?.textContent,
				canGoBack: !prev.classList.contains('disabled'),
				canGoOn: !next.classList.contains('disabled'),
			});

			// An unanswered required question holds the pager within the questions.
			const unansweredRequired = state();
			prev.click();
			setAnswer('Ada');
			const answered = state();
			next.click();
			// Past the last question the pager moves on to the next request, whatever is still unanswered.
			const lastQuestion = state();
			next.click();

			assert.deepStrictEqual({ unansweredRequired, answered, lastQuestion, requests }, {
				unansweredRequired: { step: '2/5', canGoBack: true, canGoOn: false },
				answered: { step: '2/5', canGoBack: true, canGoOn: true },
				lastQuestion: { step: '3/5', canGoBack: true, canGoOn: true },
				requests: ['previous', 'next'],
			});
		});

		test('moves the step count to the header only while collapsed', () => {
			createWidget(createMockCarousel([
				{ id: 'q1', type: 'text', title: 'First' },
				{ id: 'q2', type: 'text', title: 'Second' },
			]));
			const toggle = widget.domNode.querySelector<HTMLElement>('.chat-question-collapse-toggle')!;
			const footer = widget.domNode.querySelector<HTMLElement>('.chat-question-footer-row')!;
			widget.domNode.querySelector<HTMLElement>('.chat-question-nav-next')!.click();
			const counter = toggle.previousElementSibling!;
			const state = () => ({
				header: counter.getAttribute('aria-hidden') === 'true' ? undefined : counter.textContent,
				footer: footer.getAttribute('aria-hidden') === 'true' ? undefined : footer.querySelector('.chat-question-step-indicator')?.textContent,
				describedByCounter: toggle.getAttribute('aria-describedby') === counter.id,
			});
			const expanded = state();
			toggle.click();
			const collapsed = state();
			toggle.click();

			assert.deepStrictEqual([expanded, collapsed, state()], [
				{ header: undefined, footer: '2/2', describedByCounter: false },
				{ header: '2/2', footer: undefined, describedByCounter: true },
				{ header: undefined, footer: '2/2', describedByCounter: false },
			]);
		});
	});

	suite('Suggested answers (Next Action Prediction)', () => {
		const createPendingCarousel = (questions: IChatQuestionCarousel['questions']) => ({ ...createMockCarousel(questions), resolveId: 'input-request' });
		type SuggestedAnswer = { questionId?: string; selectedOptions?: string[]; freeform?: string; questions?: { selectedOptions?: string[]; freeform?: string }[] };
		function stubSuggestions(initial: SuggestedAnswer) {
			const reported: { kind: string; selected: readonly string[]; text: string }[] = [];
			const questions: unknown[] = [];
			const interactions: string[] = [];
			const boxes: string[] = [];
			const boxOptions: unknown[] = [];
			let claims = 0;
			let answer = initial;
			const changed = store.add(new Emitter<void>());
			const service = {
				claimAnswerSurface: (_session, kind, requestId) => {
					claims++;
					return {
						get answer() { return kind === 'answer' && requestId === (answer.questionId ?? 'input-request') ? answer : undefined; },
						onDidChangeAnswer: changed.event,
						dispose: () => { claims--; },
						submit: (selected, text, byQuestion) => { reported.push({ kind, selected, text }); questions.push(byQuestion); },
						reportInteraction: state => interactions.push(state),
						bindAnswerBox: (_model, index, count, options) => {
							boxes.push(`bound ${index} of ${count}`);
							boxOptions.push(options);
							return toDisposable(() => boxes.push(`unbound ${index}`));
						},
						focusAnswer: (index, focused = true) => boxes.push(`${focused ? 'focus' : 'blur'} ${index}`),
					};
				},
			} satisfies Pick<IChatInputSuggestionService, 'claimAnswerSurface'>;
			const suggest = (next: SuggestedAnswer) => {
				answer = next;
				changed.fire();
			};
			return { service, reported, questions, interactions, boxes, boxOptions, claims: () => claims, suggest };
		}
		const runner = (): IChatQuestionCarousel['questions'][number] => ({
			id: 'q1', type: 'singleSelect', title: 'Which runner?',
			options: [{ id: 'a', label: 'mocha', value: 'mocha' }, { id: 'b', label: 'vitest', value: 'vitest' }],
		});
		const items = () => [...widget.domNode.querySelectorAll<HTMLElement>('.chat-question-list-item')];
		const submit = () => widget.domNode.querySelector<HTMLElement>('.chat-question-submit-button')!.click();
		const suggested = (item: HTMLElement) => !!item.getAttribute('aria-label')?.endsWith('Next Action Prediction');
		/** Stubs the suggestions, and tells what each option's hover, over its checkmark too, says of whose recommendation it is. */
		function withHovers(s: ReturnType<typeof stubSuggestions>) {
			const hovers = new Map<HTMLElement, unknown>();
			const configure = (inst: ReturnType<typeof workbenchInstantiationService>) => {
				inst.stub(IChatInputSuggestionService, s.service);
				inst.stub(IHoverService, { ...NullHoverService, setupDelayedHover: (target, options) => { hovers.set(target, (typeof options === 'function' ? options() : options).content); return toDisposable(() => { }); } });
			};
			const marks = () => items().map(i => {
				const lines = String(hovers.get(i)).split('\n');
				return { checked: !!i.querySelector('.chat-question-list-indicator.codicon-check') || i.classList.contains('checked'), by: lines.length > 1 ? lines.at(-1) : undefined };
			});
			return { configure, marks };
		}

		test('with no recommendation of the agent\'s, selects the suggested option and marks it with the checkmark alone, so submitting as is sends it', () => {
			const s = stubSuggestions({ selectedOptions: ['vitest'] });
			const { configure, marks } = withHovers(s);
			createWidget(createPendingCarousel([runner()]), undefined, mainWindow.document.body, configure);

			assert.deepStrictEqual(marks(), [{ checked: false, by: undefined }, { checked: true, by: 'Suggested by Next Action Prediction' }]);
			assert.strictEqual(items()[1].getAttribute('aria-label'), 'Option 2: vitest. Suggested by Next Action Prediction');
			assert.strictEqual(widget.domNode.querySelector('.codicon-sparkle'), null, 'no sparkle beside the checkmark');
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['false', 'true']);
			assert.deepStrictEqual(s.interactions, ['shown']);
			assert.strictEqual(s.claims(), 1, 'the open carousel takes the answer from the input');

			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'vitest', freeformValue: undefined });
			assert.deepStrictEqual(s.reported, [{ kind: 'answer', selected: ['vitest'], text: '' }]);
			assert.strictEqual(s.claims(), 0, 'released once answered');
		});

		test('choosing the starred option takes the suggestion, in place of anything taken before, and choosing another takes nothing', () => {
			const s = stubSuggestions({ selectedOptions: ['vitest'] });
			createWidget(createPendingCarousel([{ ...runner(), submitOnOptionSelection: false }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			items()[0].click();
			const other = [...s.interactions];
			items()[1].click();
			assert.deepStrictEqual({ other, starred: s.interactions }, { other: ['shown'], starred: ['shown', 'accepted'] });
		});

		test('reports each answer as the labels picked and the words given, for every answer shape, and never a password', () => {
			const s = stubSuggestions({ questions: [{}, { selectedOptions: ['Vitest'] }, { selectedOptions: ['Reminders'], freeform: 'a weekly review' }, { freeform: 'Personal' }] });
			createWidget(createPendingCarousel([
				{ id: 'q1', type: 'text', title: 'Password', password: true },
				{ ...runner(), id: 'q2', options: [{ id: 'a', label: 'Mocha', value: 'mocha' }, { id: 'b', label: 'Vitest', value: 'vitest' }] },
				{ id: 'q3', type: 'multiSelect', title: 'Which features?', options: [{ id: 'a', label: 'Subtasks', value: 'subtasks' }, { id: 'b', label: 'Reminders', value: 'reminders' }] },
				{ id: 'q4', type: 'text', title: 'One list to create?' },
			]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			const password = widget.domNode.querySelector<HTMLInputElement>('.chat-question-answers input')!;
			password.value = 'private-password';
			password.dispatchEvent(new Event('input'));
			for (let i = 0; i < 3; i++) {
				widget.navigateToNextQuestion();
			}
			submit();

			assert.deepStrictEqual({ submitted: submittedAnswers?.get('q1'), reported: s.reported, questions: s.questions }, {
				submitted: 'private-password',
				reported: [{ kind: 'answer', selected: ['Vitest', 'Reminders'], text: 'a weekly review\nPersonal' }],
				questions: [[
					{ selected: [], words: '', options: undefined },
					{ selected: ['Vitest'], words: '', options: [{ id: 'a', label: 'Mocha', value: 'mocha' }, { id: 'b', label: 'Vitest', value: 'vitest' }] },
					{ selected: ['Reminders'], words: 'a weekly review', options: [{ id: 'a', label: 'Subtasks', value: 'subtasks' }, { id: 'b', label: 'Reminders', value: 'reminders' }] },
					{ selected: [], words: 'Personal', options: undefined },
				]],
			});
		});

		test('reports a pick of a listed option whose value is empty', () => {
			const s = stubSuggestions({ selectedOptions: ['None'] });
			createWidget(createPendingCarousel([{
				id: 'q1', type: 'singleSelect', title: 'Which reviewer?',
				options: [{ id: 'a', label: 'None', value: '' }, { id: 'b', label: 'Ana', value: 'ana' }],
			}]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			submit();
			assert.deepStrictEqual(s.reported.map(r => r.selected), [['None']]);
		});

		test('stars and selects the option the suggestion names exactly, not an earlier one that adds a description to it', () => {
			const s = stubSuggestions({ selectedOptions: ['Yes'] });
			createWidget(createPendingCarousel([{
				id: 'q1', type: 'singleSelect', title: 'Deploy now?',
				options: [{ id: 'a', label: 'Yes - but only locally', value: 'local' }, { id: 'b', label: 'Yes', value: 'yes' }],
			}]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			assert.deepStrictEqual(items().map(i => [suggested(i), i.getAttribute('aria-selected')]), [[false, 'false'], [true, 'true']]);
		});

		test('stars and selects the option a pick names by its id or value, and a yes-or-no question\'s by yes or no in any case', () => {
			const s = stubSuggestions({ questions: [{ selectedOptions: ['No'] }, { selectedOptions: ['go'] }] });
			createWidget(createPendingCarousel([
				{ id: 'q1', type: 'singleSelect', title: 'Deploy now?', options: [{ id: 'true', label: 'True', value: 'true' }, { id: 'false', label: 'False', value: 'false' }] },
				{ id: 'q2', type: 'singleSelect', title: 'Which language?', options: [{ id: 'py', label: 'Python', value: 'py' }, { id: 'go', label: 'Go', value: 'go' }] },
			]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			const starred = items().map(suggested);
			widget.navigateToNextQuestion();
			submit();
			assert.deepStrictEqual({ starred, selected: s.reported.map(r => r.selected) }, { starred: [false, true], selected: [['False', 'Go']] });
		});

		test('a suggestion that comes while the carousel is collapsed is reported shown once it is expanded', () => {
			const s = stubSuggestions({});
			createWidget(createPendingCarousel([runner()]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			const toggle = widget.domNode.querySelector<HTMLElement>('.chat-question-collapse-toggle')!;
			toggle.click();
			s.suggest({ selectedOptions: ['vitest'] });
			assert.deepStrictEqual(s.interactions, []);
			toggle.click();
			assert.deepStrictEqual(s.interactions, ['shown']);
		});

		test('a suggested answer in the user\'s own words selects no option, and submitting as is sends the words', () => {
			const s = stubSuggestions({});
			createWidget(createPendingCarousel([runner()]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));

			s.suggest({ freeform: 'jest' });
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['false', 'false']);
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: undefined, freeformValue: 'jest' });
			assert.deepStrictEqual(s.reported, [{ kind: 'answer', selected: [], text: 'jest' }]);
		});

		test('the agent\'s recommendation is the one shown: a suggestion that differs from it, a pick or words, shows nothing and isn\'t reported shown', () => {
			const s = stubSuggestions({ selectedOptions: ['vitest'] });
			const { configure, marks } = withHovers(s);
			createWidget(createPendingCarousel([{ ...runner(), defaultValue: 'a' }]), undefined, mainWindow.document.body, configure);
			const shownForPick = marks();

			s.suggest({ freeform: 'jest' });
			assert.deepStrictEqual({ shownForPick, shownForWords: marks(), interactions: s.interactions }, {
				shownForPick: [{ checked: true, by: 'Recommended by the agent' }, { checked: false, by: undefined }],
				shownForWords: [{ checked: true, by: 'Recommended by the agent' }, { checked: false, by: undefined }],
				interactions: [],
			});
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'mocha', freeformValue: undefined });
			const options = [{ id: 'a', label: 'mocha', value: 'mocha', recommended: true }, { id: 'b', label: 'vitest', value: 'vitest' }];
			assert.deepStrictEqual({ boxOptions: s.boxOptions.at(-1), questions: s.questions }, { boxOptions: options, questions: [[{ selected: ['mocha'], words: '', options }]] }, 'the answer box and credit see the agent\'s recommendation the question showed');
		});

		test('beside a suggestion that differs from it, the option the agent labels as recommended is selected; with no suggestion, the selection is as before', () => {
			const s = stubSuggestions({});
			const { configure, marks } = withHovers(s);
			createWidget(createPendingCarousel([{
				id: 'q1', type: 'singleSelect', title: 'Which one?',
				options: [{ id: 'a', label: 'Other', value: 'other' }, { id: 'b', label: 'Preferred (recommended)', value: 'preferred' }],
			}]), undefined, mainWindow.document.body, configure);
			const before = items().map(i => i.getAttribute('aria-selected'));

			s.suggest({ selectedOptions: ['Other'] });
			assert.deepStrictEqual({ before, marks: marks(), interactions: s.interactions }, {
				before: ['true', 'false'],
				marks: [{ checked: false, by: undefined }, { checked: true, by: 'Recommended by the agent' }],
				interactions: [],
			});
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'preferred', freeformValue: undefined });
		});

		test('a suggestion that agrees with the agent shows one checkmark for both, and is reported shown', () => {
			const s = stubSuggestions({ selectedOptions: ['vitest (Recommended)'] });
			const { configure, marks } = withHovers(s);
			createWidget(createPendingCarousel([{ ...runner(), options: [{ id: 'a', label: 'vitest (Recommended)', value: 'vitest' }, { id: 'b', label: 'mocha', value: 'mocha' }] }]), undefined, mainWindow.document.body, configure);
			assert.deepStrictEqual({ marks: marks(), interactions: s.interactions }, {
				marks: [{ checked: true, by: 'Recommended by the agent and Next Action Prediction' }, { checked: false, by: undefined }],
				interactions: ['shown'],
			});
		});

		test('a multi-select question keeps every option the agent recommends, by default or by label, checked, and of a suggestion shows only the picks it shares', () => {
			const s = stubSuggestions({ selectedOptions: ['Recurring tasks', 'Reminders'], freeform: 'a weekly review view' });
			const { configure, marks } = withHovers(s);
			createWidget(createPendingCarousel([{
				id: 'q1', type: 'multiSelect', title: 'Which features?', defaultValue: ['a'],
				options: [{ id: 'a', label: 'Recurring tasks', value: 'recurring' }, { id: 'b', label: 'Subtasks (recommended)', value: 'subtasks' }, { id: 'c', label: 'Reminders', value: 'reminders' }],
			}]), undefined, mainWindow.document.body, configure);
			assert.deepStrictEqual(marks(), [
				{ checked: true, by: 'Recommended by the agent and Next Action Prediction' },
				{ checked: true, by: 'Recommended by the agent' },
				{ checked: false, by: undefined },
			]);
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValues: ['recurring', 'subtasks'], freeformValue: undefined });
		});

		test('a user\'s pick wins over a suggested answer in their own words', () => {
			const s = stubSuggestions({ freeform: 'jest' });
			createWidget(createPendingCarousel([runner(), { id: 'q2', type: 'text', title: 'Why?' }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			// A click on a pick-one option moves on to the next question, which submit then answers.
			items()[1].click();
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'vitest', freeformValue: undefined });
		});

		test('a multi-select question checks every suggested option, with the suggestion\'s own words beside them', () => {
			const s = stubSuggestions({ selectedOptions: ['Subtasks', 'Reminders'], freeform: 'a weekly review view' });
			createWidget(createPendingCarousel([{
				id: 'q1', type: 'multiSelect', title: 'Which features?',
				options: [{ id: 'a', label: 'Recurring tasks', value: 'recurring' }, { id: 'b', label: 'Subtasks', value: 'subtasks' }, { id: 'c', label: 'Reminders', value: 'reminders' }],
			}]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));

			assert.deepStrictEqual(items().map(i => i.classList.contains('checked')), [false, true, true]);
			assert.deepStrictEqual(items().map(suggested), [false, true, true]);
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValues: ['subtasks', 'reminders'], freeformValue: 'a weekly review view' });
		});

		test('answers each question of a carousel with its own part of the suggestion', () => {
			const s = stubSuggestions({
				questions: [
					{ selectedOptions: ['vitest'] },
					{ selectedOptions: ['Reminders'] },
					{ freeform: 'Personal' },
				],
			});
			createWidget(createPendingCarousel([
				runner(),
				{ id: 'q2', type: 'multiSelect', title: 'Which features?', options: [{ id: 'a', label: 'Subtasks', value: 'subtasks' }, { id: 'b', label: 'Reminders', value: 'reminders' }] },
				{ id: 'q3', type: 'text', title: 'One list to create?' },
			]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));

			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['false', 'true']);
			widget.navigateToNextQuestion();
			assert.deepStrictEqual(items().map(i => i.classList.contains('checked')), [false, true]);
			widget.navigateToNextQuestion();
			assert.ok(s.boxes.includes('bound 2 of 3'), 'the answer box is bound to its question on the answer surface');
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'vitest', freeformValue: undefined });
			assert.deepStrictEqual((submittedAnswers?.get('q2') as { selectedValues: string[] }).selectedValues, ['reminders']);
			assert.strictEqual(submittedAnswers?.get('q3'), 'Personal', 'a text question\'s suggested words are sent as is, as a suggested pick is');
		});

		test('suggested words that come after the carousel shows stay out of the answer box, and submitting as is still sends them', () => {
			const s = stubSuggestions({});
			createWidget(createPendingCarousel([{ id: 'q1', type: 'text', title: 'Script name' }, { ...runner(), id: 'q2' }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			const box = () => codeEditorService.listCodeEditors().map(e => e.getModel()).find(m => m?.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME)?.getValue();

			s.suggest({ questions: [{ freeform: 'greet.rs' }, { freeform: 'jest' }] });
			assert.strictEqual(box(), '', 'the words are the box\'s ghost text, not its value');
			widget.navigateToNextQuestion();
			s.suggest({ questions: [{ freeform: 'greet.rs' }, { freeform: 'jest, as the other repos use' }] });
			assert.strictEqual(box(), '', 'nor a custom answer box\'s');
			submit();
			assert.strictEqual(submittedAnswers?.get('q1'), 'greet.rs');
			assert.deepStrictEqual(submittedAnswers?.get('q2'), { selectedValue: undefined, freeformValue: 'jest, as the other repos use' });
		});

		test('an answer box shows its suggested words\' toolbar, with Accept, in a hover, as the chat input does', () => {
			const s = stubSuggestions({ freeform: 'greet.rs' });
			createWidget(createPendingCarousel([{ id: 'q1', type: 'text', title: 'Script name' }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			const answerBox = codeEditorService.listCodeEditors().find(e => e.getModel()?.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME);
			assert.ok(answerBox && ContentHoverController.get(answerBox));
		});

		test('a text question sends what the user typed, not the suggested words', () => {
			const s = stubSuggestions({ freeform: 'greet.rs' });
			createWidget(createPendingCarousel([{ id: 'q1', type: 'text', title: 'Script name' }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			setAnswer('hello.rs');
			submit();
			assert.strictEqual(submittedAnswers?.get('q1'), 'hello.rs');
		});

		test('binds each answer box to its question on the answer surface, and tells the carousel what the user types', () => {
			const s = stubSuggestions({ freeform: 'greet.rs' });
			const carousel = new ChatQuestionCarouselData([{ id: 'q1', type: 'text', title: 'Script name' }, { id: 'q2', type: 'text', title: 'Language' }], true, 'input-request');
			const typed: string[] = [];
			carousel.onDidChangeAnswerText = (questionId, text) => typed.push(`${questionId}: ${text}`);
			createWidget(carousel, undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			setAnswer('hello.rs');
			widget.navigateToNextQuestion();
			setAnswer('rust');
			assert.deepStrictEqual({ boxes: s.boxes, typed }, {
				boxes: ['bound 0 of 2', 'unbound 0', 'blur 0', 'bound 1 of 2'],
				typed: ['q1: hello.rs', 'q2: rust'],
			});
		});

		test('a newer suggestion re-picks only questions the user hasn\'t answered', () => {
			const s = stubSuggestions({ questions: [{ selectedOptions: ['vitest'] }, { selectedOptions: ['vitest'] }] });
			createWidget(createPendingCarousel([runner(), { ...runner(), id: 'q2' }, { id: 'q3', type: 'text', title: 'Anything else?' }]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));

			s.suggest({ questions: [{ selectedOptions: ['mocha'] }, { selectedOptions: ['vitest'] }] });
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['true', 'false'], 'an untouched question takes the newer pick');
			items()[1].click();
			s.suggest({ questions: [{ selectedOptions: ['mocha'] }, { selectedOptions: ['mocha'] }] });
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['true', 'false'], 'the next question, untouched, takes it too');
			widget.navigateToPreviousQuestion();
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['false', 'true'], 'the user\'s own pick stays');
		});

		test('switching the suggestion to another request removes the untouched pick before submission', () => {
			const s = stubSuggestions({ selectedOptions: ['vitest'] });
			createWidget(createPendingCarousel([runner()]), undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			s.suggest({ questionId: 'other-request', selectedOptions: ['vitest'] });
			assert.deepStrictEqual(items().map(i => i.getAttribute('aria-selected')), ['true', 'false']);
			assert.deepStrictEqual(items().map(suggested), [false, false]);
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'mocha', freeformValue: undefined });
		});

		test('recreating the widget does not turn its pending suggestion into a user draft', () => {
			const carousel = new ChatQuestionCarouselData([runner()], true, 'input-request');
			const s = stubSuggestions({ selectedOptions: ['vitest'] });
			const render = () => createWidget(carousel, undefined, mainWindow.document.body, inst => inst.stub(IChatInputSuggestionService, s.service));
			render().dispose();
			s.suggest({ questionId: 'other-request', selectedOptions: ['vitest'] });
			render();
			submit();
			assert.deepStrictEqual(submittedAnswers?.get('q1'), { selectedValue: 'mocha', freeformValue: undefined });
		});
	});
});
