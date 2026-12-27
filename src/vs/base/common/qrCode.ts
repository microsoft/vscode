/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * How many damaged codewords a QR code can recover from: about 7%, 15%, 25% and 30%.
 */
export enum QrCodeErrorCorrection {
	Low = 0,
	Medium = 1,
	Quartile = 2,
	High = 3,
}

/**
 * A QR code symbol (ISO/IEC 18004), without its quiet zone.
 */
export interface IQrCode {
	/** The version, from 1 to 40, which determines the size. */
	readonly version: number;
	/** The number of modules along each side, from 21 to 177. */
	readonly size: number;
	readonly errorCorrection: QrCodeErrorCorrection;
	/** The mask pattern, from 0 to 7. */
	readonly mask: number;
	/** Whether the module in column `x` and row `y` is dark. */
	isDark(x: number, y: number): boolean;
}

export interface IQrCodeOptions {
	/** Defaults to {@link QrCodeErrorCorrection.Medium}. */
	readonly errorCorrection?: QrCodeErrorCorrection;
	/** Forces a mask pattern from 0 to 7 instead of the one that scores best. */
	readonly mask?: number;
}

/**
 * Encodes `text` as UTF-8 bytes in the smallest QR code that holds it.
 * @throws when the text does not fit in a version 40 QR code.
 */
export function encodeQrCode(text: string, options?: IQrCodeOptions): IQrCode {
	const errorCorrection = options?.errorCorrection ?? QrCodeErrorCorrection.Medium;
	const mask = options?.mask;
	if (mask !== undefined && (!Number.isInteger(mask) || mask < 0 || mask > 7)) {
		throw new Error(`Invalid QR code mask: ${mask}`);
	}
	const bytes = new TextEncoder().encode(text);
	const version = smallestVersion(bytes.length, errorCorrection);
	const codewords = addErrorCorrection(dataCodewords(bytes, version, errorCorrection), version, errorCorrection);
	return new QrCodeSymbol(version, errorCorrection, codewords, mask);
}

