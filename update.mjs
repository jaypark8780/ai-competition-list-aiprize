// Writes README.md from the public listings on https://aiprize.net.
//   node update.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SITE = 'https://aiprize.net';
const README = new URL('README.md', import.meta.url);
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

async function get(url, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      return await res.text();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    }
  }
}

// Listing text comes from many organizers' pages, so nothing in it may act as Markdown or HTML.
const text = (value) => {
  const line = String(value ?? '').replace(/\s+/g, ' ').trim()
    .replace(/&(?=#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|~]/g, '\\$&')
    .replace(/@/g, '&#64;').replace(/(https?):\/\//gi, '$1&#58;//').replace(/\bwww\./gi, 'www&#46;');
  // GitHub reads the text between two dollar signs as a formula.
  return line.split('$').length > 2 ? line.replace(/\$/g, '&#36;') : line;
};
const shorten = (value, max) => (value.length <= max ? value : `${value.slice(0, max).replace(/\s+\S*$/, '')}…`);

const day = (iso) => Date.parse(`${iso}T00:00:00Z`);
const format = (iso, options) => new Date(day(iso)).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const fullDate = (iso) => format(iso, { month: 'short', day: 'numeric', year: 'numeric' });
const dates = (l) => {
  if (!l.primaryDate) return 'Rolling';
  if (l.dateBasis !== 'event_start' || !l.eventEnd || l.eventEnd <= l.primaryDate) return fullDate(l.primaryDate);
  if (l.primaryDate.slice(0, 4) !== l.eventEnd.slice(0, 4)) return `${fullDate(l.primaryDate)} – ${fullDate(l.eventEnd)}`;
  const end = l.primaryDate.slice(0, 7) === l.eventEnd.slice(0, 7) ? String(Number(l.eventEnd.slice(8)))
    : format(l.eventEnd, { month: 'short', day: 'numeric' });
  return `${format(l.primaryDate, { month: 'short', day: 'numeric' })}–${end}, ${l.primaryDate.slice(0, 4)}`;
};

// Non-breaking spaces keep a date on one line in a narrow column.
const dateCell = (l) => dates(l).replace(/(?<!–) (?!–)/g, '\u00a0');

// Only the day is known, so it counts until it has ended in the last time zone on earth, UTC-12.
const isOpen = (l) => {
  if (!l.primaryDate) return l.dateBasis === 'rolling';
  const last = l.dateBasis === 'event_start' && l.eventEnd > l.primaryDate ? l.eventEnd : l.primaryDate;
  return now < day(last) + 1.5 * DAY;
};

const title = (l) => {
  const name = l.name.trim();
  const edition = l.edition?.trim();
  return edition && !name.toLowerCase().includes(edition.toLowerCase()) ? `${name} ${edition}` : name;
};
const link = (l) => `[${text(title(l))}](${SITE}/listings/${Number(l.id)})`;

// Online listings are stored with country "USA" and city "Online", which says nothing about the place.
const place = (l) => {
  const city = l.city?.trim() ?? '';
  const online = l.details?.format === 'online';
  if (city.toLowerCase() === 'online' || (online && !city)) return 'Online';
  if (online) return `Online (${text(l.country)})`;
  // Without a city, country "USA" is only the site's default. The venue is what the organizer states.
  const venue = l.details?.venue?.trim();
  if (!city && venue) {
    if (/\b(online|virtual)\b/i.test(venue)) return 'Online';
    return text(l.country === 'USA' || venue.includes(l.country) ? venue : `${venue}, ${l.country}`);
  }
  return text(city && city !== l.country ? `${city}, ${l.country}` : l.country);
};

const prize = (l) => {
  const value = l.details?.prize?.trim();
  if (!value) return '–';
  if (!/\d/.test(value) && value.length > 45) return 'See page';
  const note = l.prizeType && l.prizeType !== 'Cash' ? `<br>_${text(l.prizeType.replace(/^Not confirmed as cash\..*/, 'Cash not confirmed'))}_` : '';
  return text(shorten(value, 90)) + note;
};
const fee = (l) => (l.details?.entryFee ? text(shorten(l.details.entryFee, 70)) : '–');

const deadlineColumns = [['Competition', link], ['Enter by', dateCell], ['Where', place], ['Entry fee', fee], ['Prize', prize]];
const eventColumns = [['Event', link], ['Takes place', dateCell], ['Where', place], ['Entry fee', fee], ['Prize', prize]];
const plainColumns = [['Event', link], ['Takes place', dateCell], ['Where', place], ['Cost', fee]];
const grantColumns = [['Program', link], ['What it is', (l) => text(shorten(l.summary ?? '', 160))]];
const table = (columns, rows) => [
  `| ${columns.map(([name]) => name).join(' | ')} |`,
  `| ${columns.map(() => '---').join(' | ')} |`,
  ...rows.map((l) => `| ${columns.map(([, cell]) => cell(l)).join(' | ')} |`),
].join('\n');

const { data } = JSON.parse(await get(`${SITE}/api/query`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'listings.list', args: {} }),
}));

