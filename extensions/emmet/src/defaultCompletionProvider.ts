/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import jsTokens from 'js-tokens';
import { Node, Stylesheet } from 'EmmetFlatNode';
import { isValidLocationForEmmetAbbreviation, getSyntaxFromArgs } from './abbreviationActions';
import { getEmmetHelper, getMappingForIncludedLanguages, parsePartialStylesheet, getEmmetConfiguration, getEmmetMode, isStyleSheet, getFlatNode, allowedMimeTypesInScriptTag, toLSTextDocument, getHtmlFlatNode, getEmbeddedCssNodeIfAny } from './util';
import { Range as LSRange } from 'vscode-languageserver-textdocument';
import { getRootNode } from './parseDocument';

export class DefaultCompletionItemProvider implements vscode.CompletionItemProvider {

	private lastCompletionType: string | undefined;

	public provideCompletionItems(document: vscode.TextDocument, position: vscode.Position, _: vscode.CancellationToken, context: vscode.CompletionContext): Thenable<vscode.CompletionList | undefined> | undefined {
		const completionResult = this.provideCompletionItemsInternal(document, position, context);
		if (!completionResult) {
			this.lastCompletionType = undefined;
			return;
		}

		return completionResult.then(completionList => {
			if (!completionList || !completionList.items.length) {
				this.lastCompletionType = undefined;
				return completionList;
			}
			const item = completionList.items[0];
			const expandedText = item.documentation ? item.documentation.toString() : '';

			if (expandedText.startsWith('<')) {
				this.lastCompletionType = 'html';
			} else if (expandedText.indexOf(':') > 0 && expandedText.endsWith(';')) {
				this.lastCompletionType = 'css';
			} else {
				this.lastCompletionType = undefined;
			}
			return completionList;
		});
	}

