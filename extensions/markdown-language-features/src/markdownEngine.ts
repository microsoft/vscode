/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type MarkdownIt from 'markdown-it';
import * as vscode from 'vscode';
import { extendMarkdownIt as extendMarkdownItWithFrontMatter } from './extensions/yamlPreamble/yamlPreamble';
import { ILogger } from './logging';
import { MarkdownContributionProvider } from './markdownExtensions';
import { MarkdownPreviewConfiguration } from './preview/previewConfig';
import { ISlugifier, SlugBuilder } from './slugify';
import { ITextDocument } from './types/textDocument';
import { WebviewResourceProvider } from './util/resources';
import { isOfScheme, Schemes } from './util/schemes';

/**
 * Adds begin line index to the output via the 'data-line' data attribute.
 */
const pluginSourceMap: MarkdownIt.PluginSimple = (md): void => {
	// Set the attribute on every possible token.
	md.core.ruler.push('source_map_data_attribute', (state): void => {
		for (const token of state.tokens) {
			if (token.map && token.type !== 'inline') {
				token.attrSet('data-line', String(token.map[0]));
				token.attrJoin('class', 'code-line');
				token.attrJoin('dir', 'auto');
			}
		}
	});

	// The 'html_block' renderer doesn't respect `attrs`. We need to insert a marker.
	const originalHtmlBlockRenderer = md.renderer.rules.html_block;
	if (originalHtmlBlockRenderer) {
		md.renderer.rules.html_block = (tokens, idx, options, env, self) => (
			`<div ${self.renderAttrs(tokens[idx])} ></div>\n` +
			originalHtmlBlockRenderer(tokens, idx, options, env, self)
		);
	}
};

/**
 * The markdown-it options that we expose in the settings.
 */
type MarkdownItConfig = Readonly<Required<Pick<MarkdownIt.Options, 'breaks' | 'linkify' | 'typographer'>>>;

class TokenCache {
	#cachedDocument?: {
		readonly uri: vscode.Uri;
		readonly version: number;
		readonly config: MarkdownItConfig;
	};
	#tokens?: MarkdownIt.Token[];

	public tryGetCached(document: ITextDocument, config: MarkdownItConfig): MarkdownIt.Token[] | undefined {
		if (this.#cachedDocument
			&& this.#cachedDocument.uri.toString() === document.uri.toString()
			&& document.version >= 0 && this.#cachedDocument.version === document.version
			&& this.#cachedDocument.config.breaks === config.breaks
			&& this.#cachedDocument.config.linkify === config.linkify
		) {
			return this.#tokens;
		}
		return undefined;
	}

	public update(document: ITextDocument, config: MarkdownItConfig, tokens: MarkdownIt.Token[]) {
		this.#cachedDocument = {
			uri: document.uri,
			version: document.version,
			config,
		};
		this.#tokens = tokens;
	}

	public clean(): void {
		this.#cachedDocument = undefined;
		this.#tokens = undefined;
	}
}

export interface RenderOutput {
	html: string;
	containingImages: Set<string>;
}

interface RenderEnv {
	readonly containingImages: Set<string>;
	readonly currentDocument: vscode.Uri | undefined;
	readonly resourceProvider: WebviewResourceProvider | undefined;
	readonly slugifier: SlugBuilder;
}

export interface IMdParser {
	readonly slugifier: ISlugifier;

	tokenize(document: ITextDocument): Promise<MarkdownIt.Token[]>;
}

export class MarkdownItEngine implements IMdParser {

	#md?: Promise<MarkdownIt>;

	readonly #tokenCache = new TokenCache();

	public readonly slugifier: ISlugifier;

	readonly #contributionProvider: MarkdownContributionProvider;
	readonly #logger: ILogger;

	public constructor(
		contributionProvider: MarkdownContributionProvider,
		slugifier: ISlugifier,
		logger: ILogger,
	) {
		this.#contributionProvider = contributionProvider;
		this.slugifier = slugifier;
		this.#logger = logger;

		contributionProvider.onContributionsChanged(() => {
			// Markdown plugin contributions may have changed
			this.#md = undefined;
			this.#tokenCache.clean();
		});
	}


