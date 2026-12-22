import { withApproval } from './approvals.js';

const defaults = [
  { name: 'Email', url: 'https://mail.google.com/' },
  { name: 'Calendar', url: 'https://calendar.google.com/' },
  { name: 'Notes', url: 'https://keep.google.com/' },
];

export function parseShortcut(name, address) {
  const label = name.trim();
  address = address.trim();
  if (!label || !address) throw new Error('Give each link a name and website address.');
  const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : 'https://' + address);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use a web address that starts with https:// or http://.');
  }
  return { name: label, url: url.href };
}

export function shortcuts($) {
  const key = 'bob-quick-links-v1';
  let links = defaults;
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(stored)) links = stored.slice(0, 20).map(({ name, url }) => parseShortcut(name, url));
  } catch { /* Invalid preferences fall back to the starter links. */ }
  const form = $('links-form');
  const fields = $('link-fields');
  const error = $('link-error');
  const fileManager = $('file-manager').closest('li');

  function render() {
    const rows = links.map(({ name, url }) => {
      const row = element('li');
      const link = element('a', '', name);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(link);
      return row;
    });
    $('quick-links').replaceChildren(...rows, fileManager);
  }

  function addRow({ name = '', url = '' } = {}) {
    const group = element('fieldset');
    group.append(element('legend', '', 'Shortcut'));
    for (const [label, value, field, max] of [['Name', name, 'name', 48], ['Website address', url, 'url', 2048]]) {
      const wrapper = element('label', '', label);
      const input = element('input');
      input.name = field;
      input.required = true;
      input.maxLength = max;
      input.value = value;
      if (field === 'url') {
        input.inputMode = 'url';
        input.placeholder = 'example.com';
      }
      wrapper.append(input);
      group.append(wrapper);
    }
    const remove = element('button', 'quiet', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      group.remove();
      $('link-add').focus();
    });
    group.append(remove);
    fields.append(group);
    return group;
  }

  function toggle(show) {
    form.hidden = !show;
    $('links-edit').textContent = show ? 'Cancel' : 'Edit links';
    $('links-edit').setAttribute('aria-expanded', show);
    if (!show) return;
    error.textContent = '';
    fields.replaceChildren();
    links.forEach(addRow);
  }

  $('links-edit').addEventListener('click', () => toggle(form.hidden));
  $('link-add').addEventListener('click', () => {
    if (fields.children.length >= 20) {
      error.textContent = 'You can save up to 20 quick links.';
      return;
    }
    addRow().querySelector('input').focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const next = [...fields.children].map(row => parseShortcut(row.querySelector('[name=name]').value,
        row.querySelector('[name=url]').value));
      localStorage.setItem(key, JSON.stringify(next));
      links = next;
      render();
      toggle(false);
      $('links-edit').focus();
    } catch (issue) { error.textContent = issue instanceof TypeError ? 'Enter a valid website address.' : issue.message; }
  });
  render();
  return name => links.find(link => link.name.toLowerCase() === name.toLowerCase());
}

const dayMs = 86400000;
const dateAt = key => new Date(key + 'T12:00:00Z');
const shiftDay = (key, offset) => new Date(dateAt(key).getTime() + offset * dayMs).toISOString().slice(0, 10);
const dayDistance = (first, last) => (dateAt(last) - dateAt(first)) / dayMs;

export function dayKeys(today, count = 30) {
  return Array.from({ length: count }, (_, index) => shiftDay(today, index));
}

const dateKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
const timeText = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayText = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const shortWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const localInput = date => dateKey.format(date) + 'T' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
const minutesOfDay = date => date.getHours() * 60 + date.getMinutes();

function atMinute(day, minute) {
  const date = new Date(day + 'T00:00:00');
  date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  return date;
}

export function moveEvent(event, target, minute) {
  if (event.date) return { ...event, date: target, endDate: shiftDay(target, dayDistance(event.date, event.endDate)) };
  const originalStart = new Date(event.dateTime);
  const originalEnd = new Date(event.endDateTime);
  const start = atMinute(target, minute ?? minutesOfDay(originalStart));
  if (minute === undefined) start.setSeconds(originalStart.getSeconds(), originalStart.getMilliseconds());
  const end = new Date(start.getTime() + (originalEnd - originalStart));
  return { ...event, dateTime: start.toISOString(), endDateTime: end.toISOString() };
}

