/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Parser for Server-Sent Events (SSE) streams according to the HTML specification.
 * @see https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 */

/**
 * Represents an event dispatched from an SSE stream.
 */
export interface ISSEEvent {
	/**
	 * The event type. If not specified, the type is "message".
	 */
	type: string;

	/**
	 * The event data.
	 */
	data: string;

	/**
	 * The last event ID, used for reconnection.
	 */
	id?: string;

	/**
	 * Reconnection time in milliseconds.
	 */
	retry?: number;
}

/**
 * Callback function type for event dispatch.
 */
export type SSEEventHandler = (event: ISSEEvent) => void;

/** Error thrown when an SSE event exceeds the configured size limit. */
export class SSEParserLimitError extends Error {
	constructor() {
		super('SSE event exceeds the configured size limit');
		this.name = 'SSEParserLimitError';
	}
}

export interface ISSEParserOptions {
	/** Maximum number of bytes in one event, including non-empty line endings and excluding the blank dispatch line. */
	maxEventBytes?: number;
}

const enum Chr {
	CR = 13, // '\r'
	LF = 10, // '\n'
	COLON = 58, // ':'
	SPACE = 32, // ' '
}

/**
 * Parser for Server-Sent Events (SSE) streams.
 */
export class SSEParser {
	private dataBuffer = '';
	private eventTypeBuffer = '';
	private currentEventId?: string;
	private lastEventIdBuffer?: string;
	private reconnectionTime?: number;
	private buffer = new Uint8Array(0);
	private bufferedLineBytes = 0;
	private eventBytes = 0;
	private endedOnCR = false;
	private readonly onEventHandler: SSEEventHandler;
	private readonly decoder: TextDecoder;
	private readonly maxEventBytes: number;
	/**
	 * Creates a new SSE parser.
	 * @param onEvent The callback to invoke when an event is dispatched.
	 * @param options Limits for buffered lines and events.
	 */
	constructor(onEvent: SSEEventHandler, options: ISSEParserOptions = {}) {
		this.onEventHandler = onEvent;
		this.decoder = new TextDecoder('utf-8');
		// Preserve the parser's existing behavior unless the caller opts into a resource limit.
		this.maxEventBytes = options.maxEventBytes ?? Number.POSITIVE_INFINITY;
		if (options.maxEventBytes !== undefined && (!Number.isSafeInteger(options.maxEventBytes) || options.maxEventBytes < 0)) {
			throw new RangeError('SSE parser limits must be non-negative safe integers');
		}
	}

	/**
	 * Gets the last event ID received by this parser.
	 */
	public getLastEventId(): string | undefined {
		return this.lastEventIdBuffer;
	}
	/**
	 * Gets the reconnection time in milliseconds, if one was specified by the server.
	 */
	public getReconnectionTime(): number | undefined {
		return this.reconnectionTime;
	}

	/**
	 * Feeds a chunk of the SSE stream to the parser.
	 * @param chunk The chunk to parse as a Uint8Array of UTF-8 encoded data.
	 */
	public feed(chunk: Uint8Array): void {
		if (chunk.length === 0) {
			return;
		}

		let offset = 0;

		// If the data stream was bifurcated between a CR and LF, avoid processing the CR as an extra newline
		if (this.endedOnCR && chunk[0] === Chr.LF) {
			offset++;
			// The previous feed counted the CR. Count the LF too when the CR
			// terminated a non-empty line in the current event.
			if (this.eventBytes > 0) {
				this.assertWithinEventLimit(this.eventBytes + 1);
				this.eventBytes++;
			}
		}
		this.endedOnCR = false;

		// Process complete lines from the buffer
		while (offset < chunk.length) {
			const indexCR = chunk.indexOf(Chr.CR, offset);
			const indexLF = chunk.indexOf(Chr.LF, offset);
			const index = indexCR === -1 ? indexLF : (indexLF === -1 ? indexCR : Math.min(indexCR, indexLF));
			if (index === -1) {
				break;
			}
			const lineBytes = this.bufferedLineBytes + index - offset;
			const lineEndingBytes = chunk[index] === Chr.CR && chunk[index + 1] === Chr.LF ? 2 : 1;
			// The blank line terminates and dispatches an event. It does not add
			// to the event's retained size, which also lets CRLF be split across
			// chunks without delaying dispatch to determine the delimiter length.
			this.assertWithinEventLimit(lineBytes === 0 ? this.eventBytes : this.eventBytes + lineBytes + lineEndingBytes);

			let str = '';
			if (this.bufferedLineBytes > 0) {
				str += this.decoder.decode(this.buffer.subarray(0, this.bufferedLineBytes), { stream: true });
			}
			// Decode the terminator to replace incomplete UTF-8 without resetting stream-wide BOM handling.
			str += this.decoder.decode(chunk.subarray(offset, index + 1), { stream: true }).slice(0, -1);
			this.processLine(str);

			this.buffer = new Uint8Array(0);
			this.bufferedLineBytes = 0;
			this.eventBytes = str.length === 0 ? 0 : this.eventBytes + lineBytes + lineEndingBytes;
			offset = index + lineEndingBytes;
		}

		if (offset < chunk.length) {
			const remainingBytes = chunk.length - offset;
			const bufferedLineBytes = this.bufferedLineBytes + remainingBytes;
			this.assertWithinEventLimit(this.eventBytes + bufferedLineBytes);
			this.ensureBufferCapacity(bufferedLineBytes);
			this.buffer.set(chunk.subarray(offset), this.bufferedLineBytes);
			this.bufferedLineBytes = bufferedLineBytes;
		} else {
			this.endedOnCR = chunk[chunk.length - 1] === Chr.CR;
		}
	}

