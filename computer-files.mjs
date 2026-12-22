// Files on the person's own Windows computer, reached through the Bob helper: reading, moving, and deleting.
// The person agrees on the computer itself, and the helper refuses all of this until they have. Bob only
// touches files that came up in a search, never replaces one, and deletes only from an approval (approvals.mjs).

import { unzipSync } from 'fflate';
import { plainProblem } from './outlook-pc.mjs';

export const filesHelperVersion = 9;
const allow = 'press Tools, then Connections, then “Let Bob use all my files”';
const reasons = {
  'files-consent': 'Bob needs your OK on the computer first. To give it, ' + allow + '.',
  'files-declined': 'Nobody pressed Yes on the computer, so nothing changed. You can try again any time.',
  'files-gone': 'I can’t find that file any more. Search for it again.',
  'files-changed': 'That file changed since I asked, so I didn’t delete it. Search for it again.',
  'files-private': 'That file looks like it holds passwords, so I don’t read it. You can still open it yourself.',
  'files-big': 'That file is too big for me to read here. You can still open it yourself.',
  'files-folder': 'I couldn’t use that folder. Choose another one.',
  'files-same': 'That file is already in that folder.',
  'files-undo': 'I can’t put that file back by myself any more. It’s still in the folder I moved it to.',
  'files-bin': 'Your computer would erase that file for good instead of putting it in the Recycle Bin, so I left it alone. You can delete it yourself.',
  'files-busy': 'That file is in use. Close it on your computer, then try again.',
  'files-blocked': 'Windows didn’t let me do that with this file or folder.',
};
const unsure = {
  'file-move': 'Your computer didn’t answer in time, so I’m not sure whether the file was moved. Search for it to check.',
  'file-undo': 'Your computer didn’t answer in time, so I’m not sure whether the file was put back. Search for it to check.',
  'file-delete': 'Your computer didn’t answer in time, so I’m not sure whether the file was deleted. Look for it in the Recycle Bin.',
};

const line = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const uuid = /^[a-f0-9-]{36}$/;

export const filesProblem = reason => Object.hasOwn(reasons, reason ?? '') ? reasons[reason] : 'Something went wrong with that on your computer. Please try again.';
// A change that was never picked up didn't happen. Once picked up, it may have.
export const lateAnswer = (action, taken) => taken && unsure[action] || 'Your computer took too long to answer. Please try again.';

// One file as the helper describes it, or nothing if it isn't well formed.
export function cleanFile(item) {
  const name = line(item?.name, 256);
  const modified = Date.parse(item?.modified);
  if (!name || !uuid.test(item?.id ?? '') || !Number.isFinite(modified)) return [];
  return [{ id: item.id, name, folder: line(item.folder, 300), modified: new Date(modified).toISOString(), preview: line(item.preview, 400),
    size: Number.isSafeInteger(item.size) ? item.size : undefined }];
}

// Checks what the helper sent back before Bob uses it.
export function fileAnswer(action, input) {
  if (input.error) return { error: filesProblem(input.reason) };
  switch (action) {
    case 'files-connect': return input.allowed === true ? { allowed: true } : { error: filesProblem() };
    case 'files-forget': return { forgotten: true };
    case 'file-read': return typeof input.data === 'string' ? { data: input.data } : { error: filesProblem() };
    case 'file-folders': return { folders: (Array.isArray(input.folders) ? input.folders : []).slice(0, 400)
      .flatMap(row => uuid.test(row?.ref ?? '') && line(row.name, 300) ? [{ ref: row.ref, name: line(row.name, 300) }] : []) };
    case 'file-move':
    case 'file-undo': {
      const [file] = cleanFile(input.file);
      return file ? { file } : { error: filesProblem() };
    }
    default: return input.deleted === true ? { deleted: true } : { error: filesProblem() };
  }
}