	public async getEngine(resource: vscode.Uri | undefined): Promise<MarkdownIt> {
		const config = this.#getConfig(resource);
		return this.#getEngine(config);
	}

	async #getEngine(config: MarkdownItConfig): Promise<MarkdownIt> {
		if (!this.#md) {
			this.#md = (async () => {
				const markdownIt = await import('markdown-it');
				let md: MarkdownIt = markdownIt.default(await getMarkdownOptions(() => md));
				md.linkify.set({ fuzzyLink: false });

				for (const plugin of this.#contributionProvider.contributions.markdownItPlugins.values()) {
					try {
						md = (await plugin)(md);
					} catch (e) {
						console.error('Could not load markdown it plugin', e);
					}
				}

				md = extendMarkdownItWithFrontMatter(md);

				this.#addImageRenderer(md);
				this.#addFencedRenderer(md);
				this.#addLinkNormalizer(md);
				this.#addLinkValidator(md);
				this.#addNamedHeaders(md);
				this.#addLinkRenderer(md);
				md.use(pluginSourceMap);
				return md;
			})();
		}

		const md = await this.#md!;
		md.set(config);
		return md;
	}

	public reloadPlugins() {
		this.#md = undefined;
	}

	#tokenizeDocument(
		document: ITextDocument,
		config: MarkdownItConfig,
		engine: MarkdownIt
	): MarkdownIt.Token[] {
		const cached = this.#tokenCache.tryGetCached(document, config);
		if (cached) {
			return cached;
		}

		this.#logger.trace('MarkdownItEngine', `tokenizeDocument - ${document.uri}`);
		const tokens = this.#tokenizeString(document.getText(), engine);
		this.#tokenCache.update(document, config, tokens);
		return tokens;
	}

	#tokenizeString(text: string, engine: MarkdownIt) {
		const env: RenderEnv = {
			currentDocument: undefined,
			containingImages: new Set<string>(),
			slugifier: this.slugifier.createBuilder(),
			resourceProvider: undefined,
		};
		return engine.parse(text, env);
	}

	public async render(input: ITextDocument | string, resourceProvider?: WebviewResourceProvider): Promise<RenderOutput> {
		const config = this.#getConfig(typeof input === 'string' ? undefined : input.uri);
		const engine = await this.#getEngine(config);

		const tokens = typeof input === 'string'
			? this.#tokenizeString(input, engine)
			: this.#tokenizeDocument(input, config, engine);

		const env: RenderEnv = {
			containingImages: new Set<string>(),
			currentDocument: typeof input === 'string' ? undefined : input.uri,
			resourceProvider,
			slugifier: this.slugifier.createBuilder(),
		};

		const html = engine.renderer.render(tokens, {
			...engine.options,
			...config
		}, env);

		return {
			html,
			containingImages: env.containingImages
		};
	}

	public async tokenize(document: ITextDocument): Promise<MarkdownIt.Token[]> {
		const config = this.#getConfig(document.uri);
		const engine = await this.#getEngine(config);
		return this.#tokenizeDocument(document, config, engine);
	}

	public cleanCache(): void {
		this.#tokenCache.clean();
	}

	#getConfig(resource?: vscode.Uri): MarkdownItConfig {
		const config = MarkdownPreviewConfiguration.getForResource(resource ?? null);
		return {
			breaks: config.previewLineBreaks,
			linkify: config.previewLinkify,
			typographer: config.previewTypographer,
		};
	}

	#addImageRenderer(md: MarkdownIt): void {
		const original = md.renderer.rules.image;
		md.renderer.rules.image = (tokens: MarkdownIt.Token[], idx: number, options, env: RenderEnv, self) => {
			const token = tokens[idx];
			const src = token.attrGet('src');
			if (src) {
				env.containingImages?.add(src);

				if (!token.attrGet('data-src')) {
					token.attrSet('src', this.#toResourceUri(src, env.currentDocument, env.resourceProvider));
					token.attrSet('data-src', src);
				}
			}

			if (original) {
				return original(tokens, idx, options, env, self);
			} else {
				return self.renderToken(tokens, idx, options);
			}
		};

		for (const rule of ['html_block', 'html_inline'] as const) {
			const originalHtml = md.renderer.rules[rule];
			md.renderer.rules[rule] = (tokens: MarkdownIt.Token[], idx: number, options, env: RenderEnv | undefined, self) => {
				if (env?.containingImages) {
					let scanState = htmlScanStates.get(env);
					if (!scanState) {
						scanState = {};
						htmlScanStates.set(env, scanState);
					}
					collectHtmlImageSources(tokens[idx].content, env.containingImages, md.utils.unescapeAll, scanState);
				}

				if (originalHtml) {
					return originalHtml(tokens, idx, options, env, self);
				} else {
					return self.renderToken(tokens, idx, options);
				}
			};
		}
	}

	#addFencedRenderer(md: MarkdownIt): void {
		const original = md.renderer.rules.fenced;
		md.renderer.rules.fenced = (tokens: MarkdownIt.Token[], idx: number, options, env, self) => {
			const token = tokens[idx];
			if (token.map?.length) {
				token.attrJoin('class', 'hljs');
			}

			if (original) {
				return original(tokens, idx, options, env, self);
			} else {
				return self.renderToken(tokens, idx, options);
			}
		};
	}

	#addLinkNormalizer(md: MarkdownIt): void {
		const normalizeLink = md.normalizeLink;
		md.normalizeLink = (link: string) => {
			try {
				// Normalize VS Code schemes to target the current version
				if (isOfScheme(Schemes.vscode, link) || isOfScheme(Schemes['vscode-insiders'], link)) {
					return normalizeLink(vscode.Uri.parse(link).with({ scheme: vscode.env.uriScheme }).toString());
				}

			} catch (e) {
				// noop
			}
			return normalizeLink(link);
		};
	}

	#addLinkValidator(md: MarkdownIt): void {
		const validateLink = md.validateLink;
		md.validateLink = (link: string) => {
			return validateLink(link)
				|| isOfScheme(Schemes.vscode, link)
				|| isOfScheme(Schemes['vscode-insiders'], link)
				|| /^data:image\/.*?;/.test(link);
		};
	}

	#addNamedHeaders(md: MarkdownIt): void {
		const original = md.renderer.rules.heading_open;
		md.renderer.rules.heading_open = (tokens: MarkdownIt.Token[], idx: number, options, env: unknown, self) => {
			const title = this.#tokenToPlainText(tokens[idx + 1]);
			const slug = (env as RenderEnv).slugifier ? (env as RenderEnv).slugifier.add(title) : this.slugifier.fromHeading(title);
			tokens[idx].attrSet('id', slug.value);

			if (original) {
				return original(tokens, idx, options, env, self);
			} else {
				return self.renderToken(tokens, idx, options);
			}
		};
	}

	#tokenToPlainText(token: MarkdownIt.Token): string {
		if (token.children) {
			return token.children.map(x => this.#tokenToPlainText(x)).join('');
		}

		switch (token.type) {
			case 'text':
			case 'emoji':
			case 'code_inline':
				return token.content;
			default:
				return '';
		}
	}

	#addLinkRenderer(md: MarkdownIt): void {
		const original = md.renderer.rules.link_open;

		md.renderer.rules.link_open = (tokens: MarkdownIt.Token[], idx: number, options, env, self) => {
			const token = tokens[idx];
			const href = token.attrGet('href');
			// A string, including empty string, may be `href`.
			if (typeof href === 'string') {
				token.attrSet('data-href', href);
			}
			if (original) {
				return original(tokens, idx, options, env, self);
			} else {
				return self.renderToken(tokens, idx, options);
			}
		};
	}

	#toResourceUri(href: string, currentDocument: vscode.Uri | undefined, resourceProvider: WebviewResourceProvider | undefined): string {
		try {
			// Support file:// links
			if (isOfScheme(Schemes.file, href)) {
				const uri = vscode.Uri.parse(href);
				if (resourceProvider) {
					return resourceProvider.asWebviewUri(uri).toString(true);
				}
				// Not sure how to resolve this
				return href;
			}

			// If original link doesn't look like a url with a scheme, assume it must be a link to a file in workspace
			if (!/^[a-z\-]+:/i.test(href)) {
				// Use a fake scheme for parsing
				let uri = vscode.Uri.parse('markdown-link:' + href);

				// Relative paths should be resolved correctly inside the preview but we need to
				// handle absolute paths specially to resolve them relative to the workspace root
				if (uri.path[0] === '/' && currentDocument) {
					const root = vscode.workspace.getWorkspaceFolder(currentDocument);
					if (root) {
						uri = vscode.Uri.joinPath(root.uri, uri.fsPath).with({
							fragment: uri.fragment,
							query: uri.query,
						});

						if (resourceProvider) {
							return resourceProvider.asWebviewUri(uri).toString(true);
						} else {
							uri = uri.with({ scheme: 'markdown-link' });
						}
					}
				}

				return uri.toString(true).replace(/^markdown-link:/, '');
			}

			return href;
		} catch {
			return href;
		}
	}
}

