// Bob's text has to stay easy to read: strong contrast on the light screens, and nothing tiny.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('public/style.css', 'utf8');
const color = name => css.match(new RegExp('--' + name + ': (#[0-9a-f]{6});'))[1];
const luminance = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
  .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
const contrast = (one, two) => {
  const [dark, light] = [luminance(one), luminance(two)].sort((a, b) => a - b);
  return (light + .05) / (dark + .05);
};

test('text stands out from every background it sits on', () => {
  for (const background of ['page', 'surface', 'raised', 'field']) {
    assert.ok(contrast(color('text'), color(background)) >= 7, 'text on ' + background);
    assert.ok(contrast(color('muted'), color(background)) >= 4.5, 'muted on ' + background);
    assert.ok(contrast(color('accent'), color(background)) >= 4.5, 'links on ' + background);
  }
  for (const [, background, text] of css.matchAll(/--event-bg: (#\w{6}); --event-line: #\w{6}; --event-text: (#\w{6})/g)) {
    assert.ok(contrast(text, background) >= 7, 'calendar event ' + text + ' on ' + background);
  }
});

test('no text is smaller than 13.5 pixels', () => {
  const base = Number(css.match(/font: ([\d.]+)%/)[1]) / 100 * 16;
  for (const [, size] of css.matchAll(/font-size: ([\d.]+)rem/g)) assert.ok(size * base >= 13.5, size + 'rem is too small');
});
