// Icons: Phosphor (MIT), one SVG sprite at /icons/sprite.svg (fill style for places and objects, bold for actions).
// Each key is the id of a <symbol> in the sprite. Glyphs take currentColor and are always decorative (aria-hidden):
// the control around them carries the name.
const NAMES = ['home', 'bulb', 'music', 'clock', 'gear', 'power', 'play', 'pause', 'next', 'prev', 'shuffle', 'repeat', 'repeat1', 'once', 'vol', 'vol0', 'speaker', 'plug', 'plus', 'x', 'star', 'starFill', 'edit', 'folder', 'radio', 'back', 'refresh', 'info', 'download', 'moon', 'trash', 'wand', 'warn', 'group', 'chev', 'sparkle', 'tree', 'snowflake', 'sun', 'party', 'bell', 'gift', 'heart', 'ghost', 'chevRight', 'stop', 'check', 'live', 'offline', 'more'];
export const I = Object.freeze(Object.fromEntries(NAMES.map((n) => [n, `#${n}`])));
// Scene icons: [glyph, accessible name]. Scenes store the glyph name; older data stored an emoji, which
// sceneIcon() maps to the nearest glyph (anything unknown becomes 'sparkle'), so old scenes keep working.
export const SCENE_ICONS = [['sparkle', 'Sparkle'], ['tree', 'Tree'], ['star', 'Star'], ['snowflake', 'Snowflake'], ['moon', 'Moon'],
  ['sun', 'Sun'], ['party', 'Party'], ['music', 'Music'], ['bell', 'Bell'], ['gift', 'Gift'], ['heart', 'Heart'], ['home', 'Home'],
  ['power', 'Power'], ['bulb', 'Light bulb'], ['ghost', 'Ghost']];
export const DEFAULT_SCENE_ICON = 'sparkle';
const EMOJI_ICON = new Map(Object.entries({
  '✨': 'sparkle', '🌟': 'star', '⭐': 'star', '💫': 'sparkle', '🎬': 'star', '🎄': 'tree', '🌲': 'tree', '❄': 'snowflake', '☃': 'snowflake', '⛄': 'snowflake',
  '🌙': 'moon', '🌛': 'moon', '🌜': 'moon', '🌃': 'moon', '😴': 'moon', '☀': 'sun', '🌞': 'sun', '🌅': 'sun', '🎉': 'party', '🥳': 'party', '🎊': 'party',
  '🎵': 'music', '🎶': 'music', '🎧': 'music', '🔔': 'bell', '🎁': 'gift', '❤': 'heart', '💖': 'heart', '💕': 'heart', '🧡': 'heart',
  '🏠': 'home', '🏡': 'home', '⏻': 'power', '🔌': 'power', '💡': 'bulb', '🕯': 'bulb', '💀': 'ghost', '👻': 'ghost', '🦇': 'ghost', '🎃': 'ghost',
}));
const SCENE_ICON_NAMES = new Set(SCENE_ICONS.map(([n]) => n));
export function sceneIcon(v) {
  if (typeof v !== 'string') return DEFAULT_SCENE_ICON;
  const s = v.trim();
  if (SCENE_ICON_NAMES.has(s)) return s;
  return EMOJI_ICON.get(s.replace(/[\uFE0E\uFE0F]/g, '')) ?? DEFAULT_SCENE_ICON; // a Map: no prototype keys
}
export const SPRITE = '/icons/sprite.svg';
export const icon = (name) => (Object.hasOwn(I, name) ? `<svg class="i" aria-hidden="true"><use href="${SPRITE}${I[name]}"/></svg>` : '');
