// Name-and-password logins, for people without a Google account. An admin makes them on /admin.
// Only a salted scrypt hash is kept, so a forgotten password can't be looked up, only replaced.

import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const cost = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const shortestPassword = 10;
export const longestPassword = 200;

// Short, common words that are easy to read out over the phone and type on a phone keyboard.
const words = ('apple april autumn bacon baker banana barn basket beach berry bird blanket blue boat bread breeze brick bridge ' +
  'brook butter button cabin camel candle canyon carrot castle cedar cherry circle cloud clover coffee copper corner cotton ' +
  'cricket daisy dance desert dinner dolphin dragon eagle engine falcon farmer feather fiddle field finger flower forest ' +
  'fossil garden ginger golden grape guitar hammer harbor hazel honey island jacket jelly jungle kettle kitten ladder lemon ' +
  'lily lion maple marble market meadow melon mirror monkey morning mountain muffin music nickel ocean olive orange orchard ' +
  'otter paddle paper parrot peach pencil pepper piano picnic pillow planet pocket pony potato pumpkin purple rabbit rainbow ' +
  'ribbon river robin rocket saddle salmon sandal shadow silver summer sunset table tiger tomato tulip turtle valley velvet ' +
  'violet wagon walnut water willow window winter yellow').split(' ');

// For example "maple-river-otter-482".
export const easyPassword = () => [0, 1, 2].map(() => words[randomInt(words.length)]).join('-') + '-' + randomInt(100, 1000);

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await derive(password, salt, 32, cost)).toString('hex');
}

// With no saved hash (nobody has that name) this still does the same work, so the time taken
// doesn't reveal which names exist.
export async function passwordMatches(password, saved) {
  const [salt, hash] = (saved ?? '00'.repeat(16) + ':' + '00'.repeat(32)).split(':').map(part => Buffer.from(part, 'hex'));
  const same = timingSafeEqual(await derive(password, salt, 32, cost), hash);
  return Boolean(saved) && same;
}

// Slows down guessing: after `limit` wrong tries for one name, that name has to wait.
export function guessLimit({ limit = 10, wait = 15 * 60000, most = 5000, now = Date.now } = {}) {
  const tries = new Map();
  return {
    // Counts the try before the password is checked, so many tries sent at once are all counted.
    allow(name) {
      const time = now();
      for (const [key, entry] of tries) if (entry.until <= time) tries.delete(key);
      const entry = tries.get(name) ?? { count: 0, until: time + wait };
      if (entry.count >= limit) return false;
      if (!tries.has(name) && tries.size >= most) return false;
      entry.count++;
      tries.set(name, entry);
      return true;
    },
    clear: name => tries.delete(name),
  };
}
