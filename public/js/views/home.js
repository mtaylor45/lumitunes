// Home view. Hero, scenes, music, favourite effects and sockets follow the current target.
import { esc, S, player, thumb } from '../core.js';
import { icon, sceneIcon } from '../icons.js';
import { registerView } from '../render.js';
import { targetState, lightSummary } from '../target.js';
import { heroCard, effectTile, socketTiles } from './light.js';

// Scenes are one-tap actions, so they are buttons, not filter chips.
function sceneButtons() {
  return `<div class="chips scroll-row">${S.scenes.map((s) => `<button class="btn" data-act="scene" data-id="${esc(s.id)}">${icon(sceneIcon(s.icon))}<span>${esc(s.name)}</span></button>`).join('')}
    <a class="btn btn-plain" href="#routines">${icon('plus')}<span>New</span></a></div>`;
}

function nowPlayingCard() {
  const p = player();
  const c = p.current;
  return `<div class="card row np-card">
    <div class="thumb">${thumb(c?.art)}</div>
    <a class="t np-link" href="#music">
      <b>${esc(c?.title || 'Nothing playing')}</b>
      <span>${esc(c ? (c.artist || c.album || '') : (p.output ? `on ${p.output.name}` : 'No speaker found yet'))}</span>
    </a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
  </div>`;
}

function viewHome() {
  const T = targetState();
  const L = lightSummary(T);
  const favs = T.first ? T.first.effects.filter((e) => e.favorite) : [];
  return `<h1 class="large-title page-title">Home</h1>${heroCard()}
    <h2>Scenes</h2>${sceneButtons()}
    <h2>Music</h2>${nowPlayingCard()}
    ${favs.length ? `<h2>Favourite effects</h2><div class="grid auto">${favs.map((e) => effectTile(e, L)).join('')}</div>` : ''}
    ${socketTiles()}`;
}

registerView('home', viewHome);
