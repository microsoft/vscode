/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Ubuntu bases supported by the Snap manifest and launcher. */
type SnapBase = 'core22' | 'core24' | 'core26';

/**
 * Returns a supported Snap base, defaulting product builds to core24.
 */
export function getSnapBase(value: string | undefined): SnapBase {
	switch (value ?? 'core24') {
		case 'core22': return 'core22';
		case 'core24': return 'core24';
		case 'core26': return 'core26';
		default: throw new Error(`Unsupported Snap base: ${value}`);
	}
}

/**
 * Returns the manifest values that vary by Ubuntu base or target architecture.
 */
export function getSnapcraftConfig(arch: string, base: SnapBase) {
	let snapArchitecture: string;
	let multiarch: string;
	switch (arch) {
		case 'x64':
			snapArchitecture = 'amd64';
			multiarch = 'x86_64-linux-gnu';
			break;
		case 'arm64':
			snapArchitecture = 'arm64';
			multiarch = 'aarch64-linux-gnu';
			break;
		default:
			throw new Error(`Unsupported Snap architecture: ${arch}`);
	}

	// core22 uses Snapcraft's legacy architecture key; newer bases use platforms.
	const architectures = base === 'core22'
		? `architectures:\n  - ${snapArchitecture}`
		: `platforms:\n  ${snapArchitecture}:\n    build-on: [${snapArchitecture}]\n    build-for: [${snapArchitecture}]`;
	// Ubuntu 24.04 and later renamed time64 libraries with a t64 suffix.
	const usesTime64Packages = base !== 'core22';
	return {
		base,
		architectures,
		multiarch,
		asound: usesTime64Packages ? 'libasound2t64' : 'libasound2',
		atkBridge: usesTime64Packages ? 'libatk-bridge2.0-0t64' : 'libatk-bridge2.0-0',
		atk: usesTime64Packages ? 'libatk1.0-0t64' : 'libatk1.0-0',
		atspi: usesTime64Packages ? 'libatspi2.0-0t64' : 'libatspi2.0-0',
		curl: usesTime64Packages ? 'libcurl4t64' : 'libcurl4',
		glut: usesTime64Packages ? 'libglut3.12' : 'freeglut3',
		glib: usesTime64Packages ? 'libglib2.0-0t64' : 'libglib2.0-0',
		gtk: usesTime64Packages ? 'libgtk-3-0t64' : 'libgtk-3-0',
		// The GTK libdecor plugin is not available from the core22 package set.
		decorGtk: usesTime64Packages ? '      - libdecor-0-plugin-1-gtk\n' : '',
		pipewire: usesTime64Packages ? 'libpipewire-0.3-0t64' : 'libpipewire-0.3-0',
	};
}