const rawTextElements = new Set(['script', 'style', 'textarea', 'title', 'xmp']);

interface HtmlScanState {
	rawTextTag?: string;
}

const htmlScanStates = new WeakMap<object, HtmlScanState>();

function isAsciiWhitespace(ch: number): boolean {
	return ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x0c;
}

function isAsciiAlpha(ch: number): boolean {
	return (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a);
}

function toAsciiLower(ch: number): number {
	return ch >= 0x41 && ch <= 0x5a ? ch + 0x20 : ch;
}

function decodeHtmlEntities(value: string, unescapeAll: (str: string) => string): string {
	if (!value.includes('&')) {
		return value;
	}
	// Double backslashes so markdown-it's unescapeAll decodes HTML character references
	// without interpreting backslashes as Markdown escapes.
	return unescapeAll(value.replace(/\\/g, '\\\\'));
}

/**
 * Finds the offset immediately after the matching closing tag for `tagName`, or `-1` if absent.
 * Scans forward in the original string without lowercasing it so UTF-16 offsets stay exact
 * and repeated raw-text elements remain linear time.
 */
function findRawTextElementEnd(html: string, start: number, tagName: string): number {
	const len = html.length;
	const nameLen = tagName.length;
	let pos = start;

	while (pos < len) {
		const closeStart = html.indexOf('</', pos);
		if (closeStart === -1) {
			return -1;
		}
		const nameStart = closeStart + 2;
		const afterName = nameStart + nameLen;
		if (afterName < len) {
			let matches = true;
			for (let j = 0; j < nameLen; j++) {
				if (toAsciiLower(html.charCodeAt(nameStart + j)) !== tagName.charCodeAt(j)) {
					matches = false;
					break;
				}
			}
			if (matches) {
				const next = html.charCodeAt(afterName);
				if (isAsciiWhitespace(next) || next === 0x2f /* / */ || next === 0x3e /* > */) {
					const closeEnd = html.indexOf('>', afterName);
					return closeEnd === -1 ? -1 : closeEnd + 1;
				}
			}
		}
		pos = nameStart;
	}
	return -1;
}

