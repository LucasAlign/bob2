// Files on their way into an email. They wait in memory, only for the person who added them, and are gone
// after the email is saved or sent, after twelve hours, or when Bob restarts. Nothing is written to disk.
//
// A file never changes once it has an id, so the approval to send (approvals.mjs) can name the exact files.

import { randomUUID } from 'node:crypto';

// Email services stop at about 25 MB, and a file grows by a third inside an email.
export const largestEmail = 18 * 1024 * 1024;
export const mostFiles = 20;
const keepFor = 12 * 3600000;
const problem = (status, message) => Object.assign(new Error(message), { status });

export const tooBig = 'Those files are too big for one email. Bob can send up to 18 MB at a time. Try fewer files, or share a link instead.';
export const fileSize = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';

const cleanName = name => String(name ?? '').replace(/[\/\\\0-\x1f\x7f]/g, '_').toWellFormed().trim().slice(-150) || 'File';
const cleanType = type => /^[\w.+-]{1,80}\/[\w.+-]{1,120}$/.test(type ?? '') && !/^(?:multipart|message)\//i.test(type) ? type.toLowerCase() : 'application/octet-stream';

export function emailFiles({ most = 3 * largestEmail } = {}) {
  const files = new Map();
  const tidy = now => {
    for (const [id, file] of files) if (now - file.added > keepFor) files.delete(id);
    let total = [...files.values()].reduce((sum, file) => sum + file.content.length, 0);
    // The oldest make room for new ones. An email that needed them asks for them again.
    for (const [id, file] of files) {
      if (total <= most) break;
      total -= file.content.length;
      files.delete(id);
    }
  };
  return {
    add({ name, type, content }, now = Date.now()) {
      if (!content?.length) throw problem(400, 'That file is empty, so there is nothing to attach.');
      if (content.length > largestEmail) throw problem(413, tooBig);
      const id = randomUUID();
      files.set(id, { id, name: cleanName(name), type: cleanType(type), content, added: now });
      tidy(now);
      setTimeout(() => files.delete(id), keepFor).unref();
      const file = files.get(id);
      return { id, name: file.name, size: content.length };
    },
    // The files for one email, or a plain explanation when one is gone. Never fewer than were asked for.
    get(ids, now = Date.now()) {
      tidy(now);
      const list = [...new Set(Array.isArray(ids) ? ids : [])];
      if (list.length > mostFiles) throw problem(400, 'Attach up to ' + mostFiles + ' files.');
      const found = list.map(id => files.get(id));
      if (found.includes(undefined)) throw problem(410, 'Bob no longer has one of the attached files, so nothing was sent. Remove the files and add them again.');
      if (found.reduce((sum, file) => sum + file.content.length, 0) > largestEmail) throw problem(413, tooBig);
      return found;
    },
    forget(ids = []) { for (const id of ids) files.delete(id); },
  };
}