// The folder a person means by "Taxes" or "Documents Money". Throws a question when it isn't clear.
export function chooseFolder(folders, wanted) {
  const plain = value => value.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const name = plain(wanted).replace(/^(?:my|the) /, '').replace(/ folder$/, '');
  const last = row => plain(row.name.split('›').at(-1));
  for (const matches of [row => plain(row.name) === name, row => last(row) === name, row => plain(row.name).endsWith(' ' + name), row => last(row).includes(name)]) {
    const found = name ? folders.filter(matches) : [];
    if (found.length === 1) return found[0];
    if (found.length) throw plainProblem('There is more than one folder like that: ' + found.slice(0, 4).map(row => '“' + row.name + '”').join(', ') + '. Which one?');
  }
  throw plainProblem('I couldn’t find a folder called “' + line(wanted, 80) + '” on your computer.');
}

const longest = 60000;
const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plainXml = xml => xml.replace(/<[^>]+>/g, '').replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex, number, name) => {
  if (name) return names[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(number);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

function officeText(bytes, wanted) {
  let total = 0;
  const files = unzipSync(bytes, { filter({ name, originalSize }) {
    if (!wanted.test(name)) return false;
    total += originalSize;
    if (total > 24_000_000) throw plainProblem(reasons['files-big']);
    return true;
  } });
  const order = name => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);
  return Object.keys(files).sort((a, b) => order(a) - order(b)).map(name => ({ name, xml: new TextDecoder().decode(files[name]) }));
}

function sheetText(bytes) {
  const parts = officeText(bytes, /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/);
  const strings = [...(parts.find(part => part.name.endsWith('sharedStrings.xml'))?.xml ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(match => plainXml(match[1]));
  return parts.filter(part => part.name.includes('worksheets')).map(({ xml }) => [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(row =>
    [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, about, inside = '']) => {
      const value = plainXml(inside.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '');
      return /\bt="s"/.test(about) ? strings[Number(value)] ?? '' : value || plainXml(inside.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? '');
    }).join(' | ')).join('\n')).join('\n\n');
}

async function pdfText(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useWasm: false, disableFontFace: true, verbosity: 0 });
  let words = '';
  try {
    const pdf = await task.promise;
    for (let number = 1; number <= Math.min(pdf.numPages, 50) && words.length < longest; number++) {
      const page = await pdf.getPage(number);
      words += (await page.getTextContent()).items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : ' ')).join('') + '\n';
      page.cleanup();
    }
  } finally { await task.destroy(); }
  return words;
}

function plainText(bytes) {
  // Notepad saves some files as UTF-16, and older ones in the Windows code page.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// The words in a document. The file itself is only held in memory while this runs.
export async function fileText(name, data) {
  const bytes = Buffer.from(data, 'base64');
  const type = name.split('.').pop().toLowerCase();
  let words;
  try {
    if (['txt', 'md', 'csv'].includes(type)) words = plainText(bytes);
    else if (type === 'pdf') words = await pdfText(bytes);
    else if (type === 'docx') words = officeText(bytes, /^word\/document\.xml$/).map(({ xml }) => plainXml(xml.replace(/<\/w:p>|<w:br\b[^>]*>/g, '\n').replace(/<w:tab\b[^>]*>/g, ' '))).join('\n');
    else if (type === 'pptx') words = officeText(bytes, /^ppt\/slides\/slide\d+\.xml$/).map(({ xml }) => plainXml(xml.replace(/<\/a:p>/g, '\n'))).join('\n\n');
    else if (type === 'odt' || type === 'ods') words = officeText(bytes, /^content\.xml$/).map(({ xml }) => plainXml(xml.replace(/<\/table:table-cell>/g, ' | ').replace(/<\/text:(?:p|h)>/g, '\n'))).join('\n');
    else if (type === 'xlsx') words = sheetText(bytes);
  } catch (error) {
    if (error.plain) throw error;
    throw plainProblem('I couldn’t read that file. It may be damaged or locked with a password. You can still open it yourself.');
  }
  if (words === undefined) throw plainProblem('I can’t read this kind of file here. You can still open it yourself.');
  words = words.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
  if (!words) throw plainProblem('I couldn’t find any words in that file. It may be a scan or a picture. You can still open it yourself.');
  return { text: words.slice(0, longest), cut: words.length > longest };
}
