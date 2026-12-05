const encoder = new TextDecoder();
const entries = (element, name) => Array.from(element.getElementsByTagNameNS('*', name));
const richText = element => entries(element, 't').map(node => node.textContent).join('');

function parseXml(bytes) {
  if (!bytes) return null;
  const text = encoder.decode(bytes);
  if (/<!DOCTYPE/i.test(text)) throw new Error('This document uses an unsupported XML format.');
  const document = new DOMParser().parseFromString(text, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('This Office file could not be read.');
  return document;
}

async function readOffice(bytes, extension, add) {
  const { unzipSync } = await import('/vendor/fflate.js');
  const needed = extension === 'docx' ? /^word\/document\.xml$/ :
    /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/;
  let total = 0;
  const files = unzipSync(bytes, { filter({ name, originalSize }) {
    if (!needed.test(name)) return false;
    total += originalSize;
    if (total > 24_000_000) throw new Error('The expanded Office file is too large.');
    return true;
  } });
  if (extension === 'docx') {
    const doc = parseXml(files['word/document.xml']);
    if (doc) entries(doc, 'p').some((paragraph, i) => !add(richText(paragraph), 'Paragraph ' + (i + 1)));
    return;
  }
  const stringTable = parseXml(files['xl/sharedStrings.xml']);
  const strings = stringTable ? entries(stringTable, 'si').map(richText) : [];
  const workbook = parseXml(files['xl/workbook.xml']);
  const relations = parseXml(files['xl/_rels/workbook.xml.rels']);
  const targets = new Map(relations ? entries(relations, 'Relationship').map(row => [
    row.getAttribute('Id'), row.getAttribute('Target')?.replace(/^\/xl\//, '').replace(/^\.\//, ''),
  ]) : []);
  const titles = new Map(workbook ? entries(workbook, 'sheet').map(sheet => [
    targets.get(Array.from(sheet.attributes).find(attribute => attribute.localName === 'id')?.value), sheet.getAttribute('name'),
  ]) : []);
  for (const [path, contents] of Object.entries(files)) {
    const match = path.match(/^xl\/(worksheets\/sheet(\d+)\.xml)$/);
    if (!match) continue;
    const title = titles.get(match[1]) ?? 'Sheet ' + match[2];
    const rows = entries(parseXml(contents), 'row');
    const stopped = rows.some((row, i) => {
      const cells = entries(row, 'c').map(cell => {
        const value = entries(cell, 'v')[0]?.textContent ?? '';
        if (cell.getAttribute('t') === 's') return strings[Number(value)] ?? '';
        return cell.getAttribute('t') === 'inlineStr' ? richText(cell) : value;
      });
      return !add(cells.join(' | '), title + ', row ' + (row.getAttribute('r') ?? i + 1));
    });
    if (stopped) break;
  }
}

async function readPdf(data, add) {
  const { getDocument, GlobalWorkerOptions } = await import('/vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
  const task = getDocument({ data, isEvalSupported: false, useWasm: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    for (let number = 1; number <= Math.min(pdf.numPages, 50); number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const words = items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : ' ')).join('');
      page.cleanup();
      if (!add(words, 'Page ' + number)) break;
    }
  } finally { await task.destroy(); }
}

export async function readGrantDocument(file) {
  if (file.size > 12_000_000) throw new Error('Choose a source under 12 MB.');
  const extension = file.name.split('.').pop().toLowerCase();
  const passages = [];
  let size = 0;
  function add(value, location) {
    const parts = value.replace(/\s+/g, ' ').trim().match(/.{1,850}(?:\s|$)|\S{1,850}/gu) ?? [];
    for (const part of parts) {
      if (size + part.length > 80_000 || passages.length >= 1000) return false;
      const text = part.trim();
      if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
      passages.push({ text, location });
      size += text.length;
    }
    return true;
  }
  if (['txt', 'md', 'csv'].includes(extension)) {
    const plain = await file.text();
    const rows = plain.split(/\r?\n/);
    if (extension === 'csv') rows.some((row, i) => !add(row, 'Line ' + (i + 1)));
    else plain.split(/\r?\n\s*\r?\n/).some((paragraph, i) => !add(paragraph, 'Paragraph ' + (i + 1)));
  } else if (['pdf', 'docx', 'xlsx'].includes(extension)) {
    const data = new Uint8Array(await file.arrayBuffer());
    if (extension === 'pdf') await readPdf(data, add);
    else await readOffice(data, extension, add);
  } else throw new Error('Use a PDF, DOCX, XLSX, CSV, TXT, or Markdown file.');
  if (!passages.length) throw new Error('Bob found no searchable text. For scanned documents, import a text export.');
  return passages;
}
