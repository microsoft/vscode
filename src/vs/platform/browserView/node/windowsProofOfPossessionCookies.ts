/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type koffiModule from 'koffi';
import { IProofOfPossessionCookie } from '../common/browserWebSso.js';

type Koffi = typeof koffiModule;
type Pointer = bigint | null;

const CLSID_ProofOfPossessionCookieInfoManager = 'A9927F85-A304-4390-8B23-A75F1C668600';
const IID_IProofOfPossessionCookieInfoManager = 'CDAECE56-4EDF-43DF-B113-88E4556FA1BB';
const CLSCTX_INPROC_SERVER = 0x1;
const COINIT_MULTITHREADED = 0x0;
const IUnknownReleaseSlot = 2;
const GetCookieInfoForUriSlot = 3;

export interface IProofOfPossessionCookieResult {
	readonly stage: 'CoCreateInstance' | 'GetCookieInfoForUri';
	readonly hresult: number;
	readonly cookies: readonly IProofOfPossessionCookie[];
}

function toGuid(value: string) {
	const hex = value.replace(/-/g, '');
	return {
		data1: parseInt(hex.slice(0, 8), 16),
		data2: parseInt(hex.slice(8, 12), 16),
		data3: parseInt(hex.slice(12, 16), 16),
		data4: Array.from({ length: 8 }, (_, i) => parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16)),
	};
}

/**
 * Calls the Windows web account API that browsers use for Microsoft Entra single sign-on,
 * `IProofOfPossessionCookieInfoManager::GetCookieInfoForUri`. Calls block the current thread.
 */
export class WindowsProofOfPossessionCookieReader {

	static async create(): Promise<WindowsProofOfPossessionCookieReader> {
		return new WindowsProofOfPossessionCookieReader((await import('koffi')).default);
	}

	/** The result of initializing COM on this thread, for diagnostics. */
	readonly coInitializeResult: number;

	private readonly coCreateInstance: (clsid: object, outer: null, context: number, iid: object, instance: Pointer[]) => number;
	private readonly coTaskMemFree: (memory: Pointer) => void;
	private readonly cookieInfoType: ReturnType<Koffi['struct']>;
	private readonly getCookieInfoForUriType: ReturnType<Koffi['proto']>;
	private readonly releaseType: ReturnType<Koffi['proto']>;

	private constructor(private readonly koffi: Koffi) {
		const ole32 = koffi.load('ole32.dll');
		const guid = koffi.struct({ data1: 'uint32_t', data2: 'uint16_t', data3: 'uint16_t', data4: koffi.array('uint8_t', 8) });
		const coInitializeEx = ole32.func('__stdcall', 'CoInitializeEx', 'int32_t', ['void *', 'uint32_t']);
		this.coCreateInstance = ole32.func('__stdcall', 'CoCreateInstance', 'int32_t', [koffi.pointer(guid), 'void *', 'uint32_t', koffi.pointer(guid), koffi.out(koffi.pointer('void *'))]);
		this.coTaskMemFree = ole32.func('__stdcall', 'CoTaskMemFree', 'void', ['void *']);
		this.cookieInfoType = koffi.struct({ name: 'void *', data: 'void *', flags: 'uint32_t', p3pHeader: 'void *' });
		this.getCookieInfoForUriType = koffi.proto('__stdcall', null, 'int32_t', ['void *', 'str16', koffi.out(koffi.pointer('uint32_t')), koffi.out(koffi.pointer('void *'))]);
		this.releaseType = koffi.proto('__stdcall', null, 'uint32_t', ['void *']);
		// RPC_E_CHANGED_MODE still allows in-process calls from this thread's existing apartment.
		this.coInitializeResult = coInitializeEx(null, COINIT_MULTITHREADED);
	}

	getCookieInfoForUri(uri: string): IProofOfPossessionCookieResult {
		const instance: Pointer[] = [null];
		const createResult = this.coCreateInstance(toGuid(CLSID_ProofOfPossessionCookieInfoManager), null, CLSCTX_INPROC_SERVER, toGuid(IID_IProofOfPossessionCookieInfoManager), instance);
		const manager = instance[0];
		if (createResult < 0 || !manager) {
			return { stage: 'CoCreateInstance', hresult: createResult, cookies: [] };
		}
		try {
			const methods: bigint[] = this.koffi.decode(this.koffi.decode(manager, 'void *'), 'void *', GetCookieInfoForUriSlot + 1);
			const count: number[] = [0];
			const cookieInfo: Pointer[] = [null];
			const hresult: number = this.koffi.call(methods[GetCookieInfoForUriSlot], this.getCookieInfoForUriType, manager, uri, count, cookieInfo);
			return { stage: 'GetCookieInfoForUri', hresult, cookies: this.readCookies(cookieInfo[0], hresult < 0 ? 0 : count[0]) };
		} finally {
			const methods: bigint[] = this.koffi.decode(this.koffi.decode(manager, 'void *'), 'void *', IUnknownReleaseSlot + 1);
			this.koffi.call(methods[IUnknownReleaseSlot], this.releaseType, manager);
		}
	}

	private readCookies(array: Pointer, count: number): IProofOfPossessionCookie[] {
		if (!array) {
			return [];
		}
		const cookies: IProofOfPossessionCookie[] = [];
		const entries: { name: Pointer; data: Pointer; p3pHeader: Pointer }[] = count ? this.koffi.decode(array, this.cookieInfoType, count) : [];
		try {
			for (const entry of entries) {
				if (entry.name && entry.data) {
					cookies.push({ name: this.koffi.decode.string16(entry.name), data: this.koffi.decode.string16(entry.data) });
				}
			}
		} finally {
			for (const entry of entries) {
				this.coTaskMemFree(entry.name);
				this.coTaskMemFree(entry.data);
				this.coTaskMemFree(entry.p3pHeader);
			}
			this.coTaskMemFree(array);
		}
		return cookies;
	}
}
