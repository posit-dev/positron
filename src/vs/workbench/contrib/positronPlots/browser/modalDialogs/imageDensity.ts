/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';

/**
 * An image's physical density: pixels per `unit` across and down. PNG stores it per meter
 * (the `pHYs` chunk), and JPEG per inch or per centimeter (the JFIF header).
 */
interface ImageDensity {
	x: number;
	y: number;
	unit: 'meter' | 'inch' | 'centimeter';
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_PHYS_UNIT_METER = 1;
const JFIF_UNITS = { inch: 1, centimeter: 2 } as const;
const JFIF_MAX_DENSITY = 0xffff;

/**
 * Gives a scaled plot's image the density it would have at scale 1.
 *
 * A runtime draws a scaled plot at a pixel ratio `scale` times larger, and matplotlib and R's
 * ragg record that ratio in the image's density, so a 2x image claims twice the DPI. Word and
 * PowerPoint size an image by its DPI, so they would insert it at half the size, which undoes
 * the scale. This reads the density of the image the runtime drew and writes it, divided by
 * `scale`, into `uri`, which is that image or a resized copy of it (which has lost the density).
 *
 * @param drawnUri The image as the runtime drew it.
 * @param uri The image to save: `drawnUri` or a resized copy of it.
 * @param scale The scale the plot was drawn at.
 * @returns `uri` with the unscaled density, or `uri` unchanged if the drawn image records no
 * density or isn't a base64 PNG or JPEG data URI.
 */
export function withUnscaledDensity(drawnUri: string, uri: string, scale: number): string {
	const drawn = parseDataUri(drawnUri);
	const target = parseDataUri(uri);
	if (!drawn || !target || drawn.mimeType !== target.mimeType) {
		return uri;
	}
	const isPng = drawn.mimeType === 'image/png';
	const density = isPng ? readPngDensity(drawn.bytes) : readJpegDensity(drawn.bytes);
	if (!density) {
		return uri;
	}
	const unscaled = { ...density, x: density.x / scale, y: density.y / scale };
	const bytes = isPng ? writePngDensity(target.bytes, unscaled) : writeJpegDensity(target.bytes, unscaled);
	return `data:${target.mimeType};base64,${encodeBase64(VSBuffer.wrap(bytes))}`;
}

function parseDataUri(uri: string): { mimeType: string; bytes: Uint8Array } | undefined {
	const match = /^data:(?<mimeType>image\/(?:png|jpeg));base64,(?<data>.*)$/s.exec(uri);
	if (!match?.groups) {
		return undefined;
	}
	try {
		return { mimeType: match.groups.mimeType, bytes: decodeBase64(match.groups.data).buffer };
	} catch {
		return undefined;
	}
}

function isPng(bytes: Uint8Array): boolean {
	return bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** Calls `visit` with each PNG chunk's type, start offset, and data length, until it returns true. */
function forEachPngChunk(bytes: Uint8Array, visit: (type: string, start: number, length: number) => boolean | void): void {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = PNG_SIGNATURE.length;
	while (offset + 8 <= bytes.length) {
		const length = view.getUint32(offset);
		const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
		if (visit(type, offset, length)) {
			return;
		}
		// Length, type, data, and CRC.
		offset += 12 + length;
	}
}

function readPngDensity(bytes: Uint8Array): ImageDensity | undefined {
	if (!isPng(bytes)) {
		return undefined;
	}
	let density: ImageDensity | undefined;
	forEachPngChunk(bytes, (type, start, length) => {
		if (type === 'pHYs' && length === 9 && bytes[start + 16] === PNG_PHYS_UNIT_METER) {
			const view = new DataView(bytes.buffer, bytes.byteOffset + start + 8, 8);
			density = { x: view.getUint32(0), y: view.getUint32(4), unit: 'meter' };
		}
		return type === 'pHYs' || type === 'IDAT';
	});
	return density;
}

/** Replaces any `pHYs` chunk with one for `density`, placed right after the header. */
function writePngDensity(bytes: Uint8Array, density: ImageDensity): Uint8Array {
	if (!isPng(bytes)) {
		return bytes;
	}
	const chunk = new Uint8Array(21);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, 9);
	chunk.set([0x70, 0x48, 0x59, 0x73], 4);
	view.setUint32(8, Math.round(toPerMeter(density, density.x)));
	view.setUint32(12, Math.round(toPerMeter(density, density.y)));
	chunk[16] = PNG_PHYS_UNIT_METER;
	view.setUint32(17, crc32(chunk.subarray(4, 17)));

	const parts: Uint8Array[] = [bytes.subarray(0, PNG_SIGNATURE.length)];
	forEachPngChunk(bytes, (type, start, length) => {
		if (type !== 'pHYs') {
			parts.push(bytes.subarray(start, start + 12 + length));
		}
		if (type === 'IHDR') {
			parts.push(chunk);
		}
	});
	return concat(parts);
}

function toPerMeter(density: ImageDensity, value: number): number {
	switch (density.unit) {
		case 'meter': return value;
		case 'inch': return value / 0.0254;
		case 'centimeter': return value * 100;
	}
}

/** The offset of the JFIF APP0 segment's units byte, if the JPEG starts with one. */
function jfifUnitsOffset(bytes: Uint8Array): number | undefined {
	const isJfif = bytes.length >= 18 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
		bytes[2] === 0xff && bytes[3] === 0xe0 &&
		String.fromCharCode(...bytes.subarray(6, 11)) === 'JFIF\0';
	return isJfif ? 13 : undefined;
}

function readJpegDensity(bytes: Uint8Array): ImageDensity | undefined {
	const offset = jfifUnitsOffset(bytes);
	if (offset === undefined) {
		return undefined;
	}
	const units = bytes[offset];
	const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, 4);
	if (units === JFIF_UNITS.inch || units === JFIF_UNITS.centimeter) {
		return { x: view.getUint16(0), y: view.getUint16(2), unit: units === JFIF_UNITS.inch ? 'inch' : 'centimeter' };
	}
	// Units of 0 give only the aspect ratio.
	return undefined;
}

