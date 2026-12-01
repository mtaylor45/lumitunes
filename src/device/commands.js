// Wire-format builders for the LiteTunes UDP control channel (see docs/PROTOCOL.md §2).

export const EFFECT_COUNT = 10;
export const RELAY_COUNT = 6;
export const DEVICE_TIMER_HOURS = [1, 2, 4, 8, 12]; // index -> "FFAA TIME 0<index> BB"
export const GPIO_PINS = [14, 16, 22];
export const PCM_SAMPLE_RATES = [8000, 16000, 32000, 44100, 48000];

const pad2 = (n) => String(n).padStart(2, '0');

function int(value, min, max, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new RangeError(`${name} must be an integer ${min}-${max}`);
  }
  return n;
}

export const commands = {
  power: (on) => (on ? 'FFAA MODE START BB' : 'FFAA MODE STOP BB'),
  effect: (n) => `FFAA MODE CHOICE ${pad2(int(n, 1, 99, 'effect'))} BB`,
  timerIndex: (i) => `FFAA TIME 0${int(i, 0, 9, 'timer index')} BB`,
  timerHours(hours) {
    const i = DEVICE_TIMER_HOURS.indexOf(Number(hours));
    if (i < 0) throw new RangeError(`device timer supports ${DEVICE_TIMER_HOURS.join('/')} h`);
    return commands.timerIndex(i);
  },
  relay: (ch, on) => `FFAA RELAY ${pad2(int(ch, 1, 9, 'relay'))} ${on ? 'ON' : 'OFF'} BB`,
  gpio: (pin, value) => `GPIO ${int(pin, 0, 99, 'pin')} OUT ${value ? 1 : 0}`,
  soundRate: (rate) => `SOUND LRCLK ${int(rate, 8000, 48000, 'rate')}`,
  soundStart: () => 'SOUND START',
  soundStop: () => 'SOUND STOP',
};

/** Snap an arbitrary sample rate to the nearest one the device accepts (Utils.calculateSampleRate). */
export function snapSampleRate(rate) {
  let best = PCM_SAMPLE_RATES[0];
  for (const r of PCM_SAMPLE_RATES) if (Math.abs(r - rate) <= Math.abs(best - rate)) best = r;
  return best;
}

/** Commands that are expected to get a textual reply from the device. */
export const expectsReply = (payload) => /^(SOUND|GPIO) /.test(payload);
