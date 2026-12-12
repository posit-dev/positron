/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { withUnscaledDensity } from '../../browser/modalDialogs/imageDensity.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// IEND's CRC is fixed, so it checks that chunks are written with valid CRCs.
const IEND = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

function uint32(value: number): number[] {
	return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function uint16(value: number): number[] {
	return [(value >>> 8) & 0xff, value & 0xff];
}

/** A chunk with a placeholder CRC; the code under test only checks CRCs it writes. */
function pngChunk(type: string, data: number[]): number[] {
	return [...uint32(data.length), ...[...type].map(c => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
}

function png(pixelsPerMeter?: number): string {
	const bytes = [
		...PNG_SIGNATURE,
		...pngChunk('IHDR', [...uint32(4), ...uint32(3), 8, 6, 0, 0, 0]),
		...(pixelsPerMeter === undefined ? [] : pngChunk('pHYs', [...uint32(pixelsPerMeter), ...uint32(pixelsPerMeter), 1])),
		...pngChunk('IDAT', [1, 2, 3]),
		...IEND,
	];
	return dataUri('image/png', bytes);
}

function jpeg(dpi?: number): string {
	const app0 = dpi === undefined ? [] : [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 1, ...uint16(dpi), ...uint16(dpi), 0, 0];
	return dataUri('image/jpeg', [0xff, 0xd8, ...app0, 0xff, 0xda, 9, 9, 0xff, 0xd9]);
}

function dataUri(mimeType: string, bytes: number[]): string {
	return `data:${mimeType};base64,${encodeBase64(VSBuffer.wrap(Uint8Array.from(bytes)))}`;
}

function bytesOf(uri: string): Uint8Array {
	return decodeBase64(uri.slice(uri.indexOf(',') + 1)).buffer;
}

/** The chunk types in order, and the pHYs chunk's x density, unit, and whether its CRC is valid. */
function pngSummary(uri: string) {
	const bytes = bytesOf(uri);
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	const types: string[] = [];
	let phys: { x: number; unit: number; crc: number } | undefined;
	for (let offset = 8; offset < bytes.length;) {
		const length = view.getUint32(offset);
		const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
		types.push(type);
		if (type === 'pHYs') {
			phys = { x: view.getUint32(offset + 8), unit: bytes[offset + 16], crc: view.getUint32(offset + 17) };
		}
		offset += 12 + length;
	}
	return { types, phys };
}

function jfifDensity(uri: string) {
	const bytes = bytesOf(uri);
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	return { marker: view.getUint16(2), units: bytes[13], x: view.getUint16(14), y: view.getUint16(16), end: [...bytes.subarray(-6)] };
}

describe('withUnscaledDensity', () => {
	it('divides a PNG density by the scale, in place of the old chunk', () => {
		// 400 dpi is 15748 pixels per meter.
		const drawn = png(15748);
		expect(pngSummary(withUnscaledDensity(drawn, drawn, 2))).toEqual({
			types: ['IHDR', 'pHYs', 'IDAT', 'IEND'],
			phys: { x: 7874, unit: 1, crc: 0x6ed0753e },
		});
	});

	it('writes the unscaled density into a resized PNG that has none', () => {
		expect(pngSummary(withUnscaledDensity(png(15748), png(), 2)).phys?.x).toBe(7874);
	});

	it('leaves the image alone when the drawn PNG records no density', () => {
		const resized = png();
		expect(withUnscaledDensity(png(), resized, 2)).toBe(resized);
	});

	it('divides a JPEG density by the scale', () => {
		const drawn = jpeg(400);
		expect(jfifDensity(withUnscaledDensity(drawn, drawn, 2))).toMatchObject({ marker: 0xffe0, units: 1, x: 200, y: 200 });
	});

	it('adds a JFIF header to a resized JPEG that has none', () => {
		expect(jfifDensity(withUnscaledDensity(jpeg(400), jpeg(), 0.5))).toEqual({
			marker: 0xffe0, units: 1, x: 800, y: 800, end: [0xff, 0xda, 9, 9, 0xff, 0xd9],
		});
	});

	it('leaves images that are not PNG or JPEG data URIs alone', () => {
		expect(withUnscaledDensity('file:///plot.png', png(), 2)).toBe(png());
		expect(withUnscaledDensity(png(15748), jpeg(), 2)).toBe(jpeg());
	});
});
