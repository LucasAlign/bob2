// Requests the way a person who isn't comfortable with computers actually types them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { intentFor, isCancel, scamSigns, tidyTypos } from '../public/everyday.js';
import { pickIndex } from '../public/find.js';

const read = phrase => intentFor(tidyTypos(phrase), new Date(2026, 11, 9, 15, 0));

test('fixes common typos before reading a request', () => {
  assert.equal(tidyTypos('remnd me tomorow to take my pils'), 'remind me tomorrow to take my pills');
  assert.equal(tidyTypos('the artical i cant find'), 'the article i can\'t find');
  assert.equal(read('remnd me to take my pils at 8').kind, 'reminder');
  assert.equal(read('remind me tomorow to call the docter').text, 'Call the doctor');
});

test('questions about email find it instead of starting a new email', () => {
  assert.equal(read('did mark ever email me about the roof').kind, 'find');
  assert.equal(read('the artical i sent to the garden club').kind, 'find');
  assert.equal(read('how do i get my email on here').kind, 'unknown');
  assert.equal(read('get rid of the email from the library').kind, 'unknown');
  assert.equal(read('email jo saying hi').kind, 'email');
  assert.equal(read('Can you write an email to Mark about the roof').kind, 'email');
  assert.equal(read('whats new in my email').kind, 'inbox');
});

test('“cancel” and “never mind” stop what Bob was doing', () => {
  for (const phrase of ['cancel', 'cancel that', 'Never mind.', 'nevermind', 'stop', 'forget it', 'no thanks', 'ok never mind']) {
    assert.equal(isCancel(phrase), true, phrase);
  }
  for (const phrase of ['cancel my dentist appointment', 'stop by the store', 'forget that Jo lives in Denver']) {
    assert.equal(isCancel(phrase), false, phrase);
  }
});

test('spots the usual scams as a safety net', () => {
  assert.equal(scamSigns('i got a letter saying i owe the IRS money and have to pay with gift cards today'), true);
  assert.equal(scamSigns('a man called and said my social security number is suspended and i have to pay a fine today'), true);
  assert.equal(scamSigns('an email says i won the lottery'), true);
  assert.equal(scamSigns('remind me to pay the water bill friday'), false);
});

test('“open it” and “the second one” pick from what Bob just showed', () => {
  const items = [{ source: 'file', kind: 'document' }, { source: 'email' }, { source: 'file', kind: 'photo' }];
  assert.equal(pickIndex('open it', items), 0);
  assert.equal(pickIndex('yes that’s it', items), 0);
  assert.equal(pickIndex('the second one', items), 1);
  assert.equal(pickIndex('number 3', items), 2);
  assert.equal(pickIndex('open the email', items), 1);
  assert.equal(pickIndex('the last one', items), 2);
  assert.equal(pickIndex('open the budget spreadsheet', items), null);
  assert.equal(pickIndex('find my resume', items), null);
});
