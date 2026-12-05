// Runs in the extension's isolated world in the top frame of the selected tab.
export function pageFields(operation, inspectionId, values) {
  if (location.protocol !== 'https:' && !(location.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(location.hostname))) {
    throw new Error('Open an HTTPS application tab.');
  }

  const sensitive = /password|passcode|one.time|security.code|verification.code|\botp\b|credit.card|debit.card|card.number|payment|cv[cv]|social.security|\bssn\b|bank.account|routing.number|taxpayer.id|tax.id|tax.identification|employer.identification|\bein\b|secret|signature|certif|consent/i;
  const tidy = value => (value ?? '').replace(/\s+/g, ' ').trim();
  const visible = field => field.isConnected && !field.closest('[hidden], [inert], [aria-hidden=true]') &&
    field.getClientRects().length && getComputedStyle(field).visibility === 'visible';
  const labelText = node => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('input, textarea, select, button, [hidden], [aria-hidden=true]').forEach(child => child.remove());
    return copy.textContent;
  };

  function describe(field) {
    const type = field.tagName === 'TEXTAREA' ? 'textarea' : field.tagName === 'SELECT' ? 'select' : field.type;
    if (!['text', 'email', 'url', 'tel', 'textarea', 'select'].includes(type) || field.matches(':disabled') ||
        field.readOnly || field.multiple || !visible(field) || field.form?.querySelector('input[type=password]')) return null;
    const byId = field.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id))
      .filter(Boolean).map(labelText).join(' ');
    const label = tidy(byId || field.getAttribute('aria-label') || [...(field.labels ?? [])].map(labelText).join(' ') || field.placeholder);
    if (!label || label.length > 500 || sensitive.test([label, field.name, field.id, field.autocomplete].join(' '))) return null;
    const choices = type === 'select' ? Array.from(field.options).filter(option => !option.matches(':disabled') && option.value)
      .slice(0, 100).map(option => ({ value: option.value, label: tidy(option.label) })) : undefined;
    return {
      label, type, choices,
      occupied: Boolean(field.value),
      required: field.required || field.getAttribute('aria-required') === 'true',
      maxLength: field.maxLength,
    };
  }

  if (operation === 'inspect') {
    const records = [];
    for (const field of document.querySelectorAll('input, textarea, select')) {
      const info = describe(field);
      if (!info) continue;
      records.push({ field, info });
      if (records.length === 100) break;
    }
    globalThis.bobGrantInspection = { id: inspectionId, url: location.href, records };
    return { origin: location.origin, address: location.href, site: location.host, title: document.title.slice(0, 160),
      fields: records.map(({ info }, id) => ({ id, ...info })) };
  }

  const inspection = globalThis.bobGrantInspection;
  if (operation !== 'fill' || inspection?.id !== inspectionId || inspection.url !== location.href || document.visibilityState !== 'visible') {
    throw new Error('The application tab changed. Reopen Bob Grant Autofill to review it again.');
  }
  delete globalThis.bobGrantInspection;
  const filled = [];
  const saved = [];
  const skipped = [];
  for (const [id, value] of values) {
    const { field, info } = inspection.records[id];
    const current = describe(field);
    const prototype = info.type === 'select' ? HTMLSelectElement.prototype :
      info.type === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const matches = location.href === inspection.url && current &&
      current.label === info.label && current.type === info.type && !current.occupied;
    if (!matches || (current.maxLength >= 0 && value.length > current.maxLength) ||
        (current.choices && !current.choices.some(option => option.value === value))) {
      skipped.push(info.label);
      continue;
    }
    const setValue = Object.getOwnPropertyDescriptor(prototype, 'value').set;
    setValue.call(field, value);
    if (field.value !== value || !field.validity.valid) {
      setValue.call(field, '');
      skipped.push(info.label);
      continue;
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    if (field.isConnected && field.value === value) {
      filled.push(info.label);
      saved.push([id, value]);
    } else skipped.push(info.label);
  }
  return { filled, skipped, saved };
}