// Indexed by error correction level, then by version (index 0 is unused). From ISO/IEC 18004 table 9.
const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
	[0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
	[0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
	[0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
	[0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];

const ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
	[0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
	[0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
	[0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
	[0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

/** The two format information bits of each error correction level. */
const FORMAT_LEVEL_BITS: readonly number[] = [0b01, 0b00, 0b11, 0b10];

const MASK_PATTERNS: readonly ((x: number, y: number) => boolean)[] = [
	(x, y) => (x + y) % 2 === 0,
	(_x, y) => y % 2 === 0,
	(x, _y) => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
	(x, y) => (x * y) % 2 + (x * y) % 3 === 0,
	(x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
	(x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

function sizeOf(version: number): number {
	return version * 4 + 17;
}

/** The positions, in both directions, of the alignment pattern centers. */
function alignmentPositions(version: number): number[] {
	if (version === 1) {
		return [];
	}
	const count = Math.floor(version / 7) + 2;
	const last = sizeOf(version) - 7;
	const step = version === 32 ? 26 : Math.ceil((last - 6) / (count - 1) / 2) * 2;
	const positions = [6];
	for (let i = count - 2; i >= 0; i--) {
		positions.push(last - i * step);
	}
	return positions;
}

/** The number of modules that hold codewords and remainder bits, rather than function patterns. */
function dataModuleCount(version: number): number {
	const size = sizeOf(version);
	let count = size * size - 3 * 8 * 8 - 2 * (size - 16) - 31;
	const alignments = alignmentPositions(version).length;
	if (alignments > 0) {
		count -= 25 * (alignments * alignments - 3) - 10 * (alignments - 2);
	}
	if (version >= 7) {
		count -= 36;
	}
	return count;
}

function dataCodewordCount(version: number, errorCorrection: QrCodeErrorCorrection): number {
	return Math.floor(dataModuleCount(version) / 8) - ECC_CODEWORDS_PER_BLOCK[errorCorrection][version] * ERROR_CORRECTION_BLOCKS[errorCorrection][version];
}

function characterCountBits(version: number): number {
	return version <= 9 ? 8 : 16;
}

function smallestVersion(byteCount: number, errorCorrection: QrCodeErrorCorrection): number {
	for (let version = 1; version <= 40; version++) {
		if (4 + characterCountBits(version) + byteCount * 8 <= dataCodewordCount(version, errorCorrection) * 8) {
			return version;
		}
	}
	throw new Error(`Text of ${byteCount} bytes does not fit in a QR code.`);
}

/** Encodes `bytes` as one byte mode segment, terminated and padded to the version's capacity. */
function dataCodewords(bytes: Uint8Array, version: number, errorCorrection: QrCodeErrorCorrection): Uint8Array {
	const capacity = dataCodewordCount(version, errorCorrection);
	const bits: number[] = [];
	const append = (value: number, length: number) => {
		for (let i = length - 1; i >= 0; i--) {
			bits.push((value >>> i) & 1);
		}
	};
	append(0b0100, 4);
	append(bytes.length, characterCountBits(version));
	for (const byte of bytes) {
		append(byte, 8);
	}
	append(0, Math.min(4, capacity * 8 - bits.length));
	append(0, (8 - bits.length % 8) % 8);

	const result = new Uint8Array(capacity);
	let length = 0;
	for (; length * 8 < bits.length; length++) {
		for (let i = 0; i < 8; i++) {
			result[length] = (result[length] << 1) | bits[length * 8 + i];
		}
	}
	for (let pad = 0xEC; length < capacity; length++, pad ^= 0xEC ^ 0x11) {
		result[length] = pad;
	}
	return result;
}

// Exponentials and logarithms of the Galois field GF(2^8) with the QR code's primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let i = 0, value = 1; i < 255; i++) {
	GF_EXP[i] = value;
	GF_LOG[value] = i;
	value <<= 1;
	if (value & 0x100) {
		value ^= 0x11D;
	}
}
for (let i = 255; i < GF_EXP.length; i++) {
	GF_EXP[i] = GF_EXP[i - 255];
}

function gfMultiply(a: number, b: number): number {
	return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** The coefficients, highest degree first, of the Reed-Solomon generator polynomial (x - a^0)...(x - a^(degree-1)), where a is the field's generator 2. */
function generatorPolynomial(degree: number): Uint8Array {
	let polynomial = new Uint8Array([1]);
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(polynomial.length + 1);
		for (let j = 0; j < polynomial.length; j++) {
			next[j] ^= polynomial[j];
			next[j + 1] ^= gfMultiply(polynomial[j], GF_EXP[i]);
		}
		polynomial = next;
	}
	return polynomial;
}

function errorCorrectionCodewords(data: Uint8Array, generator: Uint8Array): Uint8Array {
	const degree = generator.length - 1;
	const remainder = new Uint8Array(data.length + degree);
	remainder.set(data);
	for (let i = 0; i < data.length; i++) {
		const coefficient = remainder[i];
		if (coefficient !== 0) {
			for (let j = 1; j <= degree; j++) {
				remainder[i + j] ^= gfMultiply(generator[j], coefficient);
			}
		}
	}
	return remainder.subarray(data.length);
}

/** Splits the data into blocks, adds each block's error correction codewords and interleaves the result. */
function addErrorCorrection(data: Uint8Array, version: number, errorCorrection: QrCodeErrorCorrection): Uint8Array {
	const blockCount = ERROR_CORRECTION_BLOCKS[errorCorrection][version];
	const eccLength = ECC_CODEWORDS_PER_BLOCK[errorCorrection][version];
	const totalCodewords = Math.floor(dataModuleCount(version) / 8);
	const longBlockCount = totalCodewords % blockCount;
	const shortBlockDataLength = Math.floor(totalCodewords / blockCount) - eccLength;
	const generator = generatorPolynomial(eccLength);

	const dataBlocks: Uint8Array[] = [];
	const eccBlocks: Uint8Array[] = [];
	for (let block = 0, offset = 0; block < blockCount; block++) {
		const length = shortBlockDataLength + (block >= blockCount - longBlockCount ? 1 : 0);
		const blockData = data.subarray(offset, offset + length);
		offset += length;
		dataBlocks.push(blockData);
		eccBlocks.push(errorCorrectionCodewords(blockData, generator));
	}

	const result = new Uint8Array(totalCodewords);
	let length = 0;
	for (let i = 0; i <= shortBlockDataLength; i++) {
		for (const block of dataBlocks) {
			if (i < block.length) {
				result[length++] = block[i];
			}
		}
	}
	for (let i = 0; i < eccLength; i++) {
		for (const block of eccBlocks) {
			result[length++] = block[i];
		}
	}
	return result;
}

class QrCodeSymbol implements IQrCode {

	readonly size: number;
	readonly mask: number;
	private readonly _modules: Uint8Array;
	private readonly _isFunction: Uint8Array;

	constructor(
		readonly version: number,
		readonly errorCorrection: QrCodeErrorCorrection,
		codewords: Uint8Array,
		mask: number | undefined,
	) {
		this.size = sizeOf(version);
		this._modules = new Uint8Array(this.size * this.size);
		this._isFunction = new Uint8Array(this.size * this.size);
		this._drawFunctionPatterns();
		this._placeCodewords(codewords);

		if (mask === undefined) {
			let lowestPenalty = Infinity;
			for (let candidate = 0; candidate < MASK_PATTERNS.length; candidate++) {
				this._applyMask(candidate);
				this._drawFormatBits(candidate);
				const penalty = this._penalty();
				if (penalty < lowestPenalty) {
					lowestPenalty = penalty;
					mask = candidate;
				}
				this._applyMask(candidate);
			}
		}
		this.mask = mask!;
		this._applyMask(this.mask);
		this._drawFormatBits(this.mask);
	}

	isDark(x: number, y: number): boolean {
		return x >= 0 && x < this.size && y >= 0 && y < this.size && this._modules[y * this.size + x] === 1;
	}

	private _setFunction(x: number, y: number, dark: boolean): void {
		this._modules[y * this.size + x] = dark ? 1 : 0;
		this._isFunction[y * this.size + x] = 1;
	}

	private _drawFunctionPatterns(): void {
		const size = this.size;
		for (let i = 0; i < size; i++) {
			this._setFunction(6, i, i % 2 === 0);
			this._setFunction(i, 6, i % 2 === 0);
		}

		// Finder patterns with their light separators.
		for (const [centerX, centerY] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
			for (let dy = -4; dy <= 4; dy++) {
				for (let dx = -4; dx <= 4; dx++) {
					const x = centerX + dx;
					const y = centerY + dy;
					if (x >= 0 && x < size && y >= 0 && y < size) {
						const ring = Math.max(Math.abs(dx), Math.abs(dy));
						this._setFunction(x, y, ring !== 2 && ring !== 4);
					}
				}
			}
		}

		// Alignment patterns, except where they would overlap the finder patterns.
		const positions = alignmentPositions(this.version);
		const last = positions.length - 1;
		for (let i = 0; i <= last; i++) {
			for (let j = 0; j <= last; j++) {
				if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
					continue;
				}
				for (let dy = -2; dy <= 2; dy++) {
					for (let dx = -2; dx <= 2; dx++) {
						this._setFunction(positions[i] + dx, positions[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
					}
				}
			}
		}

		// Reserve the format information modules; they are drawn once the mask is known.
		this._drawFormatBits(0);
		this._drawVersionBits();
	}

	private _drawFormatBits(mask: number): void {
		const data = (FORMAT_LEVEL_BITS[this.errorCorrection] << 3) | mask;
		let remainder = data;
		for (let i = 0; i < 10; i++) {
			remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
		}
		const bits = ((data << 10) | (remainder & 0x3FF)) ^ 0x5412;
		const bit = (i: number) => ((bits >>> i) & 1) === 1;
		const size = this.size;

		// Around the top left finder pattern, skipping the timing patterns.
		for (let i = 0; i <= 5; i++) {
			this._setFunction(8, i, bit(i));
		}
		this._setFunction(8, 7, bit(6));
		this._setFunction(8, 8, bit(7));
		this._setFunction(7, 8, bit(8));
		for (let i = 9; i < 15; i++) {
			this._setFunction(14 - i, 8, bit(i));
		}

		// Split between the top right and bottom left finder patterns.
		for (let i = 0; i < 8; i++) {
			this._setFunction(size - 1 - i, 8, bit(i));
		}
		for (let i = 8; i < 15; i++) {
			this._setFunction(8, size - 15 + i, bit(i));
		}
		this._setFunction(8, size - 8, true);
	}

	private _drawVersionBits(): void {
		if (this.version < 7) {
			return;
		}
		let remainder = this.version;
		for (let i = 0; i < 12; i++) {
			remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1F25);
		}
		const bits = (this.version << 12) | (remainder & 0xFFF);
		for (let i = 0; i < 18; i++) {
			const dark = ((bits >>> i) & 1) === 1;
			const a = this.size - 11 + i % 3;
			const b = Math.floor(i / 3);
			this._setFunction(a, b, dark);
			this._setFunction(b, a, dark);
		}
	}

	/** Places the codewords in two-module-wide columns, zigzagging up and down from the bottom right. */
	private _placeCodewords(codewords: Uint8Array): void {
		const size = this.size;
		const totalBits = codewords.length * 8;
		let bitIndex = 0;
		let upward = true;
		for (let right = size - 1; right >= 1; right -= 2) {
			if (right === 6) {
				right = 5; // Skip the vertical timing pattern.
			}
			for (let step = 0; step < size; step++) {
				const y = upward ? size - 1 - step : step;
				for (let x = right; x >= right - 1; x--) {
					if (!this._isFunction[y * size + x] && bitIndex < totalBits) {
						this._modules[y * size + x] = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
						bitIndex++;
					}
				}
			}
			upward = !upward;
		}
	}

	/** Inverts the data modules the mask selects. Applying the same mask twice restores them. */
	private _applyMask(mask: number): void {
		const pattern = MASK_PATTERNS[mask];
		for (let y = 0; y < this.size; y++) {
			for (let x = 0; x < this.size; x++) {
				if (!this._isFunction[y * this.size + x] && pattern(x, y)) {
					this._modules[y * this.size + x] ^= 1;
				}
			}
		}
	}

	/** Scores how hard the symbol is to read, lower being better, per ISO/IEC 18004 section 7.8.3. */
	private _penalty(): number {
		const size = this.size;
		const dark = (x: number, y: number) => this._modules[y * size + x];
		let penalty = 0;

		for (const horizontal of [true, false]) {
			for (let line = 0; line < size; line++) {
				const at = (i: number) => horizontal ? dark(i, line) : dark(line, i);

				// Runs of five or more modules of the same color.
				let runLength = 1;
				for (let i = 1; i <= size; i++) {
					if (i < size && at(i) === at(i - 1)) {
						runLength++;
					} else {
						if (runLength >= 5) {
							penalty += 3 + runLength - 5;
						}
						runLength = 1;
					}
				}

				// Patterns that look like a finder pattern: dark, light, three dark, light, dark, with four light modules on one side.
				// Modules beyond the edge count as light, like the quiet zone.
				const padded = (i: number) => i < 0 || i >= size ? 0 : at(i);
				for (let start = -4; start + 7 <= size + 4; start++) {
					if (padded(start) === 1 && padded(start + 1) === 0 && padded(start + 2) === 1 && padded(start + 3) === 1
						&& padded(start + 4) === 1 && padded(start + 5) === 0 && padded(start + 6) === 1) {
						for (const side of [-4, 7]) {
							if (padded(start + side) === 0 && padded(start + side + 1) === 0 && padded(start + side + 2) === 0 && padded(start + side + 3) === 0) {
								penalty += 40;
							}
						}
					}
				}
			}
		}

		// Blocks of two by two modules of the same color.
		for (let y = 0; y < size - 1; y++) {
			for (let x = 0; x < size - 1; x++) {
				const color = dark(x, y);
				if (color === dark(x + 1, y) && color === dark(x, y + 1) && color === dark(x + 1, y + 1)) {
					penalty += 3;
				}
			}
		}

		// Imbalance between dark and light modules, in steps of five percent.
		let darkCount = 0;
		for (const value of this._modules) {
			darkCount += value;
		}
		const total = size * size;
		penalty += Math.floor(Math.abs(darkCount * 20 - total * 10) / total) * 10;
		return penalty;
	}
}
