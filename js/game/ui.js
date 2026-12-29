// Общие элементы интерфейса: экраны, окна, меню, просмотр мема.
import { $, esc } from '../shared/dom.js';
import { api, imageUrl } from './api.js';
import { S } from './state.js';
import { deviceToken } from './storage.js';

const NO_MENU = ['screen-welcome', 'screen-create', 'screen-join'];

export const activeScreen = () => document.querySelector('.screen.active')?.id;

export function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  if (id !== 'screen-pick') stopNudge();
  if (NO_MENU.includes(id)) { hideHamburger(); S.screenKey = ''; }
}

// Показать экран, перерисовав его только если он ещё не показан для этого
// шага игры (key). Иначе — лёгкое обновление (update), не сбрасывающее выбор.
export function ensureScreen(id, key, render, update) {
  if (S.screenKey !== key || activeScreen() !== id) {
    render();
    showScreen(id);
    S.screenKey = key;
  } else if (update) {
    update();
  }
}

export const openModal = id => $(id).classList.add('open');
export const closeModal = id => $(id).classList.remove('open');

// ── Меню ──────────────────────────────────────────────
export function showHamburger() {
  $('hamburger-btn').classList.add('visible');
  if (S.roomCode) $('menu-room-info').textContent = `Комната: ${S.roomCode}`;
}
export function hideHamburger() {
  $('hamburger-btn').classList.remove('visible');
  closeMenu();
}
export function toggleMenu() {
  $('side-menu').classList.toggle('open');
  $('menu-overlay').classList.toggle('open');
}
export function closeMenu() {
  $('side-menu').classList.remove('open');
  $('menu-overlay').classList.remove('open');
}

// ── Мемы ──────────────────────────────────────────────
// Название мема — служебное (часто это имя файла), игрокам его не показываем.
// Фото с камеры приходит отдельно (mg_photo): сначала заглушка, потом картинка.
const PHOTO_WAIT = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#EEF0F7"/>' +
  '<text x="60" y="55" font-size="30" text-anchor="middle">📷</text></svg>');

export function memeImg(m, h = 90) {
  if (!m) return '';
  const src = m.photo ? `src="${PHOTO_WAIT}" data-photo="${esc(m.id)}"` : `src="${esc(imageUrl(m))}"`;
  return `<img class="meme-img" ${src} alt="${m.photo ? 'Фото' : 'Мем'}" style="height:${h}px;width:100%;object-fit:cover;display:block">`;
}

const photos = new Map();   // id -> Promise<data URL>
function photoSrc(id) {
  if (!photos.has(id)) {
    const p = api.photo(S.roomCode, deviceToken(), id).then(r => r.data);
    p.catch(() => photos.delete(id));   // не вышло — попробуем при следующей отрисовке
    photos.set(id, p);
  }
  return photos.get(id);
}

export function hydratePhotos(root = document) {
  root.querySelectorAll?.('img[data-photo]:not([data-ready])').forEach(img => {
    img.dataset.ready = '1';
    const id = img.dataset.photo;
    photoSrc(id).then(src => { if (img.dataset.photo === id) img.src = src; })
      .catch(() => { /* фото уже удалено — остаётся заглушка */ });
  });
}

// Фото подгружаются сами, где бы ни появилась карточка
new MutationObserver(list => {
  for (const r of list) r.addedNodes.forEach(n => { if (n.nodeType === 1) hydratePhotos(n.parentNode || n); });
}).observe(document.documentElement, { childList: true, subtree: true });

// Просмотр мема целиком. action — необязательная кнопка {label, fn}
let lbAction = null;
export function openMeme(m, action, sub) {
  if (!m) return;
  const lb = $('lb-img');
  delete lb.dataset.ready;
  if (m.photo) {
    lb.dataset.photo = m.id;
    lb.src = PHOTO_WAIT;
    hydratePhotos(lb.parentNode);
  } else {
    delete lb.dataset.photo;
    lb.src = imageUrl(m);
  }
  $('lb-sub').textContent = sub || '';
  lbAction = action || null;
  $('lb-acts').innerHTML = action
    ? `<button class="btn btn-secondary" data-action="closeLb">Назад</button>
       <button class="btn btn-green" id="lb-go" data-action="lbGo">${esc(action.label)}</button>`
    : '<button class="btn btn-secondary" data-action="closeLb">Закрыть</button>';
  $('lb').classList.add('open');
}

export function closeLb() {
  $('lb').classList.remove('open');
  const lb = $('lb-img');
  lb.removeAttribute('src');
  delete lb.dataset.photo;
  delete lb.dataset.ready;
}

// ── Напоминание: мем ещё не выбран ─────────────────────
// Каждые 10 секунд: вибрация (Android), лёгкий отклик на iPhone, где он
// разрешён, и встряска экрана — видно на любом телефоне.
const NUDGE_MS = 10_000;
let nudge = { key: '', timer: 0 };

export function startNudge(key) {
  if (nudge.key === key) return;
  stopNudge();
  nudge = { key, timer: setInterval(buzz, NUDGE_MS) };
}

export function stopNudge() {
  clearInterval(nudge.timer);
  nudge = { key: '', timer: 0 };
}

let haptic = null;
function iosHaptic() {
  // Safari на iPhone не умеет navigator.vibrate; у переключателя <input switch>
  // есть системный отклик. Без нажатия пользователя iOS может его не дать.
  if (!haptic) {
    haptic = document.createElement('label');
    haptic.style.cssText = 'position:fixed;left:-99px;top:0;opacity:0;pointer-events:none';
    haptic.innerHTML = '<input type="checkbox" switch tabindex="-1" aria-hidden="true">';
    document.body.appendChild(haptic);
  }
  haptic.click();
}

function buzz() {
  if (activeScreen() !== 'screen-pick') return stopNudge();
  try {
    if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
    else iosHaptic();
  } catch { /* вибрация недоступна */ }
  const s = $('screen-pick');
  s.classList.remove('nudge');
  void s.offsetWidth;   // перезапуск анимации
  s.classList.add('nudge');
}

export function lbGo() {
  const a = lbAction;
  closeLb();
  if (a) a.fn();
}

// ── Конфетти на финале ────────────────────────────────
export function spawnConfetti() {
  const c = $('confetti');
  c.innerHTML = '';
  const cols = ['#C2255C', '#FFE066', '#A5D8FF', '#B2F2BB', '#E5DBFF', '#FFC9DE'];
  for (let i = 0; i < 90; i++) {
    const el = document.createElement('div');
    el.className = 'confetti-piece';
    el.style.cssText = `left:${Math.random() * 100}%;background:${cols[~~(Math.random() * cols.length)]};` +
      `width:${6 + Math.random() * 10}px;height:${6 + Math.random() * 10}px;` +
      `border-radius:${Math.random() > 0.5 ? '50%' : '3px'};` +
      `animation-duration:${1.5 + Math.random() * 2.5}s;animation-delay:${Math.random() * 1.5}s`;
    c.appendChild(el);
  }
}

// Подпись над логотипом растягивается ровно на ширину логотипа
export function scaleTagline() {
  const logo = $('main-logo'), tag = $('tagline');
  if (!logo || !tag || activeScreen() !== 'screen-welcome') return;
  tag.style.fontSize = '1rem';
  const lw = logo.getBoundingClientRect().width, tw = tag.getBoundingClientRect().width;
  if (lw && tw) tag.style.fontSize = (lw / tw) + 'rem';
}