	private provideCompletionItemsInternal(document: vscode.TextDocument, position: vscode.Position, context: vscode.CompletionContext): Thenable<vscode.CompletionList | undefined> | undefined {
		const emmetConfig = vscode.workspace.getConfiguration('emmet');
		const excludedLanguages = emmetConfig.excludeLanguages ? emmetConfig.excludeLanguages : [];
		if (excludedLanguages.includes(document.languageId)) {
			return;
		}

		const mappedLanguages = getMappingForIncludedLanguages();
		const isSyntaxMapped = mappedLanguages[document.languageId] ? true : false;
		const emmetMode = getEmmetMode((isSyntaxMapped ? mappedLanguages[document.languageId] : document.languageId), mappedLanguages, excludedLanguages);

		if (!emmetMode
			|| emmetConfig.showExpandedAbbreviation === 'never'
			|| ((isSyntaxMapped || emmetMode === 'jsx') && emmetConfig.showExpandedAbbreviation !== 'always')) {
			return;
		}

		let syntax = emmetMode;

		let validateLocation = syntax === 'html' || syntax === 'jsx' || syntax === 'xml';
		let rootNode: Node | undefined;
		let currentNode: Node | undefined;

		const lsDoc = toLSTextDocument(document);
		position = document.validatePosition(position);

		// Don't show completions if there's a comment at the beginning of the line
		const lineRange = new vscode.Range(position.line, 0, position.line, position.character);
		if (document.getText(lineRange).trimStart().startsWith('//')) {
			return;
		}

		const helper = getEmmetHelper();
		if (syntax === 'html') {
			if (context.triggerKind === vscode.CompletionTriggerKind.TriggerForIncompleteCompletions) {
				switch (this.lastCompletionType) {
					case 'html':
						validateLocation = false;
						break;
					case 'css':
						validateLocation = false;
						syntax = 'css';
						break;
					default:
						break;
				}
			}
			if (validateLocation) {
				const positionOffset = document.offsetAt(position);
				const emmetRootNode = getRootNode(document, true);
				const foundNode = getHtmlFlatNode(document.getText(), emmetRootNode, positionOffset, false);
				if (foundNode) {
					if (foundNode.name === 'script') {
						const typeNode = foundNode.attributes.find(attr => attr.name.toString() === 'type');
						if (typeNode) {
							const typeAttrValue = typeNode.value.toString();
							if (typeAttrValue === 'application/javascript' || typeAttrValue === 'text/javascript') {
								if (!getSyntaxFromArgs({ language: 'javascript' })) {
									return;
								} else {
									validateLocation = false;
								}
							}
							else if (allowedMimeTypesInScriptTag.includes(typeAttrValue)) {
								validateLocation = false;
							}
						} else {
							return;
						}
					}
					else if (foundNode.name === 'style') {
						syntax = 'css';
						validateLocation = false;
					} else {
						const styleNode = foundNode.attributes.find(attr => attr.name.toString() === 'style');
						if (styleNode && styleNode.value.start <= positionOffset && positionOffset <= styleNode.value.end) {
							syntax = 'css';
							validateLocation = false;
						}
					}
				}
			}
		}

		const expandOptions = isStyleSheet(syntax) ?
			{ lookAhead: false, syntax: 'stylesheet' } :
			{ lookAhead: true, syntax: 'markup' };
		const extractAbbreviationResults = helper.extractAbbreviation(lsDoc, position, expandOptions);
		if (!extractAbbreviationResults || !helper.isAbbreviationValid(syntax, extractAbbreviationResults.abbreviation)) {
			return;
		}

		const offset = document.offsetAt(position);
		if (isStyleSheet(document.languageId) && context.triggerKind !== vscode.CompletionTriggerKind.TriggerForIncompleteCompletions) {
			validateLocation = true;
			const usePartialParsing = vscode.workspace.getConfiguration('emmet').optimizeStylesheetParsing === true;
			rootNode = usePartialParsing && document.lineCount > 1000 ? parsePartialStylesheet(document, position) : <Stylesheet>getRootNode(document, true);
			if (!rootNode) {
				return;
			}
			currentNode = getFlatNode(rootNode, offset, true);
		}

		// Fix for https://github.com/microsoft/vscode/issues/107578
		// Validate location if syntax is of styleSheet type to ensure that location is valid for emmet abbreviation.
		// For an html document containing a <style> node, compute the embeddedCssNode and fetch the flattened node as currentNode.
		if (!isStyleSheet(document.languageId) && isStyleSheet(syntax) && context.triggerKind !== vscode.CompletionTriggerKind.TriggerForIncompleteCompletions) {
			validateLocation = true;
			rootNode = getRootNode(document, true);
			if (!rootNode) {
				return;
			}
			const flatNode = getFlatNode(rootNode, offset, true);
			const embeddedCssNode = getEmbeddedCssNodeIfAny(document, flatNode, position);
			currentNode = getFlatNode(embeddedCssNode, offset, true);
		}

		if (validateLocation && !isValidLocationForEmmetAbbreviation(document, rootNode, currentNode, syntax, offset, toRange(extractAbbreviationResults.abbreviationRange))) {
			return;
		}

		let isNoisePromise: Thenable<boolean> = Promise.resolve(false);

		// Fix for https://github.com/microsoft/vscode/issues/32647
		// Check for document symbols in js/ts/jsx/tsx and avoid triggering emmet for abbreviations of the form symbolName.sometext
		// Presence of > or * or + in the abbreviation denotes valid abbreviation that should trigger emmet
		if (!isStyleSheet(syntax) && (document.languageId === 'javascript' || document.languageId === 'javascriptreact' || document.languageId === 'typescript' || document.languageId === 'typescriptreact')) {
			if (isInNamedImportOrModulePath(lsDoc.getText(), offset, document.languageId)) {
				return;
			}

			const abbreviation: string = extractAbbreviationResults.abbreviation;
			// For the second condition, we don't want abbreviations that have [] characters but not ='s in them to expand
			// In turn, users must explicitly expand abbreviations of the form Component[attr1 attr2], but it means we don't try to expand a[i].
			if (abbreviation.startsWith('this.') || /\[[^\]=]*\]/.test(abbreviation)) {
				isNoisePromise = Promise.resolve(true);
			} else {
				isNoisePromise = vscode.commands.executeCommand<vscode.SymbolInformation[] | undefined>('vscode.executeDocumentSymbolProvider', document.uri).then(symbols => {
					return !!symbols && symbols.some(x => abbreviation === x.name || (abbreviation.startsWith(x.name + '.') && !/>|\*|\+/.test(abbreviation)));
				});
			}
		}

