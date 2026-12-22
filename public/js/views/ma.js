// Music Assistant card in Settings (S03 design section 7, copy from docs/sprints/ux/S03.md).
// Server state comes only from S.ma (GET /api/state and /ws). The saved token is never rendered. The typed
// token lives in the draft and in the password input's value, never in the markup. Every string that came from
// Music Assistant (player names, version, host, codes) is escaped with esc() exactly once, when it is rendered.
import { $, api, esc, request, route, S, ui } from '../core.js';
import { registerActions, registerForm, holdView, onLive, renderView } from '../render.js';

// ------------------------------------------------------------------ UI-only state
// draft: values changed but not saved, kept so a re-render does not drop them. It holds only real differences
// from S.ma, and it is null when nothing is pending.
let draft = null;
let testing = false;
let saving = false;
let result = null; // {ok, text, code?}: outcome of Test, Save or Reconnect. text is plain (escaped on render)
let fieldError = null; // {field: 'url', text}

holdView(() => draft !== null && route() === 'settings');

// ------------------------------------------------------------------ copy (UX spec sections 4 and 5)
const CODE_COPY = {
  MA_DISABLED: ['Music Assistant is off.', 'Turn on Use Music Assistant, then Save.'],
  MA_NOT_CONFIGURED: ['Enter the Music Assistant URL first.', 'Type the URL above, then Save.'],
  MA_BAD_URL: ["That URL doesn't look right. Try ma.local or 192.168.1.20:8095. Don't include a username or password.", 'Correct the URL, then Test or Save.'],
  MA_UNREACHABLE: ["Can't reach Music Assistant at that address.", 'Check the URL, and that Music Assistant is running on this network.'],
  MA_AUTH_REQUIRED: ['Music Assistant needs a token.', 'Paste a token in the Token field, then Save.'],
  MA_AUTH_FAILED: ["That token wasn't accepted.", 'Paste a new token, or make a new one in Music Assistant.'],
  MA_VERSION_TOO_OLD: ['Music Assistant is too old for LiteTunes.', 'Update Music Assistant, then Reconnect.'],
  MA_PROTOCOL: ["Music Assistant sent something LiteTunes doesn't understand.", 'Check the URL points to Music Assistant, not another service.'],
  MA_DROPPED: ['The connection dropped. LiteTunes is reconnecting.', 'Wait, or tap Reconnect.'],
  MA_TIMEOUT: ["Music Assistant didn't answer in time.", 'Check the URL and the network, then tap Reconnect or Test connection.'],
  MA_COMMAND_FAILED: ["Music Assistant couldn't finish that.", 'Try again. If it keeps happening, tap Reconnect.'],
  MA_STOPPED: ['Connection stopped.', 'Save to connect again.'],
};
const FALLBACK_COPY = ['Music Assistant had a problem.', 'Try again, or tap Reconnect.'];
const KNOWN = (code) => typeof code === 'string' && Object.hasOwn(CODE_COPY, code);

// Plain-text headline and next action for a code. The version and the minimum come from the server.
// Escaping happens at render time.
function codeCopy(code, version) {
  const [head, next] = CODE_COPY[code] ?? FALLBACK_COPY;
  if (code === 'MA_VERSION_TOO_OLD') {
    const min = S?.ma?.minVersion;
    return {
      head: version ? `Music Assistant ${version} is too old for LiteTunes.` : head,
      next: min ? `Update Music Assistant to ${min} or newer, then Reconnect.` : next,
    };
  }
  return { head, next };
}

// Outcome text and code from an API error body ({error, code}). Unknown codes fall back to the given copy.
function errorFromBody(r, fallback) {
  const code = typeof r.data?.code === 'string' ? r.data.code : null;
  if (KNOWN(code)) { const c = codeCopy(code); return { text: `${c.head} ${c.next}`, code }; }
  return { text: fallback, code };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return url || ''; } };
const secondsLeft = (at) => Math.max(0, Math.ceil((at - Date.now()) / 1000));
const isOffline = () => ui.online === false;

// The MA block from state, with defaults so the card renders before the first state arrives.
function maState() {
  const m = S?.ma ?? {};
  return {
    enabled: !!m.enabled,
    url: m.url ?? '',
    hasToken: !!m.hasToken,
    status: m.status ?? { state: 'idle' },
    players: Array.isArray(m.players) ? m.players : [],
    mapping: Array.isArray(m.mapping) ? m.mapping : [],
  };
}

