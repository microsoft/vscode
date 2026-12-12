/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CSSDataV1, ICSSDataProvider, newCSSDataProvider } from 'vscode-css-languageservice';
import { RequestService } from './requests.js';

export async function fetchDataProviders(dataPaths: string[], requestService: Pick<RequestService, 'getContent'>): Promise<{
	providers: ICSSDataProvider[];
	useDefaultDataProvider: boolean;
}> {
	const datasets = await Promise.all(dataPaths.map(async path => {
		try {
			return parseCSSData(await requestService.getContent(path));
		} catch {
			return undefined;
		}
	}));
	const data = datasets.filter(dataset => dataset !== undefined);
	return {
		providers: data.map(newCSSDataProvider),
		useDefaultDataProvider: data.every(dataset => dataset.useDefaultDataProvider !== false),
	};
}

function parseCSSData(source: string): (CSSDataV1 & { useDefaultDataProvider?: boolean }) | undefined {
	const rawData: Partial<CSSDataV1> & { useDefaultDataProvider?: boolean } = JSON.parse(source);
	if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
		return undefined;
	}
	const entries = [rawData.properties, rawData.atDirectives, rawData.pseudoClasses, rawData.pseudoElements];
	if (entries.some(items => items !== undefined && (!Array.isArray(items) || items.some(item => typeof item?.name !== 'string')))) {
		return undefined;
	}
	return {
		version: rawData.version || 1,
		properties: rawData.properties || [],
		atDirectives: rawData.atDirectives || [],
		pseudoClasses: rawData.pseudoClasses || [],
		pseudoElements: rawData.pseudoElements || [],
		useDefaultDataProvider: rawData.useDefaultDataProvider,
	};
}