		return isNoisePromise.then((isNoise): vscode.CompletionList | undefined => {
			if (isNoise) {
				return undefined;
			}

			const config = getEmmetConfiguration(syntax!);
			const result = helper.doComplete(toLSTextDocument(document), position, syntax, config);

			const newItems: vscode.CompletionItem[] = [];
			if (result && result.items) {
				result.items.forEach((item: any) => {
					const newItem = new vscode.CompletionItem(item.label);
					newItem.documentation = item.documentation;
					newItem.detail = item.detail;
					newItem.insertText = new vscode.SnippetString(item.textEdit.newText);
					const oldrange = item.textEdit.range;
					newItem.range = new vscode.Range(oldrange.start.line, oldrange.start.character, oldrange.end.line, oldrange.end.character);

					newItem.filterText = item.filterText;
					newItem.sortText = item.sortText;

					if (emmetConfig.showSuggestionsAsSnippets === true) {
						newItem.kind = vscode.CompletionItemKind.Snippet;
					}
					newItems.push(newItem);
				});
			}

			return new vscode.CompletionList(newItems, true);
		});
	}
}

/** Stop at the cursor so that auto-inserted closing quotes and braces are ignored. */
function isInNamedImportOrModulePath(text: string, offset: number, languageId: string): boolean {
	// A short suffix can rule out both contexts, but cannot tell us whether this is JSX text.
	const recent = text.slice(Math.max(0, offset - 500), offset);
	const quote = Math.max(recent.lastIndexOf('\''), recent.lastIndexOf('"'));
	// A string can cross a line break only with a backslash continuation.
	const possiblePath = quote >= 0 && /\b(?:import|from|require)\b/.test(recent.slice(0, quote))
		&& (recent.lastIndexOf('\n') < quote || recent.includes('\\', quote));
	// Let the tokenizer handle comments and quoted names, which can contain '}' or ';'.
	const possibleNames = recent.includes('{') && /\bimport\b[^;{}'"]*(?:\/[*/]|\{[^;}]*(?:['"/]|$))/.test(recent);
	if (!possiblePath && !possibleNames) {
		return false;
	}

	// Start in a known lexical context. If the prefix is too large to tokenize on
	// a keystroke, keep completions available instead of guessing at a boundary.
	if (offset > 100_000) {
		return false;
	}

	let prefix = text.slice(0, offset);
	if (languageId === 'typescriptreact') {
		prefix = maskTsxTypeParameters(prefix);
	}

	let end = 0;
	let previous: string | undefined;
	let groupDepth = 0;
	let optionalRequire = false;
	let inDeclaration = false;
	let importClause: 'beforeList' | 'inList' | undefined;
	let expectsPath = false;
	const tokens = languageId === 'typescript' ? jsTokens(prefix) : jsTokens(prefix, { jsx: true });
	for (const token of tokens) {
		end += token.value.length;
		if (end === offset) {
			return (importClause === 'inList' && token.type === 'IdentifierName')
				|| (expectsPath && token.type === 'StringLiteral' && !token.closed);
		}

		if (isTrivia(token.type)) {
			continue;
		}

		// Exclude property names such as obj.require and obj?.import.
		const isMember = previous === '.' || previous === '?.';
		const value = isMember && token.type === 'IdentifierName' ? '' : token.value;

		// Named imports can include keywords and quoted names. Skip them until the closing brace.
		if (importClause === 'inList' && (token.type === 'IdentifierName' || token.type === 'StringLiteral' || value === ',')) {
			continue;
		}

		// Allow a type modifier or default binding before the list. Other punctuation
		// ends the clause, including the '(' in import() and the '.' in import.meta.
		if (token.type === 'IdentifierName' && value === 'import') {
			importClause = 'beforeList';
		} else if (token.type !== 'IdentifierName' && value !== ',') {
			const opensList = value === '{' && (previous === 'import' || previous === 'type' || previous === ',');
			importClause = importClause === 'beforeList' && opensList ? 'inList' : undefined;
		}

		if (value === 'import' || value === 'export') {
			inDeclaration = true;
		} else if (value === ';' || value === '(' || value === '=' || (expectsPath && token.type === 'StringLiteral')) {
			inDeclaration = false;
		}

		// Unwrap grouping parentheses around require. A call such as f(require) must keep its own callee.
		if (value === ')' && previous === 'require' && groupDepth > 0) {
			groupDepth--;
			continue;
		}

		if (value === '(') {
			const isGroup = previous === undefined || /[([{=,:;?&|+*/%~^-]$/.test(previous)
				|| /^(?:=>|return|await|yield|void|typeof|throw|case|default)$/.test(previous);
			groupDepth = isGroup ? groupDepth + 1 : 0;
			expectsPath = previous === 'import' || previous === 'require' || optionalRequire || (previous === '(' && expectsPath);
		} else {
			if (value !== 'require') {
				groupDepth = 0;
			}
			expectsPath = value === 'import' || (value === 'from' && inDeclaration);
		}
		optionalRequire = previous === 'require' && value === '?.';
		previous = value;
	}
	return false;
}

function isTrivia(type: string): boolean {
	return type === 'WhiteSpace' || type === 'LineTerminatorSequence' || type === 'SingleLineComment' || type === 'MultiLineComment';
}

// Limit the extra work per ambiguous '<' while typing.
const maxTypeLookahead = 500;

/** Mask type delimiters without losing the tokenizer's enclosing JSX or template context. */
function maskTsxTypeParameters(prefix: string): string {
	// Match <List< for a component or the start of <T,>, <T = U> or <T extends U>.
	const candidates = /<[$.\p{ID_Continue}-]+\s*<|<\s*(?:const\s+)?[$_\p{ID_Start}][$\p{ID_Continue}]*(?:\s*[,=]|\s+extends\b(?!\s*[=>-]))/gu;
	let result = '';
	let start = 0;
	for (const match of prefix.matchAll(candidates)) {
		if (match.index < start) {
			continue;
		}
		const head = match[0];
		const component = head.endsWith('<');
		const open = component ? match.index + head.length - 1 : match.index;
		let end = open + 1;
		if (component) {
			const close = findTypeListEnd(prefix, open);
			if (close === -1) {
				continue;
			}
			end = close + 1;
		} else if (head.endsWith('extends')) {
			// A constraint can look like JSX boolean attributes (<div extends hidden>).
			const close = findTypeListEnd(prefix, open);
			if (close === -1) {
				// Only assume an unfinished constraint if we scanned all the way to the cursor.
				if (prefix.length - end > maxTypeLookahead) {
					continue;
				}
			} else if (!startsArrowParameters(prefix, close + 1)) {
				continue;
			}
		}

		// Keep offsets and the contents of strings, comments and expressions intact.
		result += prefix.slice(start, open) + prefix.slice(open, end).replace(/[<>]/g, ' ');
		start = end;
	}
	return result + prefix.slice(start);
}

/** Skip strings, comments and function arrows when matching nested type arguments. */
function findTypeListEnd(text: string, open: number): number {
	let depth = 1;
	let position = open + 1;
	for (const { type, value } of jsTokens(text.slice(position, position + maxTypeLookahead))) {
		if (type === 'Punctuator' && value !== '=>') {
			for (let i = 0; i < value.length; i++) {
				if (value[i] === '<') {
					depth++;
				} else if (value[i] === '>' && --depth === 0) {
					return position + i;
				}
			}
		}
		position += value.length;
	}
	return -1;
}

/** Distinguish arrow parameters from parenthesized JSX text after an 'extends' attribute. */
function startsArrowParameters(text: string, start: number): boolean {
	let depth: number | undefined;
	let hasTypeOrDefault = false;
	let previousReturnToken: string | undefined;
	const end = start + maxTypeLookahead;
	for (const { type, value } of jsTokens(text.slice(start, end), { jsx: true })) {
		if (isTrivia(type)) {
			continue;
		}
		if (depth === undefined) {
			if (value !== '(') {
				return false;
			}
			depth = 1;
		} else if (depth === 0) {
			// After the matching ')', require an arrow or an import() in a return type.
			if (value === '=>' || (previousReturnToken === 'import' && value === '(')) {
				return true;
			}
			if (previousReturnToken === undefined && value !== ':') {
				return false;
			}
			previousReturnToken = value;
		} else if (type !== 'Punctuator') {
			continue;
		} else if (value === '(') {
			depth++;
		} else if (value === ')') {
			depth--;
		} else if (value === ':' || value === '=') {
			hasTypeOrDefault = true;
		}
	}

	// An import in a parameter type or default can precede the closing parenthesis.
	return end >= text.length && depth !== undefined && depth > 0 && hasTypeOrDefault;
}

function toRange(lsRange: LSRange) {
	return new vscode.Range(lsRange.start.line, lsRange.start.character, lsRange.end.line, lsRange.end.character);
}
