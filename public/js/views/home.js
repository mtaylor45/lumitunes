// Home view. Hero, scenes, music, favourite effects and sockets follow the current target.
import { esc, S, player, thumb } from '../core.js';
import { icon } from '../icons.js';
import { registerView } from '../render.js';
import { targetState, lightSummary } from '../target.js';
import { heroCard, effectTile, socketTiles } from './light.js';

function sceneChips() {
  return `<div class="chips">${S.scenes.map((s) => `<button class="chip" data-act="scene" data-id="${esc(s.id)}"><span aria-hidden="true">${esc(s.icon || '✨')}</span>${esc(s.name)}</button>`).join('')}
    <a class="chip" href="#routines">${icon('plus')} New</a></div>`;
}

function nowPlayingCard() {
  const p = player();
  const c = p.current;
  return `<div class="card row">
    <div class="list"><div class="thumb" style="width:56px;height:56px">${thumb(c?.art)}</div></div>
    <a class="grow" href="#music" style="color:inherit;text-decoration:none">
      <div class="ellipsis" style="font-weight:700">${esc(c?.title || 'Nothing playing')}</div>
      <div class="ellipsis muted small">${esc(c ? (c.artist || c.album || '') : (p.output ? `on ${p.output.name}` : 'No speaker found yet'))}</div>
    </a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
  </div>`;
}

function viewHome() {
  const T = targetState();
  const L = lightSummary(T);
  const favs = T.first ? T.first.effects.filter((e) => e.favorite) : [];
  return `${heroCard()}
    <h2>Scenes</h2>${sceneChips()}
    <h2>Music</h2>${nowPlayingCard()}
    ${favs.length ? `<h2>Favourite effects</h2><div class="grid auto">${favs.map((e) => effectTile(e, L)).join('')}</div>` : ''}
    ${socketTiles()}`;
}

registerView('home', viewHome);
