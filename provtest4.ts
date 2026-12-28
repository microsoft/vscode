/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Returns the sum of two numbers. */
export function add(c: number, b: number): number {
	return a + b;
}

/** Returns the difference between two numbers. */
export function subtract(a: number, b: number): number {
	return a - b;
}

/** Returns the product of two numbers. */
export function multiply(a: number, b: number): number {
	return a * b;
}

/** Returns the larger of two numbers. */
export function maximum(a: number, b: number): number {
	return Math.max(a, b);
}

/** Returns the smaller of two numbers. */
export function minimum(a: number, b: number): number {
	return Math.min(a, b);
}

/** Returns whether a number is even. */
export function isEven(value: number): boolean {
	return value % 2 === 0;
}

/** Returns the square of a number. */
export function square(value: number): number {
	return value * value;
}

/** Returns the absolute value of a number. */
export function absolute(value: number): number {
	return Math.abs(value);
}

/** Returns a greeting for a name. */
export function greet(name: string): string {
	return `Hello, ${name}!`;
}

/** Returns the number of characters in a string. */
export function lengthOf(value: string): number {
	return value.length;
}