	private ensureBufferCapacity(requiredBytes: number): void {
		if (requiredBytes <= this.buffer.byteLength) {
			return;
		}

		const capacity = Math.min(this.maxEventBytes, Math.max(requiredBytes, Math.max(64, this.buffer.byteLength * 2)));
		const buffer = new Uint8Array(capacity);
		buffer.set(this.buffer.subarray(0, this.bufferedLineBytes));
		this.buffer = buffer;
	}

	private assertWithinEventLimit(eventBytes: number): void {
		if (eventBytes > this.maxEventBytes) {
			this.reset();
			throw new SSEParserLimitError();
		}
	}

	/**
	 * Processes a single line from the SSE stream.
	 */
	private processLine(line: string): void {
		if (!line.length) {
			this.dispatchEvent();
			return;
		}

		if (line.startsWith(':')) {
			return;
		}

		// Parse the field name and value
		let field: string;
		let value: string;

		const colonIndex = line.indexOf(':');
		if (colonIndex === -1) {
			// Line with no colon - the entire line is the field name, value is empty
			field = line;
			value = '';
		} else {
			// Line with a colon - split into field name and value
			field = line.substring(0, colonIndex);
			value = line.substring(colonIndex + 1);

			// If value starts with a space, remove it
			if (value.startsWith(' ')) {
				value = value.substring(1);
			}
		}

		this.processField(field, value);
	}
	/**
	 * Processes a field with the given name and value.
	 */
	private processField(field: string, value: string): void {
		switch (field) {
			case 'event':
				this.eventTypeBuffer = value;
				break;

			case 'data':
				// Append the value to the data buffer, followed by a newline
				this.dataBuffer += value;
				this.dataBuffer += '\n';
				break;

			case 'id':
				// If the field value doesn't contain NULL, set the last event ID buffer
				if (!value.includes('\0')) {
					this.currentEventId = this.lastEventIdBuffer = value;
				} else {
					this.currentEventId = undefined;
				}
				break;

			case 'retry':
				// If the field value consists only of ASCII digits, set the reconnection time
				if (/^\d+$/.test(value)) {
					this.reconnectionTime = parseInt(value, 10);
				}
				break;

			// Ignore any other fields
		}
	}
	/**
	 * Dispatches the event based on the current buffer states.
	 */
	private dispatchEvent(): void {
		// If the data buffer is empty, reset the buffers and return
		if (this.dataBuffer === '') {
			this.dataBuffer = '';
			this.eventTypeBuffer = '';
			return;
		}

		// If the data buffer's last character is a newline, remove it
		if (this.dataBuffer.endsWith('\n')) {
			this.dataBuffer = this.dataBuffer.substring(0, this.dataBuffer.length - 1);
		}

		// Create and dispatch the event
		const event: ISSEEvent = {
			type: this.eventTypeBuffer || 'message',
			data: this.dataBuffer,
		};

		// Add optional fields if they exist
		if (this.currentEventId !== undefined) {
			event.id = this.currentEventId;
		}

		if (this.reconnectionTime !== undefined) {
			event.retry = this.reconnectionTime;
		}

		// Dispatch the event
		this.onEventHandler(event);

		// Reset the data and event type buffers
		this.reset();
	}

	/**
	 * Resets the parser state.
	 */
	public reset(): void {
		this.dataBuffer = '';
		this.eventTypeBuffer = '';
		this.currentEventId = undefined;
		this.eventBytes = 0;
		this.buffer = new Uint8Array(0);
		this.bufferedLineBytes = 0;
		this.endedOnCR = false;
		// Note: lastEventIdBuffer is not reset as it's used for reconnection
	}
}


