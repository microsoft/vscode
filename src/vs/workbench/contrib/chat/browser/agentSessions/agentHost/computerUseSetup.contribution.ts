/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { ComputerUseAvailabilityContextKeyContribution, ComputerUseSetupService, EnableComputerUseAction, IComputerUseSetupService, TurnOnComputerUseAction } from './computerUseSetup.js';

registerSingleton(IComputerUseSetupService, ComputerUseSetupService, InstantiationType.Delayed);
registerAction2(TurnOnComputerUseAction);
registerAction2(EnableComputerUseAction);
registerWorkbenchContribution2(ComputerUseAvailabilityContextKeyContribution.ID, ComputerUseAvailabilityContextKeyContribution, WorkbenchPhase.AfterRestored);