// ------------------------------------------------------------------ draft helpers
// Keep only the differences from the saved state. Returns null when nothing differs.
function tidy(d, saved) {
  if (!d) return null;
  const out = {};
  if (d.enabled !== undefined && d.enabled !== saved.enabled) out.enabled = d.enabled;
  if (d.url !== undefined && d.url !== saved.url) out.url = d.url;
  if (d.token) out.token = d.token;
  if (d.clearToken) out.clearToken = true;
  return Object.keys(out).length ? out : null;
}

// Copy the form's current DOM values into the draft, so a re-render keeps them.
function captureDom() {
  const f = $('[data-form="ma"]');
  if (!f?.url) return; // the form is absent while the switch is off
  draft = tidy({ ...draft, url: f.url.value, token: f.token?.value ?? '' }, maState());
}

function setDirtyNote() {
  const n = $('#ma-dirty');
  if (n) n.hidden = draft === null;
}

// Re-render the view and put focus back on the control with this data-row. Restores the typed token.
function rerender(focusRow) {
  ui.focusRow = focusRow ?? null;
  renderView();
  const t = $('#ma-token');
  if (t && draft?.token) t.value = draft.token;
}

const effectiveEnabled = () => (draft?.enabled !== undefined ? draft.enabled : maState().enabled);

// ------------------------------------------------------------------ status row
// Headline (in the live region) and detail lines (outside it, so the countdown is not announced).
function statusBlock(m) {
  const st = m.status;
  let tone = 'muted'; let head = 'Not connected'; let detail = esc('Save to connect.'); const extras = [];
  if (st.code === 'MA_STOPPED' && st.state !== 'connected') {
    head = codeCopy('MA_STOPPED').head; detail = esc(codeCopy('MA_STOPPED').next);
  } else if (st.state === 'connecting') {
    tone = 'busy'; head = 'Connecting…'; detail = esc(`Music Assistant at ${hostOf(m.url)}.`);
  } else if (st.state === 'authenticating') {
    tone = 'busy'; head = 'Signing in…'; detail = esc('Checking the token.');
  } else if (st.state === 'connected') {
    tone = 'ok'; head = 'Connected';
    detail = esc(st.serverVersion
      ? `Music Assistant ${st.serverVersion}${m.players.length ? ` · ${plural(m.players.length, 'player')}` : ''}`
      : "Couldn't read the Music Assistant version.");
    if (!m.players.length) extras.push('No players yet. Add one in Music Assistant.');
  } else if (st.state === 'reconnecting') {
    tone = 'warn'; head = 'Connection lost. Reconnecting…';
    const countdown = st.nextRetryAt ? ` <span aria-hidden="true" data-live="ma-countdown">Retrying in ${secondsLeft(st.nextRetryAt)} s.</span>` : '';
    const c = codeCopy(st.code);
    detail = `${esc(`${c.head} ${c.next}`)}${countdown}`;
  } else if (st.state === 'failed') {
    tone = 'danger';
    const c = codeCopy(st.code, st.serverVersion);
    detail = esc(`${c.head} ${c.next}`);
    if (st.code) extras.push(`Code ${st.code}`);
  }
  if (isOffline()) extras.push('Last known state');
  return `<div class="ma-status">
        <p class="ma-head" role="status"><span class="ma-dot ${tone}" aria-hidden="true"></span><span>${esc(head)}</span></p>
        <p class="muted small ma-detail">${detail}</p>${extras.map((x) => `\n        <p class="muted small ma-code">${esc(x)}</p>`).join('')}
      </div>`;
}

