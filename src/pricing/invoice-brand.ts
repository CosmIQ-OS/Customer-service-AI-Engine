import { crc32, inflateSync } from 'node:zlib';
import type PDFDocument from 'pdfkit';

export interface InvoiceBrand {
  name: string;
  email: string;
  details: string;
  logoData?: string;
}

export const DEFAULT_INVOICE_BRAND: InvoiceBrand = {
  name: 'CosmIQ OS',
  email: 'support@cosmiqos.com',
  details: 'Automation where required. Humans where it matters.',
};

export class InvalidInvoiceLogo extends Error {
  constructor() {
    super('Choose a valid PNG or JPEG logo up to 1 MB and 2048 × 2048 pixels.');
  }
}

function validSize(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= 2048 && height <= 2048;
}

// PDFKit can embed compressed image data without decoding it. Validate before saving a snapshot.
function validPng(bytes: Buffer): boolean {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const depth = bytes[24];
  const color = bytes[25];
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  if (!validSize(width, height) || !channels || ![1, 2, 4, 8, 16].includes(depth) ||
      (depth < 8 && color !== 0 && color !== 3) || (color === 3 && depth > 8) ||
      bytes[26] || bytes[27] || bytes[28] > 1) return false;
  const data: Buffer[] = [];
  let palette = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false;
    if (type === 'IHDR' && offset !== 8) return false;
    if (type === 'PLTE') palette = size > 0 && size <= 768 && size % 3 === 0;
    if (type === 'IDAT') data.push(bytes.subarray(offset + 8, end));
    if (type === 'IEND') {
      if (size || end + 4 !== bytes.length || !data.length || (color === 3 && !palette)) return false;
      // Account for one filter byte per row in each Adam7 pass (or the single plain pass).
      const passes = bytes[28] ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
      const strides: number[] = [];
      for (const [x, y, dx, dy] of passes) {
        const pixels = Math.ceil((width - x) / dx);
        if (pixels > 0) {
          for (let row = y; row < height; row += dy) strides.push(1 + Math.ceil(pixels * channels * depth / 8));
        }
      }
      const expected = strides.reduce((sum, stride) => sum + stride, 0);
      const raw = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
      let pos = 0;
      for (const stride of strides) {
        if (raw[pos] > 4) return false;
        pos += stride;
      }
      return raw.length === expected;
    }
    offset = end + 4;
  }
  return false;
}

function validJpeg(bytes: Buffer): boolean {
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  let quantization = false;
  for (let pos = 2; pos + 4 < bytes.length;) {
    if (bytes[pos++] !== 0xff) return false;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    const size = bytes.readUInt16BE(pos);
    if (size < 2 || pos + size > bytes.length - 2) return false;
    if (marker === 0xdb) quantization = size >= 67;
    if (marker >= 0xc0 && marker <= 0xc2) {
      const channels = bytes[pos + 7];
      frame = bytes[pos + 2] === 8 && [1, 3, 4].includes(channels) && size === 8 + 3 * channels &&
        validSize(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3));
      if (!frame) return false;
    }
    if (marker === 0xda) return frame && quantization && size >= 8 && pos + size < bytes.length - 2;
    pos += size;
  }
  return false;
}

export function decodeInvoiceLogo(value: string): Buffer {
  if (value.length > 1_333_360) throw new InvalidInvoiceLogo();
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new InvalidInvoiceLogo();
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 1_000_000 || bytes.toString('base64') !== match[2]) throw new InvalidInvoiceLogo();
  try {
    if (match[1] === 'png' ? validPng(bytes) : validJpeg(bytes)) return bytes;
  } catch { /* Truncated headers or corrupt compressed data. */ }
  throw new InvalidInvoiceLogo();
}

const COLORS = { ink: '#0a0a0a', stone: '#22201d', accent: '#ff5a1f', muted: '#625e56' };

/** Mirrors src/assets/cosmiq-logo-light.svg without requiring the SVG at runtime. */
export function drawInvoiceBrand(doc: InstanceType<typeof PDFDocument>, brand: InvoiceBrand | undefined, x: number, y: number): number {
  const value = brand ?? DEFAULT_INVOICE_BRAND;
  let bottom = y + 48;
  if (value.logoData) {
    doc.image(decodeInvoiceLogo(value.logoData), x, y, { fit: [55, 45] });
  } else {
    doc.save().translate(x, y).scale(0.67);
    doc.rect(0, 0, 280, 68).fill('#f4f1ea');
    doc.rect(1, 1, 278, 66).lineWidth(1).stroke('#d8d2c4');
    doc.save().translate(12, 6).scale(0.28);
    const polygon = (points: number[], color: string) => {
      doc.fillColor(color).moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) doc.lineTo(points[i], points[i + 1]);
      doc.closePath().fill();
    };
    polygon([34.53,58,100,20.2,142.56,44.77,127.89,53.24,100,37.13,63.86,58,100,78.87,127.89,62.76,142.56,71.23,100,95.8], COLORS.ink);
    polygon([103.93,58,117.02,50.44,152.38,50.44,165.48,58,152.38,65.56,117.02,65.56], COLORS.accent);
    polygon([96.36,102.1,30.89,64.3,30.89,139.9,96.36,177.7,96.36,154.26,81.7,145.8,81.7,152.3,45.55,131.43,45.55,89.7,81.7,110.57,81.7,117.07,96.36,125.54], COLORS.stone);
    polygon([103.64,102.1,169.11,64.3,169.11,81.23,143.71,95.9,143.71,137.63,169.11,122.97,169.11,139.9,103.64,177.7,103.64,160.77,129.04,146.1,129.04,104.37,103.64,119.03], '#3a3630');
    doc.restore();
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(32).text('CosmIQ', 78, 46, { baseline: 'alphabetic', characterSpacing: -1.44, lineBreak: false });
    doc.fillColor(COLORS.accent).font('Courier-Bold').fontSize(12).text('OS', 200, 27, { baseline: 'alphabetic', characterSpacing: 0.72, lineBreak: false });
    doc.restore();
  }
  if (value.logoData || value.name !== DEFAULT_INVOICE_BRAND.name) {
    const offset = value.logoData ? 65 : 0;
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(14).text(value.name, x + offset, offset ? y : bottom, { width: 295 - offset });
    bottom = Math.max(bottom, doc.y + 3);
  }
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text(value.email, x, bottom + 4, { width: 295 });
  if (value.details) doc.fontSize(8).text(value.details, x, doc.y + 3, { width: 295 });
  return doc.y;
}
