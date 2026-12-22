// "Attach a file" in the email form. Each file goes to Bob as soon as it is picked and waits there until
// the email is sent or saved (see email-files.mjs).

const largest = 18 * 1024 * 1024;
const tooBig = 'Those files are too big for one email. Bob can send up to 18 MB at a time. Try fewer files, or share a link instead.';
export const fileSize = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';

// "The estimate is attached" with nothing attached is the classic slip. Text being forwarded doesn't count.
export const mentionsAttachment = body => /\b(?:attached|attaching|attachments?|enclosed)\b/i.test(body.split(/^-{5,} Forwarded message/m)[0]);

async function upload(file) {
  const response = await fetch('/api/mail/files?' + new URLSearchParams({ name: file.name, type: file.type }), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? 'Bob couldn’t add ' + file.name + '. Try again.');
  return result;
}

// `forwarded` lists files from the email being forwarded: { id, file, name, size }.
export function attachments({ api, showError, forwarded = [] }) {
  const node = document.createElement('div');
  node.className = 'email-attach';
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'quiet';
  add.textContent = '📎 Attach a file';
  const list = document.createElement('ul');
  list.className = 'email-attached';
  list.setAttribute('aria-label', 'Attached files');
  list.setAttribute('aria-live', 'polite');
  node.append(add, input, list);
  let files = [];
  let locked = false;

  function draw() {
    add.hidden = locked;
    list.hidden = !files.length;
    list.replaceChildren(...files.map(row => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = '📎 ' + row.name + (row.id ? ' (' + fileSize(row.size) + ')' : ' · adding…');
      item.append(name);
      if (!locked) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'quiet';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', 'Remove ' + row.name);
        remove.addEventListener('click', () => { files = files.filter(other => other !== row); draw(); add.focus(); });
        item.append(remove);
      }
      return item;
    }));
  }
  function start(name, size, work) {
    const row = { name, size };
    row.ready = work().then(({ id, name: saved, size: bytes }) => { Object.assign(row, { id, name: saved, size: bytes }); draw(); }, error => {
      // Taken off the list, and remembered so an email never goes out without it unnoticed.
      if (files.includes(row)) { files = files.filter(other => other !== row); showError(error); row.failed = true; }
      draw();
    });
    files.push(row);
  }
  function take(picked) {
    if (locked) return;
    const total = [...files, ...picked].reduce((sum, file) => sum + (file.size || 0), 0);
    if (total > largest) { showError(new Error(tooBig)); return; }
    for (const file of picked) start(file.name, file.size, () => upload(file));
    draw();
  }
  add.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { take([...input.files]); input.value = ''; });
  for (const file of forwarded) start(file.name, file.size, () => api('mail/files/from-email', { id: file.id, file: file.file }));
  draw();
  return {
    node, take,
    // Waits for files still on their way. Resolves to their ids, or stops the send when one didn't make it.
    async ids() {
      const waiting = [...files];
      await Promise.all(waiting.map(row => row.ready));
      if (waiting.some(row => row.failed)) throw new Error('A file couldn’t be attached, so nothing was sent. Try adding it again.');
      return files.map(row => row.id);
    },
    count: () => files.length,
    lock(on) { locked = on; draw(); },
    focus() { add.focus(); },
  };
}
