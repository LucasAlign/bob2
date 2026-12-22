// Outlook.com and Microsoft 365 calendars, for accounts connected with the Microsoft sign-in.
// The same methods as googleCalendar in google.mjs: calendars, events, get, save, remove, respond.
// Outlook itself emails the guests when an event with guests is added, changed, or deleted, so the server
// only does that from an approval (approvals.mjs).

import { b64, graphAccess, graphRequest, linkedId, unb64 } from './mail-accounts.mjs';

const problem = (status, message) => Object.assign(new Error(message), { status });
const fields = 'id,changeKey,iCalUId,subject,body,start,end,isAllDay,location,attendees,organizer,isOrganizer,isCancelled,type,seriesMasterId,responseStatus,showAs';
const responses = { accepted: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative', organizer: 'accepted' };
// Times are asked for and sent in UTC. All-day events are plain dates.
const prefer = { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' };
const utc = value => new Date(value.dateTime.slice(0, 19) + 'Z').toISOString();
const graphTime = iso => ({ dateTime: new Date(iso).toISOString().slice(0, 19), timeZone: 'UTC' });
const graphDay = day => ({ dateTime: day + 'T00:00:00', timeZone: 'UTC' });

export function outlookEvent(account, item, calendar = { name: account.email, writable: true }) {
  const mine = item.isOrganizer !== false;
  const organizer = item.organizer?.emailAddress ?? {};
  return {
    id: linkedId(account.id, b64(item.id)), version: item.changeKey, title: (item.subject || 'Untitled event').slice(0, 180),
    notes: item.body?.content?.trim() || undefined, location: item.location?.displayName || undefined, color: 'sky',
    editable: Boolean(calendar.writable && mine && !item.isCancelled), removable: Boolean(calendar.writable),
    ...(item.isAllDay ? { date: item.start.dateTime.slice(0, 10), endDate: item.end.dateTime.slice(0, 10) } : { dateTime: utc(item.start), endDateTime: utc(item.end) }),
    calendar: calendar.name,
    guests: (item.attendees ?? []).filter(row => row.type !== 'resource' && row.emailAddress?.address &&
      ![account.email, mine ? organizer.address : ''].some(email => email?.toLowerCase() === row.emailAddress.address.toLowerCase()))
      .slice(0, 200).map(row => ({ email: row.emailAddress.address, name: row.emailAddress.name ?? '', response: responses[row.status?.response] ?? '' })),
    ...(mine ? {} : { invited: true, organizer: organizer.name || organizer.address || '', response: responses[item.responseStatus?.response] ?? '' }),
    repeats: Boolean(item.type && item.type !== 'singleInstance'),
    ...(item.seriesMasterId ? { series: linkedId(account.id, b64(item.seriesMasterId)) } : {}),
    ...(item.showAs === 'free' ? { free: true } : {}), uid: item.iCalUId,
  };
}

export function outlookCalendar(account, save) {
  const eventPath = ref => '/me/events/' + encodeURIComponent(unb64(ref));
  async function ask(path, options = {}) {
    const access = await graphAccess(account, save);
    try { return await graphRequest(access, path, { ...options, headers: { ...prefer, ...options.headers } }); }
    catch (error) {
      if (error.answer === 404) throw problem(404, 'That event is no longer there.');
      if (error.answer === 403) throw problem(403, 'Outlook did not allow this change.');
      if ([409, 412].includes(error.answer)) throw problem(409, 'The event changed. Refresh and try again.');
      throw error;
    }
  }
  const list = async () => ((await ask('/me/calendars?$top=50&$select=id,name,canEdit,isDefaultCalendar')).value ?? []).slice(0, 15)
    .map(row => ({ id: row.id, name: row.isDefaultCalendar ? account.email : account.email + ' · ' + row.name, writable: row.canEdit !== false, main: Boolean(row.isDefaultCalendar) }));
  async function eventsOn(calendar, start, end) {
    const items = [];
    const size = 200;
    for (let skip = 0; skip < 2000; skip += size) {
      const { value = [] } = await ask('/me/calendars/' + encodeURIComponent(calendar.id) + '/calendarView?' + new URLSearchParams({
        startDateTime: new Date(start).toISOString(), endDateTime: new Date(end).toISOString(), $top: String(size), $skip: String(skip), $orderby: 'start/dateTime', $select: fields }));
      items.push(...value);
      if (value.length < size) break;
    }
    return items.filter(item => !item.isCancelled).map(item => outlookEvent(account, item, calendar));
  }
  const raw = ref => ask(eventPath(ref) + '?$select=' + fields);
  // Outlook gives every change a new mark. An older one means the person hasn't seen the latest version.
  const current = async (ref, version) => {
    const item = await raw(ref);
    if (version && item.changeKey !== version) throw problem(409, 'The event changed. Refresh and try again.');
    return item;
  };
  return {
    calendars: async () => (await list()).filter(row => row.writable).map(row => ({ id: row.main ? '' : b64(row.id), name: row.name })),
    async events({ start, end }) {
      const calendars = await list();
      const results = await Promise.allSettled(calendars.map(calendar => eventsOn(calendar, start, end)));
      const failed = results.find((result, index) => result.status === 'rejected' && (calendars[index].main || result.reason.status === 401));
      if (failed) throw failed.reason;
      return results.flatMap(result => result.value ?? []);
    },
    get: async ref => outlookEvent(account, await raw(ref)),
    async save(event, { move = false } = {}) {
      const before = event.id ? await current(event.id, event.version) : null;
      const times = event.date ? { isAllDay: true, start: graphDay(event.date), end: graphDay(event.endDate) } :
        { isAllDay: false, start: graphTime(event.dateTime), end: graphTime(event.endDateTime) };
      const changes = { ...times };
      if (!move) {
        const known = before && outlookEvent(account, before);
        // Only what changed is sent. Outlook keeps things like a video-call link inside the notes, so untouched notes stay as they are.
        if (event.title !== known?.title) changes.subject = event.title;
        if ((event.notes ?? '') !== (known?.notes ?? '')) changes.body = { contentType: 'text', content: event.notes ?? '' };
        if ((event.location ?? '') !== (known?.location ?? '')) changes.location = { displayName: event.location ?? '' };
        if (event.guests) {
          const wanted = event.guests.map(guest => guest.email.toLowerCase());
          const have = (known?.guests ?? []).map(guest => guest.email.toLowerCase());
          if (wanted.length !== have.length || wanted.some(email => !have.includes(email))) {
            const kept = (before?.attendees ?? []).filter(row => { const email = row.emailAddress?.address?.toLowerCase(); return wanted.includes(email) || !have.includes(email); });
            changes.attendees = [...kept, ...wanted.filter(email => !have.includes(email)).map(address => ({ emailAddress: { address }, type: 'required' }))];
          }
        }
      }
      const item = event.id ? await ask(eventPath(event.id), { method: 'PATCH', body: changes }) :
        await ask(event.calendar ? '/me/calendars/' + encodeURIComponent(unb64(event.calendar)) + '/events' : '/me/events', { method: 'POST', body: changes });
      return outlookEvent(account, item);
    },
    async remove(ref, version) {
      await current(ref, version);
      await ask(eventPath(ref), { method: 'DELETE' });
    },
    async respond(ref, answer) {
      await ask(eventPath(ref) + '/' + { accepted: 'accept', tentative: 'tentativelyAccept', declined: 'decline' }[answer], { method: 'POST', body: { sendResponse: true } });
      // Outlook takes a declined invitation off the calendar.
      return answer === 'declined' ? null : outlookEvent(account, await raw(ref));
    },
  };
}
