/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cpSync, globSync } from 'node:fs';
import { join } from 'node:path';

for (const file of globSync(['src/package.json', 'src/**/*.tiktoken'])) {
	cpSync(file, join('dist', file));
}
