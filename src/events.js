// Event bus names and payload shapes. The bus is Hub itself (Hub#publish); this module has no imports.
// Never name an event 'error': EventEmitter throws on an unhandled 'error'.

export const EVENTS = Object.freeze({
  TRACK_CHANGED: 'track-changed',
  CUE_FIRED: 'cue-fired',
  TRIGGER: 'trigger',
  DEVICE_ERROR: 'device-error',
  STATE_CHANGED: 'state-changed',
  MA_STATUS: 'ma-status',
  PROFILE_ACTIVATED: 'profile-activated',
});

/** @typedef {object} QueueItem  A Player queue item, as exposed in the player snapshot. */

/**
 * The current queue item changed (compared by object identity). Not fired for stop, pause,
 * setMode, volume changes, or a repeat-one replay of the same item: use `status`/position for restarts.
 * `source` ('lumitunes'|'music-assistant') and `deviceId` (the unit) are optional and always set by the Hub (S04).
 * @typedef {{at:number, track:QueueItem|null, previous:QueueItem|null, index:number, status:string, source?:'lumitunes'|'music-assistant', deviceId?:string}} TrackChanged
 */

/** (S08 emits) @typedef {{at:number, showId:string, cueIndex:number, cueAt:number, actions:object[], driftMs:number}} CueFired */

/** (S11 emits) @typedef {{at:number, id:string, source:'webhook'|'mqtt'|'ha'|'manual', payload?:object}} Trigger */

/** deviceId is always present (the default device's id for pcm errors). @typedef {{at:number, source:'udp'|'pcm'|'ma', message:string, code?:string|number, command?:string, deviceId:string}} DeviceError */

/** state = Hub#state(), unchanged shape. @typedef {{at:number, state:object}} StateChanged */

/** Music Assistant connection state changed. The token is never in it. @typedef {{at:number, state:string, code:string|null, message:string|null}} MaStatus */

/** The active profile changed. @typedef {{at:number, from:string, to:string, name:string}} ProfileActivated */