// ------------------------------------------------------------------ mapping picker (UX spec section 7)
function mappingBlock(m) {
  const connected = m.status.state === 'connected';
  const single = m.mapping.length === 1;
  const sorted = [...m.players].sort((a, b) => Number(b.available) - Number(a.available));
  return m.mapping.map((mp, i) => {
    const unitName = S?.devices?.find((d) => d.id === mp.device)?.name || 'LiteTunes';
    const label = single ? 'LiteTunes plays in Music Assistant as' : `${esc(unitName)} plays in Music Assistant as`;
    let opts;
    if (!connected) {
      // Names are cleared while disconnected, so show the saved id, or "Not connected" when there is none.
      opts = `<option selected>${esc(mp.playerId || 'Not connected')}</option>`;
    } else {
      opts = '<option value="">Not linked</option>';
      if (mp.playerId && !mp.ok) opts += `<option value="${esc(mp.playerId)}" selected>Player not found</option>`;
      opts += sorted.map((p) => `<option value="${esc(p.id)}"${p.id === mp.playerId ? ' selected' : ''}>${esc(p.name)}${p.available ? '' : ' (unavailable)'}</option>`).join('');
    }
    const notes = [];
    if (!connected) notes.push('<p class="muted small">Connect to choose a player.</p>');
    else if (m.players.length === 0) notes.push('<p class="muted small">No players yet. Add one in Music Assistant, then Reconnect.</p>');
    else {
      if (mp.playerId && mp.ok && (mp.how === 'udn' || mp.how === 'ip')) notes.push('<p class="muted small">Found automatically</p>');
      if (mp.playerId && !mp.ok) notes.push('<p class="ma-danger small">Player not found in Music Assistant. Pick another, or choose Not linked.</p>');
      if (!mp.playerId && mp.how === 'none') notes.push('<p class="muted small">No match found. Pick a player.</p>');
    }
    return `<div class="ma-map-row">
        <label class="form-field"><span>${label}</span>
          <select data-ma-map="${esc(mp.device)}" data-row="ma-map-${i}"${connected ? '' : ' disabled'}>${opts}</select>
        </label>
        ${notes.join('')}
      </div>`;
  }).join('');
}

// ------------------------------------------------------------------ the card
export function maCard() {
  const m = maState();
  const on = effectiveEnabled();
  const showForm = on || draft?.enabled === false;
  const pendingClear = !!draft?.clearToken;
  const busy = testing || saving;
  const offline = isOffline();
  const connecting = m.status.state === 'connecting' || m.status.state === 'authenticating';
  const urlVal = draft?.url !== undefined ? draft.url : m.url;
  const badUrl = fieldError?.field === 'url' ? fieldError.text : null;
  const tokenHint = m.status.code === 'MA_AUTH_FAILED' && m.status.state === 'failed' ? "That token wasn't accepted. Paste a new one."
    : pendingClear ? 'The saved token will be removed when you save.'
    : m.hasToken ? 'Saved. Leave blank to keep the saved token. A new address needs the token again.'
    : 'Create a long-lived token in Music Assistant and paste it here. Needed only if Music Assistant asks for one.';
  const tokenPh = pendingClear ? 'Will be removed on save' : m.hasToken ? 'Saved. Leave blank to keep it.' : '';

  let resultHtml = '';
  if (testing) resultHtml = '<p class="muted small">Checking the URL and token. This can take up to 8 seconds.</p>';
  else if (result) {
    const code = result.code ? ` <span class="muted small">Code ${esc(result.code)}</span>` : '';
    resultHtml = `<p id="ma-result" class="${result.ok ? 'ma-ok' : 'ma-danger'}" role="${result.ok ? 'status' : 'alert'}">${esc(result.text)}${code}</p>`;
  }

  const form = showForm ? `
      <label class="form-field"><span>URL</span>
        <input id="ma-url" type="url" name="url" data-row="ma-url" value="${esc(urlVal)}" placeholder="ma.local" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="ma-url-hint${badUrl ? ' ma-url-err' : ''}"${badUrl ? ' aria-invalid="true"' : ''}>
      </label>
      <p id="ma-url-hint" class="hint muted small">For example ma.local or 192.168.1.20:8095.</p>
      ${badUrl ? `<p id="ma-url-err" class="field-error" role="alert">${esc(badUrl)}</p>` : ''}
      <label class="form-field"><span>Token</span>
        <input id="ma-token" type="password" name="token" data-row="ma-token" placeholder="${esc(tokenPh)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="ma-token-hint">
      </label>
      <p id="ma-token-hint" class="hint muted small">${esc(tokenHint)}</p>
      ${m.hasToken || pendingClear ? `<div><button type="button" class="btn" data-act="maClearToken" data-row="ma-clear">${pendingClear ? 'Keep token' : 'Remove token'}</button></div>` : ''}
      <div id="ma-status-slot">${m.enabled ? statusBlock(m) : ''}</div>
      ${m.enabled ? `<div><button type="button" class="btn" data-act="maReconnect" data-row="ma-reconnect"${offline || busy || connecting ? ' disabled' : ''}>Reconnect</button></div>` : ''}
      <div class="row wrap ma-actions">
        <button type="button" class="btn" data-act="maTest" data-row="ma-test"${offline || busy ? ' disabled' : ''}>${testing ? 'Testing…' : 'Test connection'}</button>
        <button type="submit" class="btn" data-row="ma-save"${offline || busy ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save'}</button>
      </div>
      <p id="ma-offline" class="muted small"${offline ? '' : ' hidden'}>You're offline.</p>
      ${resultHtml}
      <p id="ma-dirty" class="muted small"${draft ? '' : ' hidden'}>Changes not saved.</p>` : '';

  const map = m.enabled ? `<div class="ma-map" id="ma-map-slot"><h3 class="ma-sub">Player</h3><div class="stack">${mappingBlock(m)}</div></div>` : '';

  return `<section class="ma-card" data-card="ma" aria-labelledby="ma-title"${busy ? ' aria-busy="true"' : ''}>
    <h2 id="ma-title">Music Assistant</h2>
    <div class="card stack">
      <form data-form="ma" class="stack" novalidate>
        <button type="button" class="ma-switch" role="switch" aria-checked="${on}" aria-labelledby="ma-on-label" aria-describedby="ma-on-hint" data-act="maSwitch" data-row="ma-switch"${offline ? ' disabled' : ''}>
          <span id="ma-on-label" class="grow">Use Music Assistant</span>
          <span class="ma-track" aria-hidden="true"></span>
        </button>
        <p id="ma-on-hint" class="muted small">Plays music through Music Assistant.</p>
        ${form}
      </form>
      ${map}
    </div>
  </section>`;
}