function onDay(event, key) {
  if (event.date) return event.date <= key && key < event.endDate;
  const start = dateKey.format(new Date(event.dateTime));
  const end = event.endDateTime ? dateKey.format(new Date(Date.parse(event.endDateTime) - 1)) : start;
  return start <= key && key <= (end < start ? start : end);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function eventTimes(event) {
  return event.date ? { date: event.date, endDate: event.endDate } :
    { dateTime: event.dateTime, endDateTime: event.endDateTime };
}

function timeKey(event) {
  return event.date ? event.date + '/' + event.endDate : Date.parse(event.dateTime) + '/' + Date.parse(event.endDateTime);
}

export function homeCalendar({ $, api, onChange = () => {} }) {
  const grid = $('calendar-grid');
  const status = $('calendar-status');
  const dialog = $('event-dialog');
  let connected = false;
  let previous;
  let request = 0;
  let anchor = dateKey.format(new Date());
  let view = 'month';
  let editing;
  let original;
  let lastMove;
  let dragging;
  let saving = false;
  let loading = false;
  let timelineScroll;
  let calendars = [];
  const demo = () => $('demo').checked;
  const canWrite = () => connected || demo();
  const today = () => dateKey.format(new Date());
  const visibleStart = () => view === 'week' ? shiftDay(anchor, -dateAt(anchor).getUTCDay()) : anchor;

  function switchDate(key) {
    anchor = key;
    load();
  }

  function showDialog(event, day, minute = 9 * 60, title = '', before = event, guests = []) {
    if (saving) return;
    if (!canWrite()) {
      status.textContent = $('demo').closest('label').hidden ? 'Connect a Google or Outlook calendar to add events.' : 'Connect a calendar or turn on demo mode to add events.';
      return;
    }
    editing = event;
    original = before;
    const writable = !event || event.editable;
    $('event-heading').textContent = event ? 'Event details' : 'Add event';
    $('event-fields').disabled = !writable;
    $('event-save').hidden = !writable;
    $('event-close').textContent = writable ? 'Cancel' : 'Close';
    $('event-error').textContent = writable || event.invited ? '' : 'This event can’t be changed from Bob.';
    const removable = Boolean(event && (event.removable ?? event.editable));
    $('event-delete').hidden = !removable;
    $('event-delete').textContent = event?.series ? 'Delete this date' : 'Delete event';
    $('event-delete-all').hidden = !removable || !event.series;
    $('event-guests').value = (event?.guests ?? []).map(guest => guest.email).join(', ') || guests.join(', ');
    const replies = (event?.guests ?? []).filter(guest => said[guest.response]);
    $('event-answers').hidden = !replies.length;
    $('event-answers').textContent = replies.map(guest => (guest.name || guest.email) + ': ' + said[guest.response]).join(' · ');
    $('event-invitation').hidden = !event?.invited;
    $('event-invitation-text').textContent = event?.invited ? (event.organizer || 'Someone') + ' invited you. ' + (said[event.response] ? 'You answered: ' + said[event.response] + '.' : 'Are you going?') : '';
    // Which calendar a new event goes on, when there is more than one.
    const several = !event && !demo() && calendars.length > 1;
    $('event-calendar-row').hidden = !several;
    if (several) {
      const chosen = $('event-calendar').value;
      $('event-calendar').replaceChildren(...calendars.map(row => new Option(row.name, row.id)));
      if (calendars.some(row => row.id === chosen)) $('event-calendar').value = chosen;
    }
    $('event-title').value = event?.title ?? title;
    $('event-notes').value = event?.notes ?? '';
    $('event-location').value = event?.location ?? '';
    $('event-color').value = event?.color || 'grape';
    $('event-all-day').checked = Boolean(event?.date);
    const start = event?.dateTime ? new Date(event.dateTime) : atMinute(day, minute);
    const end = event?.endDateTime ? new Date(event.endDateTime) : new Date(start.getTime() + 60 * 60000);
    $('event-start').type = event?.date ? 'date' : 'datetime-local';
    $('event-end').type = $('event-start').type;
    $('event-start').value = event?.date || localInput(start);
    $('event-end').value = event?.date ? shiftDay(event.endDate, -1) : localInput(end);
    dialog.showModal();
  }

  const said = { accepted: 'yes', declined: 'no', tentative: 'maybe' };

  // Deleting and answering an invitation: the server asks first, then this runs.
  async function change(path, body, done) {
    if (saving) return;
    saving = true;
    try {
      const result = await withApproval(api, await api(path, { ...body, demo: demo(), timeZone: zone() }));
      if (!result) return;
      if (dialog.open) dialog.close();
      onChange(done);
      await load(done);
      return true;
    } catch (error) {
      if (dialog.open) $('event-error').textContent = error.message;
      else throw error;
    } finally { saving = false; }
  }
  const removeEvent = (event, id = event.id) => change('calendar/delete', { id }, 'Deleted ' + event.title + '.');
  const dialogButton = (id, run) => $(id).addEventListener('click', () => { if (editing) run(editing); });
  dialogButton('event-delete', event => removeEvent(event));
  dialogButton('event-delete-all', event => removeEvent(event, event.series));
  for (const button of $('event-responses').querySelectorAll('button')) {
    button.addEventListener('click', () => { if (editing) change('calendar/respond', { id: editing.id, answer: button.dataset.answer }, 'Answered ' + editing.title + '.'); });
  }

  $('event-all-day').addEventListener('change', () => {
    const allDay = $('event-all-day').checked;
    const start = $('event-start').value.slice(0, 10) || anchor;
    const end = $('event-end').value.slice(0, 10) || start;
    $('event-start').type = allDay ? 'date' : 'datetime-local';
    $('event-end').type = $('event-start').type;
    $('event-start').value = allDay ? start : start + 'T09:00';
    $('event-end').value = allDay ? end : end + 'T10:00';
  });

  async function save(event, move = false, before) {
    if (saving) return false;
    const mode = demo();
    saving = true;
    $('event-save').disabled = true;
    try {
      const result = await withApproval(api, await api('calendar/save', { ...event, demo: mode, timeZone: zone(), move }));
      if (!result) {
        if (!dialog.open) status.textContent = 'Okay, nothing was changed.';
        return false;
      }
      const { event: saved } = result;
      if (before && timeKey(before) !== timeKey(saved)) {
        const { date, endDate, dateTime, endDateTime, ...details } = saved;
        lastMove = { mode, event: { ...details, ...eventTimes(before) } };
        onChange('Moved calendar event · ' + saved.title);
      } else {
        if (lastMove?.event.id === saved.id && lastMove.mode === mode) lastMove = undefined;
        onChange((event.id ? 'Updated calendar event · ' : 'Added calendar event · ') + saved.title);
      }
      if (dialog.open) dialog.close();
      await load(move ? 'Event moved.' : 'Event saved.');
      return true;
    } catch (error) {
      if (dialog.open) $('event-error').textContent = error.message;
      else status.textContent = error.message;
      return false;
    } finally {
      saving = false;
      $('event-save').disabled = false;
    }
  }

  $('event-close').addEventListener('click', () => { if (!saving) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  $('event-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (editing && !editing.editable) return;
    const allDay = $('event-all-day').checked;
    const start = $('event-start').value;
    const end = $('event-end').value;
    const times = allDay ? { date: start, endDate: shiftDay(end, 1) } :
      { dateTime: new Date(start).toISOString(), endDateTime: new Date(end).toISOString() };
    const guests = $('event-guests').value.split(/[\s,;]+/).filter(Boolean);
    const result = await save({
      id: editing?.id, version: editing?.version, title: $('event-title').value, notes: $('event-notes').value,
      location: $('event-location').value, color: editing?.color === $('event-color').value && !demo() ? undefined : $('event-color').value,
      ...times, guests, ...(editing || demo() || $('event-calendar-row').hidden ? {} : { calendar: $('event-calendar').value }),
    }, false, original);
    if (result) $('calendar-title').focus({ preventScroll: true });
  });

  function eventButton(event, key, displayTime = true) {
    const button = element('button', 'calendar-event');
    button.type = 'button';
    button.dataset.color = event.color || 'grape';
    const label = event.date ? 'All day' : !event.dateTime ? '' :
      dateKey.format(new Date(event.dateTime)) < key ? 'Continues' : timeText.format(new Date(event.dateTime));
    if (displayTime) button.append(element('span', 'event-time', label));
    button.append(element('strong', '', event.title));
    button.setAttribute('aria-label', [event.title, label].filter(Boolean).join(', '));
    button.addEventListener('click', click => {
      click.stopPropagation();
      showDialog(event, key);
    });
    if (event.editable) {
      button.draggable = true;
      button.addEventListener('dragstart', drag => {
        if (saving || loading) { drag.preventDefault(); return; }
        dragging = { event, key, mode: demo() };
        drag.dataTransfer.effectAllowed = 'move';
        drag.dataTransfer.setData('text/plain', event.id);
        grid.classList.add('calendar-dragging');
      });
      button.addEventListener('dragend', () => {
        dragging = null;
        grid.classList.remove('calendar-dragging');
        grid.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
      });
    }
    return button;
  }

  function receiveDrop(node, key, getMinute) {
    node.addEventListener('dragover', drag => {
      if (!dragging || dragging.mode !== demo() || saving || loading) return;
      drag.preventDefault();
      drag.dataTransfer.dropEffect = 'move';
      node.classList.add('drop-target');
    });
    node.addEventListener('dragleave', drag => {
      if (!node.contains(drag.relatedTarget)) node.classList.remove('drop-target');
    });
    node.addEventListener('drop', drag => {
      drag.preventDefault();
      node.classList.remove('drop-target');
      if (!dragging || dragging.mode !== demo() || saving || loading) return;
      const { event, key: sourceDay } = dragging;
      dragging = null;
      grid.classList.remove('calendar-dragging');
      const targetDay = shiftDay(key, -dayDistance(event.date || dateKey.format(new Date(event.dateTime)), sourceDay));
      const minute = getMinute && !event.date ? getMinute(drag) : undefined;
      if (key === sourceDay && minute === undefined) return;
      save(moveEvent(event, targetDay, minute), true, event);
    });
  }

  function addButton(key) {
    const add = element('button', 'calendar-add', '+');
    add.type = 'button';
    add.disabled = !canWrite();
    add.setAttribute('aria-label', 'Add event on ' + longDay.format(dateAt(key)));
    add.addEventListener('click', click => {
      click.stopPropagation();
      showDialog(null, key);
    });
    return add;
  }

  function drawMonth(days, events) {
    const offset = dateAt(days[0]).getUTCDay();
    const headers = dayKeys(shiftDay(days[0], -offset), 7).map(key =>
      element('div', 'calendar-weekday', shortWeekday.format(dateAt(key))));
    const padding = Array.from({ length: offset }, () => element('div', 'calendar-padding'));
    const cells = days.map(key => {
      const cell = element('section', 'calendar-date');
      if (key === today()) cell.classList.add('calendar-today');
      const heading = element('h3', 'calendar-day-heading');
      const date = element('time', '', dayText.format(dateAt(key)));
      date.dateTime = key;
      if (key === today()) date.setAttribute('aria-current', 'date');
      heading.append(date, addButton(key));
      cell.append(heading);
      const list = element('ul');
      for (const event of events.filter(item => onDay(item, key))) {
        const row = element('li', event.date ? 'calendar-all-day' : '');
        row.append(eventButton(event, key));
        list.append(row);
      }
      if (list.children.length) cell.append(list);
      cell.addEventListener('click', () => showDialog(null, key));
      receiveDrop(cell, key);
      return cell;
    });
    const trailing = Array.from({ length: (7 - (offset + cells.length) % 7) % 7 }, () => element('div', 'calendar-padding'));
    grid.replaceChildren(...headers, ...padding, ...cells, ...trailing);
  }

  function timeColumn(key, events) {
    const track = element('div', 'week-track');
    const slot = pointer => {
      const bounds = track.getBoundingClientRect();
      return Math.max(0, Math.min(1425, Math.floor((pointer.clientY - bounds.top) / bounds.height * 96) * 15));
    };
    track.addEventListener('click', click => showDialog(null, key, slot(click)));
    receiveDrop(track, key, slot);
    const lanes = [];
    const blocks = events.filter(event => !event.date && onDay(event, key)).map(event => {
      const start = dateKey.format(new Date(event.dateTime)) < key ? 0 : minutesOfDay(new Date(event.dateTime));
      const end = event.endDateTime && dateKey.format(new Date(event.endDateTime)) === key
        ? minutesOfDay(new Date(event.endDateTime)) : 1440;
      const lane = lanes.findIndex(value => value <= start);
      const column = lane < 0 ? lanes.length : lane;
      lanes[column] = Math.max(start + 15, end);
      return { event, start, end: lanes[column], column };
    });
    for (const { event, start, end, column } of blocks) {
      const block = eventButton(event, key);
      block.classList.add('week-event');
      block.style.top = (start / 1440 * 100) + '%';
      block.style.height = ((end - start) / 1440 * 100) + '%';
      block.style.left = (column / lanes.length * 100) + '%';
      block.style.width = (100 / lanes.length) + '%';
      track.append(block);
    }
    return track;
  }

  function drawWeek(days, events) {
    const header = element('div', 'week-header');
    header.append(element('div', 'week-time-heading', 'All day'));
    for (const key of days) {
      const cell = element('div', 'week-day-label');
      if (key === today()) cell.classList.add('calendar-today');
      const heading = element('h3', 'calendar-day-heading', dayText.format(dateAt(key)));
      heading.append(addButton(key));
      cell.append(heading);
      for (const event of events.filter(item => item.date && onDay(item, key))) cell.append(eventButton(event, key, false));
      cell.addEventListener('click', () => showDialog(null, key));
      receiveDrop(cell, key);
      header.append(cell);
    }
    const times = element('div', 'week-time-scale');
    for (let index = 0; index < 24; index++) times.append(element('div', '', timeText.format(atMinute(days[0], index * 60))));
    const week = element('div', 'week-table');
    week.append(header, times, ...days.map(key => timeColumn(key, events)));
    const scroller = element('div', 'week-scroll');
    scroller.append(week);
    grid.replaceChildren(scroller);
    scroller.scrollTop = timelineScroll ?? 6 * 48;
    scroller.addEventListener('scroll', () => { timelineScroll = scroller.scrollTop; });
  }

  function render(days, events) {
    const first = dayText.format(dateAt(days[0]));
    const last = dayText.format(dateAt(days.at(-1)));
    $('calendar-range').textContent = first + ' – ' + last;
    $('calendar-week-view').setAttribute('aria-pressed', String(view === 'week'));
    $('calendar-month-view').setAttribute('aria-pressed', String(view === 'month'));
    grid.classList.toggle('calendar-week-mode', view === 'week');
    if (view === 'week') drawWeek(days, events);
    else drawMonth(days, events);
  }

  async function load(message) {
    const id = ++request;
    const mode = demo();
    const days = dayKeys(visibleStart(), view === 'week' ? 7 : 30);
    loading = true;
    render(days, []);
    if (!connected && !mode) {
      loading = false;
      $('calendar-refresh').disabled = false;
      status.textContent = 'Connect a Google or Outlook calendar in Connections to see it here.';
      return;
    }
    $('calendar-refresh').disabled = true;
    status.textContent = 'Loading calendar…';
    try {
      const result = await api('brief', { period: 'home', demo: mode, timeZone: zone(), anchor: days[0], length: days.length });
      if (id !== request) return;
      status.textContent = (message ? message + ' ' : '') + (mode ? 'Demo calendar' : result.trouble || 'Your calendar is up to date.');
      render(days, result.events);
      if (!mode) calendars = (await api('calendars').catch(() => ({ calendars }))).calendars;
    } catch (error) {
      if (id === request) status.textContent = error.message;
    } finally {
      if (id === request) {
        loading = false;
        $('calendar-refresh').disabled = false;
      }
    }
  }

  $('calendar-prev').addEventListener('click', () => switchDate(shiftDay(anchor, view === 'week' ? -7 : -30)));
  $('calendar-next').addEventListener('click', () => switchDate(shiftDay(anchor, view === 'week' ? 7 : 30)));
  $('calendar-today').addEventListener('click', () => switchDate(today()));
  $('calendar-week-view').addEventListener('click', () => { view = 'week'; load(); });
  $('calendar-month-view').addEventListener('click', () => { view = 'month'; load(); });
  $('calendar-refresh').addEventListener('click', () => load());
  $('demo').addEventListener('change', () => update({ calendarConnected: connected }));
  function update(state) {
    connected = state.calendarConnected;
    const current = String(connected) + ':' + demo() + ':' + today();
    if (previous === current) return;
    previous = current;
    if (dialog.open) dialog.close();
    if (!$('calendar').hidden) load();
  }
  return {
    update,
    show: load,
    canUndoMove() { return Boolean(lastMove && lastMove.mode === demo() && canWrite()); },
    async undoMove() {
      if (!lastMove || lastMove.mode !== demo() || !canWrite()) throw new Error('There is no recent move to undo in this calendar.');
      if (saving) throw new Error('Wait for the calendar to finish saving.');
      const { event, mode } = lastMove;
      saving = true;
      try {
        if (!await withApproval(api, await api('calendar/save', { ...event, demo: mode, timeZone: zone(), move: true }))) return 'Okay, nothing was changed.';
        lastMove = undefined;
        onChange('Undid calendar move · ' + event.title);
        if (!$('calendar').hidden) await load('Move undone.');
        return 'Restored the earlier time for ' + event.title + '.';
      } finally { saving = false; }
    },
    removeEvent,
    openEditor({ title, day, minute, event, guests }) {
      const key = day || event?.date || (event?.dateTime && dateKey.format(new Date(event.dateTime))) || today();
      if (key !== anchor) switchDate(key);
      const details = event?.editable && (day || minute !== undefined) ? moveEvent(event, key, minute) : event;
      showDialog(details, key, minute, title, event, guests);
    },
  };
}
