// Sample emails and files for demo mode, so Bob can be tried without Google or the Windows companion.
const day = 86400000;

export function demoMail(now = Date.now()) {
  const at = days => now - days * day;
  return [
    { id: 'demo-mark-roof', threadId: 'demo-mark-roof', subject: 'Roof estimate for the back porch', from: 'Mark Ellis <mark@example.com>',
      to: 'me@example.com', date: at(31), unread: false, starred: false, inInbox: true,
      body: 'Hi,\n\nI came by and looked at the porch roof. The estimate is $2,400 for new shingles and flashing. I can start the week of the 14th if that works for you.\n\nLet me know,\nMark' },
    { id: 'demo-mark-gutters', threadId: 'demo-mark-gutters', subject: 'Gutters', from: 'Mark Ellis <mark@example.com>',
      to: 'me@example.com', date: at(9), unread: true, starred: false, inInbox: true,
      body: 'Quick note: while I was up there I noticed the gutters on the north side are loose. Want me to add that to the job?\n\nMark' },
    { id: 'demo-jo-dinner', threadId: 'demo-jo-dinner', subject: 'Dinner Sunday?', from: 'Jo Rivera <jo@example.com>',
      to: 'me@example.com', date: at(2), unread: true, starred: false, inInbox: true,
      body: 'Are you free for dinner Sunday around 6? I can pick you up.\n\nLove, Jo' },
    { id: 'demo-library', threadId: 'demo-library', subject: 'Your library books are due Friday', from: 'City Library <notices@library.example.org>',
      to: 'me@example.com', date: at(4), unread: false, starred: false, inInbox: true,
      body: 'Two items are due Friday: "The Overstory" and "Birding Basics". You can renew online or by phone.' },
    { id: 'demo-club', threadId: 'demo-club', subject: 'Garden club newsletter – spring planting', from: 'Garden Club <news@garden.example.org>',
      to: 'me@example.com', date: at(20), unread: false, starred: true, inInbox: true,
      body: 'This month: starting tomatoes indoors, the seed swap on the 21st, and a thank-you to everyone who wrote articles for the newsletter.' },
    { id: 'demo-sent-article', threadId: 'demo-sent-article', subject: 'My article for the newsletter', from: 'Me <me@example.com>',
      to: 'Garden Club <news@garden.example.org>', date: at(6), unread: false, starred: false, inInbox: false,
      body: 'Here is my article about winter birds for the next newsletter. Let me know if it is too long.' },
  ].map(row => ({ ...row, snippet: row.body.replace(/\s+/g, ' ').slice(0, 140), url: 'https://mail.google.com/' }));
}

export function demoFiles(now = Date.now()) {
  const at = days => new Date(now - days * day).toISOString();
  return [
    { id: '00000000-0000-4000-8000-000000000001', name: 'Winter birds at the feeder.docx', folder: 'Documents › Writing', modified: at(6),
      preview: 'Every January the chickadees return first. This year I counted eleven at the feeder before breakfast…' },
    { id: '00000000-0000-4000-8000-000000000002', name: 'Letter to the bank about the late fee.docx', folder: 'Documents', modified: at(52),
      preview: 'Dear Customer Service, I am writing about the late fee charged on my account in October…' },
    { id: '00000000-0000-4000-8000-000000000003', name: 'Household budget 2026.xlsx', folder: 'Documents › Money', modified: at(12), preview: '' },
    { id: '00000000-0000-4000-8000-000000000004', name: 'Porch roof estimate.pdf', folder: 'Downloads', modified: at(30),
      preview: 'Ellis Home Repair · Estimate · Porch roof shingles and flashing · $2,400' },
    { id: '00000000-0000-4000-8000-000000000005', name: 'Christmas morning.jpg', folder: 'Pictures', modified: new Date(new Date(now).getFullYear() - 1, 11, 25, 9).toISOString(), preview: '' },
    { id: '00000000-0000-4000-8000-000000000006', name: 'Recipe – Jo’s apple cake.txt', folder: 'Desktop', modified: at(80),
      preview: '2 cups flour, 1 cup sugar, 3 apples, cinnamon. Bake at 350 for 45 minutes.' },
    { id: '00000000-0000-4000-8000-000000000007', name: 'Resume 2026.docx', folder: 'Documents', modified: at(140), preview: 'Experienced bookkeeper with twenty years…' },
  ];
}