/**
 * Extracts `src` values from HTML `<img>` start tags into `containingImages` in linear time,
 * preserving raw-text element state across inline tokens and skipping HTML comments,
 * declarations, and raw-text elements such as `<script>` and `<style>`.
 */
function collectHtmlImageSources(
	html: string,
	containingImages: Set<string>,
	unescapeAll: (str: string) => string,
	state: HtmlScanState,
): void {
	const len = html.length;
	let i = 0;

	if (state.rawTextTag) {
		const end = findRawTextElementEnd(html, i, state.rawTextTag);
		if (end === -1) {
			return;
		}
		state.rawTextTag = undefined;
		i = end;
	}

	while (i < len) {
		const lt = html.indexOf('<', i);
		if (lt === -1 || lt + 1 >= len) {
			break;
		}

		if (html.startsWith('<!--', lt)) {
			const commentEnd = html.indexOf('-->', lt + 4);
			i = commentEnd === -1 ? len : commentEnd + 3;
			continue;
		}

		if (html.startsWith('<![CDATA[', lt)) {
			const cdataEnd = html.indexOf(']]>', lt + 9);
			i = cdataEnd === -1 ? len : cdataEnd + 3;
			continue;
		}

		const second = html.charCodeAt(lt + 1);
		if (second === 0x21 /* ! */ || second === 0x3f /* ? */ || second === 0x2f /* / */) {
			const tagEnd = html.indexOf('>', lt + 2);
			i = tagEnd === -1 ? len : tagEnd + 1;
			continue;
		}

		if (!isAsciiAlpha(second)) {
			i = lt + 1;
			continue;
		}

		let pos = lt + 1;
		while (pos < len) {
			const ch = html.charCodeAt(pos);
			if (isAsciiWhitespace(ch) || ch === 0x2f /* / */ || ch === 0x3e /* > */) {
				break;
			}
			pos++;
		}
		const tagName = html.slice(lt + 1, pos).toLowerCase();
		const isImg = tagName === 'img';
		let imgSrc: string | undefined;
		let closed = false;

		while (pos < len) {
			while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) {
				pos++;
			}
			if (pos >= len) {
				break;
			}

			const ch = html.charCodeAt(pos);
			if (ch === 0x3e /* > */) {
				pos++;
				closed = true;
				break;
			}
			if (ch === 0x2f /* / */) {
				pos++;
				continue;
			}

			const nameStart = pos;
			while (pos < len) {
				const nc = html.charCodeAt(pos);
				if (isAsciiWhitespace(nc) || nc === 0x3d /* = */ || nc === 0x3e /* > */ || nc === 0x2f /* / */) {
					break;
				}
				pos++;
			}
			if (pos === nameStart) {
				pos++;
				continue;
			}
			const attrName = isImg ? html.slice(nameStart, pos).toLowerCase() : '';

			while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) {
				pos++;
			}

			let value: string | undefined;
			if (pos < len && html.charCodeAt(pos) === 0x3d /* = */) {
				pos++;
				while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) {
					pos++;
				}
				if (pos < len) {
					const quote = html.charCodeAt(pos);
					if (quote === 0x22 /* " */ || quote === 0x27 /* ' */) {
						pos++;
						const valueStart = pos;
						const quoteEnd = html.indexOf(html[pos - 1], pos);
						if (quoteEnd === -1) {
							pos = len;
							break;
						}
						if (isImg && attrName === 'src') {
							value = html.slice(valueStart, quoteEnd);
						}
						pos = quoteEnd + 1;
					} else {
						const valueStart = pos;
						while (pos < len) {
							const vc = html.charCodeAt(pos);
							if (isAsciiWhitespace(vc) || vc === 0x3e /* > */) {
								break;
							}
							pos++;
						}
						if (isImg && attrName === 'src') {
							value = html.slice(valueStart, pos);
						}
					}
				}
			}

			if (isImg && attrName === 'src' && value !== undefined && imgSrc === undefined) {
				imgSrc = value;
			}
		}

		if (closed && isImg && imgSrc) {
			const decoded = decodeHtmlEntities(imgSrc, unescapeAll).trim();
			if (decoded) {
				containingImages.add(decoded);
			}
		}

		if (closed && rawTextElements.has(tagName)) {
			const end = findRawTextElementEnd(html, pos, tagName);
			if (end === -1) {
				state.rawTextTag = tagName;
				return;
			}
			i = end;
		} else {
			i = pos;
		}
	}
}

async function getMarkdownOptions(md: () => MarkdownIt): Promise<MarkdownIt.Options> {
	const hljs = (await import('highlight.js')).default;
	return {
		html: true,
		highlight: (str: string, lang?: string) => {
			lang = normalizeHighlightLang(lang);
			if (lang && hljs.getLanguage(lang)) {
				try {
					return hljs.highlight(str, {
						language: lang,
						ignoreIllegals: true,
					}).value;
				}
				catch (error) { }
			}
			return md().utils.escapeHtml(str);
		}
	};
}

function normalizeHighlightLang(lang: string | undefined) {
	switch (lang?.toLowerCase()) {
		case 'shell':
			return 'sh';

		case 'py3':
			return 'python';

		case 'tsx':
		case 'typescriptreact':
			// Workaround for highlight not supporting tsx: https://github.com/isagalaev/highlight.js/issues/1155
			return 'jsx';

		case 'json5':
		case 'jsonc':
			return 'json';

		case 'c#':
		case 'csharp':
			return 'cs';

		default:
			return lang;
	}
}
