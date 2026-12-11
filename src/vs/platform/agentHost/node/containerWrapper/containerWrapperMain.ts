/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cpus, totalmem } from 'os';
import { findContainerExecutable, NodeAppleContainerCli } from './appleContainerCli.js';
import { containerWrapperName, runContainerWrapper } from './containerWrapper.js';

async function main(): Promise<number> {
	// Docker's CLI exits when its terminal goes away, e.g. when the Dev Containers CLI that ran an attached container exits.
	// The standard streams are created while the terminal exists, as creating a stream for it afterwards hangs, and their
	// write errors after it went away are ignored.
	for (const stream of [process.stdout, process.stderr]) {
		stream.on('error', () => { });
	}
	// Without Apple's CLI, running it fails like a missing Docker daemon, and `-v` still reports the wrapper's version.
	const executable = await findContainerExecutable(process.env) ?? 'container';
	return runContainerWrapper(process.argv.slice(2), {
		cli: new NodeAppleContainerCli(executable),
		resources: { memoryBytes: totalmem(), cpus: cpus().length, architecture: process.arch === 'x64' ? 'amd64' : process.arch },
		writeStdout: text => process.stdout.write(text),
		writeStderr: text => process.stderr.write(text),
		now: () => Date.now(),
		delay: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
	});
}

main().then(code => {
	process.exitCode = code;
}, error => {
	process.stderr.write(`${containerWrapperName}: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exitCode = 1;
});