// The same event can arrive from two sources, for example "CruzHacks 2027" and "Cruzhacks".
// Keep the one that states an application deadline.
const key = (l) => `${l.country}|${title(l).toLowerCase().replace(/:.*$/, '').replace(/\b20\d\d\b/g, '').replace(/[^\p{L}\p{N}]/gu, '')}`;
const open = [];
for (const l of data.filter((row) => !row.archived && isOpen(row))
  .sort((a, b) => (a.dateBasis === 'event_start') - (b.dateBasis === 'event_start') || a.id - b.id)) {
  const twin = open.find((o) => key(o) === key(l) && o.primaryDate && l.primaryDate
    && Math.abs(day(o.primaryDate) - day(l.primaryDate)) <= 7 * DAY);
  if (!twin) open.push(l);
}
open.sort((a, b) => (a.primaryDate ?? '9').localeCompare(b.primaryDate ?? '9') || title(a).localeCompare(title(b)));

// A sudden drop means the site or this script is broken: keep the last good list.
const before = existsSync(README) ? (readFileSync(README, 'utf8').match(/\(https:\/\/aiprize\.net\/listings\/\d+\)/g) ?? []).length : 0;
if (open.length < 20 || open.length * 2 < before) throw new Error(`Only ${open.length} open listings (${before} links before); README.md not changed`);

// Whether a prize is cash is stated on each listing page.
const unescape = (html) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
for (const l of open.filter((row) => row.details?.prize)) {
  const page = await get(`${SITE}/listings/${Number(l.id)}`);
  const found = /<dt>Prize type<\/dt><dd>([^<]*)<\/dd>/.exec(page);
  if (found) l.prizeType = unescape(found[1]);
}

const kind = (...kinds) => open.filter((l) => kinds.includes(l.kind));
const byDeadline = (rows) => rows.filter((l) => l.dateBasis !== 'event_start');
const byEvent = (rows) => rows.filter((l) => l.dateBasis === 'event_start');
const today = new Date(now).toISOString().slice(0, 10);
const soon = byDeadline(open).filter((l) => l.primaryDate && day(l.primaryDate) <= day(today) + 7 * DAY);

const sections = [
  ['Film, video and art', 'AI-made films, ads, music videos and artwork', deadlineColumns, byDeadline(kind('creative')), 'creative'],
  ['Research and data science', 'Models, agents and predictions scored on a leaderboard or by judges', deadlineColumns, byDeadline(kind('research')), 'research'],
  ['Hackathons to enter', 'Build something with AI and submit it before the date', deadlineColumns, byDeadline(kind('hackathon')), 'hackathons'],
  ['Hackathons and challenges to attend', 'Listed by event day; sign-up can end earlier', eventColumns, byEvent(kind('hackathon', 'creative', 'research')), 'hackathons'],
  ['Grants and startup credits', 'Funding and free credits for AI work, no fixed date', grantColumns, kind('grant'), 'grants'],
  ['Conferences', 'AI conferences and summits, by event day', plainColumns, kind('conference'), 'conferences'],
  ['Exhibitions and showcases', 'Demos and shows, by event day', plainColumns, kind('exhibition'), 'exhibitions'],
].filter(([, , , rows]) => rows.length);

const anchor = (heading) => heading.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/ /g, '-');
const competitions = kind('creative', 'research', 'hackathon').length;

writeFileSync(README, `# AI Competition List by AIprize.net

Where can you enter your AI film, model, agent or app next? This is the daily list from [AIprize.net](${SITE}/): ${competitions} AI competitions and hackathons around the world, and the grants, conferences and exhibitions around them.

Last update: ${fullDate(today)} (UTC)

| Looking for | What you'll find | Listed |
| --- | --- | --- |
${sections.map(([heading, about, , rows]) => `| [${heading}](#${anchor(heading)}) | ${about} | ${rows.length} |`).join('\n')}

Pick a name to open its page on AIprize.net, with the details and the organizer's official link. We collect listings automatically, so confirm the date, prize and rules with the organizer before you enter. To see everything by month, use the [calendar](${SITE}/calendar).
${soon.length ? `
### Last chance this week

${soon.map((l) => `- ${link(l)}, ${dates(l)}`).join('\n')}
` : ''}
${sections.map(([heading, about, columns, rows, path]) => `## ${heading}\n\n${about}. [See them on AIprize.net](${SITE}/${path}).\n\n${table(columns, rows)}`).join('\n\n')}

## Good to know

- This file is rebuilt automatically every day, so changes made to it by hand are overwritten.
- A competition stays here until its last day has ended everywhere. The organizer's page has the exact closing hour.
- Prizes are the organizer's own figures. "Cash not confirmed" means the amount may include credits, software or other prizes. A dash means we found no prize or fee.
- Running a competition, or spotted a mistake? [Submit it](${SITE}/submit) or [write to us](${SITE}/contact). Entry tips are on the [blog](${SITE}/blog).
`);
console.log(`README.md: ${open.length} listings, ${competitions} competitions`);
