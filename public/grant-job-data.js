const trim = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const dayKey = (date, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const shiftDate = (day, count) => new Date(Date.parse(day + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
const dateOnly = value => typeof value === 'string' && dayPattern.test(value) && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value ? value : '';

export function nextWeekly({ weekday, time, zone }, now) {
  const today = dayKey(now, zone);
  const utcDay = new Date(today + 'T00:00:00Z').getUTCDay();
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let day = shiftDate(today, (weekday - utcDay + 7) % 7);
  // Scan real minutes so DST gaps run at the first valid local minute and folds run once.
  for (let week = 0; week < 2; week++, day = shiftDate(day, 7)) {
    const target = day + 'T' + time;
    const wall = Date.parse(target + ':00Z');
    for (let minute = wall - 15 * 3600000; minute <= wall + 16 * 3600000; minute += 60000) {
      const parts = Object.fromEntries(format.formatToParts(minute).map(part => [part.type, part.value]));
      const local = parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
      if (local.startsWith(day) && local >= target) {
        if (minute > now) return minute;
        break;
      }
    }
  }
  throw new Error('Could not calculate the next schedule.');
}

function attachments(value) {
  return Array.isArray(value) ? value.slice(0, 80).map(item => ({ name: trim(item?.name, 220), ready: item?.ready === true }))
    .filter(item => item.name) : [];
}

export function cleanGrants(rows) {
  return Array.isArray(rows) ? rows.slice(0, 500).map(row => ({
    id: trim(row?.id, 80), organization: trim(row?.organization, 160), title: trim(row?.title, 160),
    deadline: dateOnly(row?.deadline), stage: trim(row?.stage, 40), attachments: attachments(row?.attachments),
  })).filter(row => row.id && row.title) : [];
}

export function deadlineReport(rows, { zone, days }, now) {
  const today = dayKey(now, zone);
  const end = shiftDate(today, days - 1);
  const alerts = cleanGrants(rows).filter(row => row.deadline && row.deadline <= end && !['Closed', 'Submitted'].includes(row.stage))
    .sort((a, b) => a.deadline.localeCompare(b.deadline)).map(row => ({
      title: row.title, organization: row.organization, deadline: row.deadline,
      overdue: row.deadline < today, missing: row.attachments.filter(item => !item.ready).map(item => item.name),
    }));
  return {
    alerts, today, end,
    summary: alerts.length ? alerts.length + (alerts.length === 1 ? ' grant needs' : ' grants need') + ' a deadline review.' :
      'No open grants have deadlines through ' + end + '.',
  };
}

export function grantPacket(input) {
  const title = trim(input?.title, 160);
  const organization = trim(input?.organization, 160);
  if (!title || !organization) throw new Error('A packet needs an organization and application name.');
  const drafts = Array.isArray(input.drafts) ? input.drafts.slice(0, 30).map(row => ({
    question: trim(row?.question, 1000), text: trim(row?.text, 3000), basis: trim(row?.basis, 500), historical: row?.historical === true,
  })).filter(row => row.question) : [];
  const budget = Array.isArray(input.budget) ? input.budget.slice(0, 30).map(row => ({
    text: trim(row?.text, 900), source: trim(row?.source, 300),
  })).filter(row => row.text && row.source) : [];
  return { title, organization, deadline: dateOnly(input.deadline), drafts, budget, attachments: attachments(input.attachments) };
}

const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function packetHtml(data) {
  const packet = grantPacket(data);
  const answers = packet.drafts.map(row => '<article><h3>' + html(row.question) + '</h3><p>' +
    (row.text ? html(row.text) : '<strong>Needs an answer</strong>') + '</p>' +
    (row.basis ? '<p class="source">' + (row.historical ? 'Historical source: ' : 'Source: ') + html(row.basis) + '</p>' : '') + '</article>');
  const budget = packet.budget.map(row => '<article><p>' + html(row.text) + '</p><p class="source">Source: ' + html(row.source) + '</p></article>');
  const files = packet.attachments.map(row => '<li>' + html(row.name) + ' — ' + (row.ready ? 'Marked ready in Bob' : 'Still needed') + '</li>');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + html(packet.title) + ' · Grant application packet</title>' +
    '<style>@page{margin:18mm}body{font:16px/1.5 system-ui;color:#24211e;max-width:780px;margin:3rem auto;padding:0 1.25rem}h1,h2,h3{line-height:1.25}header{border-bottom:2px solid #6b5546;margin-bottom:2rem}h2{border-bottom:1px solid #ccc;padding-bottom:.35rem;margin-top:1.75rem}p{white-space:pre-wrap;overflow-wrap:anywhere}.source{font-size:.9em;color:#4f4b48}article{break-inside:avoid}@media print{body{margin:0;padding:0}}</style>' +
    '<main><header><p>Grant application packet</p><h1>' + html(packet.title) + '</h1><p>' + html(packet.organization) +
    (packet.deadline ? ' · Due ' + html(packet.deadline) : '') + '</p></header><h2>Application answers</h2>' +
    (answers.join('') || '<p>No draft answers saved.</p>') + '<h2>Budget excerpts</h2>' +
    (budget.join('') || '<p>No budget source selected.</p>') + '<h2>Attachment checklist</h2>' +
    (files.length ? '<ul>' + files.join('') + '</ul>' : '<p>No attachments listed.</p>') + '</main></html>';
}
