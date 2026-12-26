import PDFDocument from 'pdfkit';
import { DEFAULT_INVOICE_BRAND, drawInvoiceBrand, type InvoiceBrand } from './invoice-brand.js';

export interface ProposalPdfData {
  quoteNumber: string;
  date: string;
  validUntil?: string;
  status?: string;
  clientName: string;
  clientCompany?: string;
  clientEmail?: string;
  clientPhone?: string;
  companySize?: string;
  channel?: string;
  items: Array<{
    itemCode?: string;
    description: string;
    unit?: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
  }>;
  subtotalPaise: number;
  marginPercent?: number;
  totalPaise: number;
  termsAndConditions?: string;
  notes?: string;
  issuer?: InvoiceBrand;
}

const PAGE = { left: 50, right: 545.28, bottom: 785 };
const COLORS = { ink: '#0a0a0a', text: '#22201d', muted: '#625e56', line: '#d8d2c4', paper: '#f4f1ea', accent: '#ff5a1f' };

function formatInr(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new Error('Invalid invoice amount.');
  return `INR ${Math.trunc(paise / 100).toLocaleString('en-IN')}.${String(paise % 100).padStart(2, '0')}`;
}

function statusLabel(status?: string): string {
  return status === 'paid' ? 'PAID' : status === 'pending' ? 'PENDING' : (status || 'PENDING').toUpperCase();
}