/** Sets the JFIF density, adding a JFIF header if the JPEG has none. */
function writeJpegDensity(bytes: Uint8Array, density: ImageDensity): Uint8Array {
	if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
		return bytes;
	}
	const unit = density.unit === 'centimeter' ? 'centimeter' : 'inch';
	const perUnit = (value: number) => {
		const perMeter = toPerMeter(density, value);
		const converted = unit === 'inch' ? perMeter * 0.0254 : perMeter / 100;
		return Math.min(JFIF_MAX_DENSITY, Math.max(1, Math.round(converted)));
	};
	let offset = jfifUnitsOffset(bytes);
	let result = bytes;
	if (offset === undefined) {
		// SOI, then an APP0 segment: marker, length 16, "JFIF\0", version 1.1, units, density, no thumbnail.
		const app0 = new Uint8Array([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0, 0, 0, 0, 0, 0, 0]);
		result = concat([bytes.subarray(0, 2), app0, bytes.subarray(2)]);
		offset = 13;
	} else {
		result = bytes.slice();
	}
	const view = new DataView(result.buffer, result.byteOffset + offset, 5);
	view.setUint8(0, JFIF_UNITS[unit]);
	view.setUint16(1, perUnit(density.x));
	view.setUint16(3, perUnit(density.y));
	return result;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

let crcTable: Uint32Array | undefined;

/** The CRC-32 a PNG chunk ends with, over its type and data. */
function crc32(bytes: Uint8Array): number {
	crcTable ??= Uint32Array.from({ length: 256 }, (_, index) => {
		let value = index;
		for (let bit = 0; bit < 8; bit++) {
			value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		return value >>> 0;
	});
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}
