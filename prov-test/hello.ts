export function add(a: number, b: number): number {
	return a + b;
}
export function subtract(a: number, b: number): number {
	return a - b;
}
export function multiply(a: number, b: number): number {
	return a * b;
}
export function divide(a: number, b: number): number {
	return a / b;
}
export function greet(name: string): string {
	return `Hello, ${name}!`;
}
export function isEven(value: number): boolean {
	return value % 2 === 0;
}
export const square = (value: number): number => value * value;
export const negate = (value: number): number => -value;
