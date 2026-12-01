import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, snapSampleRate, expectsReply } from '../src/device/commands.js';
import { buildDidl, parseDidl, hmsToSeconds, secondsToHms } from '../src/upnp/didl.js';

test('light commands match the strings the original app sends', () => {
  assert.equal(commands.power(true), 'FFAA MODE START BB');
  assert.equal(commands.power(false), 'FFAA MODE STOP BB');
  assert.equal(commands.effect(1), 'FFAA MODE CHOICE 01 BB');
  assert.equal(commands.effect(9), 'FFAA MODE CHOICE 09 BB');
  assert.equal(commands.effect(10), 'FFAA MODE CHOICE 10 BB');
  assert.equal(commands.relay(3, true), 'FFAA RELAY 03 ON BB');
  assert.equal(commands.relay(6, false), 'FFAA RELAY 06 OFF BB');
  assert.equal(commands.gpio(14, 1), 'GPIO 14 OUT 1');
});

test('device timer maps hours to dial index like SetTimeActivity', () => {
  assert.deepEqual([1, 2, 4, 8, 12].map(commands.timerHours),
    ['FFAA TIME 00 BB', 'FFAA TIME 01 BB', 'FFAA TIME 02 BB', 'FFAA TIME 03 BB', 'FFAA TIME 04 BB']);
  assert.throws(() => commands.timerHours(3), RangeError);
});

test('validation and sample-rate snapping', () => {
  assert.throws(() => commands.effect(0), RangeError);
  assert.throws(() => commands.relay(10, true), RangeError);
  assert.equal(snapSampleRate(22050), 16000);
  assert.equal(snapSampleRate(44100), 44100);
  assert.equal(snapSampleRate(96000), 48000);
  assert.equal(expectsReply('SOUND START'), true);
  assert.equal(expectsReply('FFAA MODE START BB'), false);
});

test('DIDL round trip and time helpers', () => {
  const xml = buildDidl({ id: 'a&b', title: 'Song <1>', artist: 'Band', album: 'LP', url: 'http://h/m?a=1&b=2', duration: 185 });
  const { items } = parseDidl(xml);
  assert.equal(items[0].title, 'Song <1>');
  assert.equal(items[0].url, 'http://h/m?a=1&b=2');
  assert.equal(items[0].duration, 185);
  assert.equal(secondsToHms(3725), '1:02:05');
  assert.equal(hmsToSeconds('01:02:05.000'.split('.')[0]), 3725);
});