// ------------------------------------------------------------------ live updates (render.js onLive)
// Runs after every render, including /ws refreshes while the view is held. It refreshes the status row, the
// player picker and the disabled states. It never writes to the URL or token fields, and it skips the picker
// while the user has it focused.
export function updateMaLive() {
  if (!S || !$('[data-card="ma"]')) return;
  const m = maState();
  const offline = isOffline();
  const busy = testing || saving;
  const connecting = m.status.state === 'connecting' || m.status.state === 'authenticating';
  const slot = $('#ma-status-slot');
  if (slot && m.enabled) slot.innerHTML = statusBlock(m);
  const map = $('#ma-map-slot');
  if (map && m.enabled && !map.contains(document.activeElement)) {
    map.innerHTML = `<h3 class="ma-sub">Player</h3><div class="stack">${mappingBlock(m)}</div>`;
  }
  const setDisabled = (sel, on) => { const el = $(sel); if (el) el.disabled = on; };
  setDisabled('[data-act="maSwitch"]', offline);
  setDisabled('[data-act="maTest"]', offline || busy);
  setDisabled('[data-row="ma-save"]', offline || busy);
  setDisabled('[data-act="maReconnect"]', offline || busy || connecting);
  const note = $('#ma-offline');
  if (note) note.hidden = !offline;
}
onLive(updateMaLive);

// ------------------------------------------------------------------ live countdown (called from app.js each tick)
export function tickMa() {
  const el = $('[data-live="ma-countdown"]');
  const at = S?.ma?.status?.nextRetryAt;
  if (el && at) el.textContent = `Retrying in ${secondsLeft(at)} s.`;
}

// ------------------------------------------------------------------ input from the form
// Called for every input event in the form. Updates the draft and the dirty note in place. No re-render here,
// because a rebuild would drop focus while the user types.
export function maInput(el) {
  if (el.form?.dataset.form !== 'ma') return;
  if (el.name === 'url') draft = tidy({ ...draft, url: el.value }, maState());
  else if (el.name === 'token') draft = tidy({ ...draft, token: el.value, clearToken: el.value ? false : draft?.clearToken }, maState());
  fieldError = null;
  result = null;
  $('#ma-result')?.remove();
  $('#ma-url-err')?.remove();
  $('#ma-url')?.removeAttribute('aria-invalid');
  setDirtyNote();
}