export function generateProposalPdf(data: ProposalPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const issuer = data.issuer ?? DEFAULT_INVOICE_BRAND;
    const doc = new PDFDocument({ size: 'A4', margins: { top: 42, bottom: 57, left: 50, right: 50 }, bufferPages: true, info: {
      Title: `Invoice ${data.quoteNumber}`, Author: issuer.name, Subject: `Invoice for ${data.clientCompany || data.clientName}`,
    } });
    const buffers: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => buffers.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(buffers)));
    doc.on('error', reject);

    const issuerBottom = drawInvoiceBrand(doc, issuer, PAGE.left, 38);
    doc.fillColor(COLORS.accent).font('Helvetica-Bold').fontSize(19).text('INVOICE', 365, 42, { width: 180, align: 'right' });
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(9).text(data.quoteNumber, 365, 70, { width: 180, align: 'right' });
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text(`Date: ${data.date}`, 365, 85, { width: 180, align: 'right' });
    doc.text(`Status: ${statusLabel(data.status)}`, 365, 99, { width: 180, align: 'right' });
    if (data.validUntil) doc.text(`Valid until: ${data.validUntil}`, 365, 113, { width: 180, align: 'right' });
    let y = Math.max(147, issuerBottom + 15);
    const newPage = () => { doc.addPage(); y = 42; };
    doc.strokeColor(COLORS.line).lineWidth(1).moveTo(PAGE.left, y).lineTo(PAGE.right, y).stroke();
    y += 18;
    if (y + 300 > PAGE.bottom) newPage();
    doc.fillColor(COLORS.accent).font('Helvetica-Bold').fontSize(8).text('BILL TO', PAGE.left, y);
    doc.fillColor(COLORS.muted).text('INVOICE CONTEXT', 330, y);
    y += 15;
    const customer = (data.clientCompany || data.clientName || 'Customer').replace(/\s+/g, ' ');
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(12).text(customer, PAGE.left, y, { width: 250 });
    let clientY = doc.y + 5;
    doc.fillColor(COLORS.text).font('Helvetica').fontSize(9);
    for (const value of [data.clientCompany && data.clientName !== data.clientCompany ? `Attention: ${data.clientName}` : '', data.clientEmail ? `Email: ${data.clientEmail}` : '', data.clientPhone ? `Phone / ID: ${data.clientPhone}` : '']) {
      if (!value) continue;
      doc.text(value.replace(/\s+/g, ' '), PAGE.left, clientY, { width: 250 });
      clientY = doc.y + 3;
    }
    doc.text(`Channel: ${(data.channel || 'Direct').toUpperCase().replace(/\s+/g, ' ')}`, 330, y + 2, { width: 200 });
    if (data.companySize) doc.text(`Company size: ${data.companySize.replace(/\s+/g, ' ')}`, 330, doc.y + 4, { width: 200 });
    y = Math.max(clientY + 12, doc.y + 12, y + 48);
    if (y + 80 > PAGE.bottom) newPage();
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(10).text('INVOICED SERVICES', PAGE.left, y);
    y += 17;

    const columns = { number: 50, description: 78, qty: 273, unit: 335, total: 435 };
    const drawTableHeader = () => {
      doc.rect(PAGE.left, y, PAGE.right - PAGE.left, 22).fill(COLORS.paper);
      doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(7.5);
      doc.text('#', columns.number + 8, y + 7);
      doc.text('DESCRIPTION', columns.description, y + 7, { width: 190 });
      doc.text('QTY', columns.qty, y + 7, { width: 55, align: 'right' });
      doc.text('UNIT PRICE', columns.unit, y + 7, { width: 95, align: 'right' });
      doc.text('TOTAL', columns.total, y + 7, { width: 102, align: 'right' });
      y += 22;
    };
    drawTableHeader();
    data.items.forEach((item, index) => {
      const description = `${item.itemCode ? `${item.itemCode} · ` : ''}${item.description}`.replace(/\s+/g, ' ');
      const quantity = `${item.quantity} ${item.unit || 'unit'}`.replace(/\s+/g, ' ');
      const descriptionHeight = doc.font('Helvetica').fontSize(8.5).heightOfString(description, { width: 190, lineGap: 2 });
      const quantityHeight = doc.fontSize(8).heightOfString(quantity, { width: 55 });
      const rowHeight = Math.max(27, descriptionHeight + 14, quantityHeight + 16);
      const reserve = index === data.items.length - 1 ? 66 : 0;
      if (y + rowHeight + reserve > PAGE.bottom) { newPage(); drawTableHeader(); }
      if (index % 2 === 1) doc.rect(PAGE.left, y, PAGE.right - PAGE.left, rowHeight).fill('#faf8f5');
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8).text(String(index + 1), columns.number + 8, y + 8);
      doc.fillColor(COLORS.text).font('Helvetica').fontSize(8.5).text(description, columns.description, y + 7, { width: 190, lineGap: 2 });
      doc.fillColor(COLORS.muted).fontSize(8).text(quantity, columns.qty, y + 8, { width: 55, align: 'right' });
      doc.text(formatInr(item.unitPricePaise), columns.unit, y + 8, { width: 95, align: 'right' });
      doc.fillColor(COLORS.ink).font('Helvetica-Bold').text(formatInr(item.lineTotalPaise), columns.total, y + 8, { width: 102, align: 'right' });
      y += rowHeight;
      doc.strokeColor(COLORS.line).lineWidth(0.5).moveTo(PAGE.left, y).lineTo(PAGE.right, y).stroke();
    });

    y += 12;
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(9).text('Subtotal', 350, y);
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').text(formatInr(data.subtotalPaise), 350, y, { width: 195, align: 'right' });
    y += 17;
    doc.rect(310, y - 4, 235, 27).fill(COLORS.ink);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9).text('INVOICE TOTAL', 320, y + 4);
    doc.fillColor(COLORS.accent).fontSize(10).text(formatInr(data.totalPaise), 399, y + 4, { width: 136, align: 'right' });
    y += 37;

    const addTextSection = (heading: string, body?: string) => {
      if (!body?.trim()) return;
      if (y + 42 > PAGE.bottom - 25) newPage();
      doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(9).text(heading, PAGE.left, y, { lineBreak: false });
      y += 14;
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5);
      doc.text(body.trim(), PAGE.left, y, { width: PAGE.right - PAGE.left, lineGap: 2, paragraphGap: 3 });
      y = doc.y + 9;
    };
    addTextSection('INVOICE NOTES', data.notes);
    addTextSection('TERMS & CONDITIONS', data.termsAndConditions);

    const pages = doc.bufferedPageRange();
    for (let index = 0; index < pages.count; index += 1) {
      doc.switchToPage(index);
      doc.page.margins.bottom = 0;
      doc.strokeColor(COLORS.line).lineWidth(0.5).moveTo(PAGE.left, 804).lineTo(PAGE.right, 804).stroke();
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7)
        .text(`${issuer.name} · ${issuer.email}`, PAGE.left, 813, { width: 400, height: 18, ellipsis: true });
      doc.text(`${index + 1} / ${pages.count}`, 460, 813, { width: 85, align: 'right' });
    }
    doc.end();
  });
}
