/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './actions/expandAbbreviation.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EmmetSnippetsSchema } from '../common/emmetSnippetsSchema.js';

registerWorkbenchContribution2(EmmetSnippetsSchema.ID, EmmetSnippetsSchema, WorkbenchPhase.AfterRestored);