// Mapping select: applies at once (no Save), because the server stores it on its own endpoint.
export async function maMapChange(el) {
  const i = el.dataset.row.replace('ma-map-', '');
  await api('PUT', `/api/ma/mapping/${encodeURIComponent(el.dataset.maMap)}`, { playerId: el.value === '' ? null : el.value });
  rerender(`ma-map-${i}`);
}

// ------------------------------------------------------------------ actions
registerActions({
  maSwitch: () => {
    if (isOffline()) return;
    captureDom();
    draft = tidy({ ...draft, enabled: !effectiveEnabled() }, maState());
    rerender('ma-switch');
  },
  maClearToken: () => {
    captureDom();
    const pending = !!draft?.clearToken;
    draft = tidy({ ...draft, token: '', clearToken: !pending }, maState());
    rerender('ma-clear');
  },
  maTest: async () => {
    if (testing || saving || isOffline()) return;
    // Unsaved values: a blank token means "use the saved one" (the server does that when the field is omitted).
    const f = $('[data-form="ma"]');
    const body = f ? { url: f.url.value, ...(f.token.value ? { token: f.token.value } : {}) } : {};
    captureDom();
    testing = true; result = null; fieldError = null;
    rerender('ma-test');
    let focus = 'ma-test';
    try {
      const r = await request('POST', '/api/ma/test', body);
      const d = r.data ?? {};
      if (!r.ok && (d.code === 'MA_BAD_URL' || d.code === 'MA_NOT_CONFIGURED')) {
        fieldError = { field: 'url', text: codeCopy(d.code).head };
        focus = 'ma-url';
      } else if (!r.ok) {
        result = { ok: false, ...errorFromBody(r, "Couldn't run the test. Try again.") };
      } else if (d.ok) {
        const n = d.players?.length ?? 0;
        const ver = d.serverVersion ? `Music Assistant ${d.serverVersion}, ` : "Couldn't read the Music Assistant version. ";
        result = { ok: true, text: `Connected. ${ver}${n ? `${plural(n, 'player')}.` : 'No players yet. Add one in Music Assistant, then Save.'}` };
      } else {
        result = { ok: false, ...errorFromBody({ data: d }, "Couldn't run the test. Try again.") };
      }
    } catch (e) {
      result = { ok: false, text: e.message };
    }
    testing = false;
    rerender(focus);
  },
  maReconnect: async () => {
    const st = maState().status.state;
    if (testing || saving || isOffline() || st === 'connecting' || st === 'authenticating') return;
    captureDom();
    result = null;
    try {
      const r = await request('POST', '/api/ma/reconnect');
      if (!r.ok) result = { ok: false, ...errorFromBody(r, "Couldn't reconnect. Try again.") };
    } catch (e) {
      result = { ok: false, text: e.message };
    }
    rerender('ma-reconnect');
  },
});

registerForm('ma', async (f) => {
  if (saving || testing || isOffline()) return;
  const enabled = effectiveEnabled();
  if (enabled && !f.url.value.trim()) {
    captureDom();
    fieldError = { field: 'url', text: codeCopy('MA_NOT_CONFIGURED').head };
    rerender('ma-url');
    return;
  }
  // Blank token = keep the saved one. "Remove token" sends an empty string, which clears it.
  const body = { enabled, url: f.url.value };
  if (draft?.clearToken) body.token = '';
  else if (f.token.value) body.token = f.token.value;
  captureDom();
  saving = true; result = null; fieldError = null;
  rerender('ma-save');
  let r;
  try {
    r = await request('PUT', '/api/ma/settings', body);
  } catch (e) {
    saving = false;
    result = { ok: false, text: e.message };
    rerender('ma-save');
    return;
  }
  saving = false;
  if (!r.ok) {
    captureDom();
    const code = r.data?.code;
    if (code === 'MA_NOT_CONFIGURED' || code === 'MA_BAD_URL') {
      fieldError = { field: 'url', text: codeCopy(code).head };
      rerender('ma-url');
      return;
    }
    result = { ok: false, ...errorFromBody(r, "Couldn't save. Try again.") };
    rerender('ma-save');
    return;
  }
  draft = null;
  result = { ok: true, text: enabled ? 'Saved.' : 'Saved. Music Assistant is off.' };
  rerender('ma-save');
});
