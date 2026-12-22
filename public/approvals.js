// Bob's yes-or-no question before anything that reaches other people or deletes something. The words come
// from the server, which keeps the exact action and runs it only after Yes (see approvals.mjs).

const make = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

// Shows the question and resolves true for Yes. Closing it any other way counts as no.
export function askApproval(approval) {
  return new Promise(resolve => {
    const dialog = make('dialog', '', 'approval-dialog');
    const title = make('h2', approval.title);
    title.id = 'approval-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const lines = make('ul', '', 'approval-lines');
    lines.append(...approval.lines.map(line => make('li', line)));
    const yes = make('button', approval.yes, 'primary big-button');
    const no = make('button', 'Not now', 'quiet big-button');
    yes.type = no.type = 'button';
    const row = make('div', '', 'email-confirm');
    row.append(yes, no);
    dialog.append(title, lines, row);
    let answer = false;
    yes.addEventListener('click', () => { answer = true; dialog.close(); });
    no.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    // Enter or Space right after opening shouldn't say Yes by accident.
    no.focus();
  });
}

// Finishes a request that may need a yes. Resolves with the result, or null when the person said no.
export async function withApproval(api, result) {
  if (!result?.approval) return result;
  if (!await askApproval(result.approval)) {
    await api('approvals/decline', { id: result.approval.id }).catch(() => {});
    return null;
  }
  return api('approvals/approve', { id: result.approval.id });
}
