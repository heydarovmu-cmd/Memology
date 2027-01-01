// Админка: мемы, ситуации и предложения игроков.
import { $, esc, toast as baseToast, bindActions, softenBrokenImages } from '../shared/dom.js';
import { SUPABASE } from '../config.js';
import { parseCSV, extractSituations, ocrLines, normalize, titleFromFile, storageName,
         needsJpeg, jpegName, isRiskyImage, urlExt, MAX_IMAGE_SIDE } from './import.js';
import { signIn, signOut, accessToken, currentUser, markAdminDevice } from './auth.js';
import { setupSQL, SQL_VERSION } from './sql.js';

const toast = (msg, type = '') => baseToast(msg, 3000, type);
const fail = e => (e instanceof AuthError ? showLogin(e.message) : toast(`Ошибка: ${e.message}`, 'error'));

class AuthError extends Error {}

// Запросы идут от имени вошедшего админа: сервер пускает на запись только его
async function headers(extra = {}) {
  const token = await accessToken();
  if (!token) throw new AuthError('Нужно войти заново');
  return { apikey: SUPABASE.anonKey, Authorization: `Bearer ${token}`, ...extra };
}

async function api(path, opts = {}) {
  const r = await fetch(`${SUPABASE.url}/rest/v1/${path}`, {
    ...opts,
    headers: await headers({ 'Content-Type': 'application/json', Prefer: 'return=representation', ...opts.headers }),
  });
  const text = await r.text();
  if (r.status === 401) throw new AuthError('Сессия истекла — войди заново');
  if (!r.ok) throw new Error(text || r.statusText);
  return text ? JSON.parse(text) : null;
}

const storagePath = name => `${SUPABASE.url}/storage/v1/object/${SUPABASE.memesBucket}/${name}`;

async function storageUpload(name, file) {
  const r = await fetch(storagePath(name), { method: 'POST', headers: await headers({ 'Content-Type': file.type }), body: file });
  if (!r.ok) throw new Error(await r.text());
  return `${SUPABASE.url}/storage/v1/object/public/${SUPABASE.memesBucket}/${name}`;
}

async function storageDelete(name) {
  await fetch(storagePath(name), { method: 'DELETE', headers: await headers() });
}

function setStatus(text, type) {
  const el = $('db-status');
  el.textContent = text;
  el.className = `status-chip ${type}`;
}

// ── Вход ───────────────────────────────────────────────
function showView(view) {
  $('auth-login').hidden = view !== 'login';
  $('auth-setup').hidden = view !== 'setup';
  $('admin-content').hidden = view !== 'admin';
  $('account').hidden = view !== 'admin';
}

function showLogin(message = '') {
  showView('login');
  setStatus('Нужен вход', 'error');
  $('login-error').textContent = message;
}

async function login(e) {
  e.preventDefault();
  const btn = $('login-btn');
  btn.disabled = true;
  $('login-error').textContent = '';
  try {
    await signIn($('login-email').value.trim(), $('login-password').value);
    $('login-password').value = '';
    await checkAdmin();
  } catch (err) {
    $('login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

async function logout() {
  await signOut();
  markAdminDevice(false);
  showLogin();
}

// Админ ли вошедший и выполнен ли актуальный SQL? Если нет — показать SQL с его id
async function rpcValue(name) {
  try { return await api(`rpc/${name}`, { method: 'POST', body: '{}' }); }
  catch (e) { if (e instanceof AuthError) throw e; return null; }   // функции ещё нет — база не настроена
}

async function checkAdmin() {
  setStatus('Проверка...', 'loading');
  let isAdmin, version;
  try {
    [isAdmin, version] = await Promise.all([rpcValue('is_admin'), rpcValue('mg_version')]);
  } catch (e) {
    return showLogin(e.message);
  }
  isAdmin = isAdmin === true;
  markAdminDevice(isAdmin);
  const user = currentUser();
  if (!isAdmin || !(version >= SQL_VERSION)) {
    showView('setup');
    setStatus(isAdmin ? 'Нужно обновить SQL' : 'Не админ', 'error');
    $('setup-lead').innerHTML = isAdmin
      ? 'Игра обновилась, и базе нужен новый SQL. Выполни его — без него новые возможности игры не заработают.'
      : `Ты вошёл как <strong>${esc(user?.email || '')}</strong>, но база ещё не знает, что ты админ.`;
    try { $('setup-sql').textContent = await setupSQL(user.id); } catch (e) { fail(e); }
    return;
  }
  showView('admin');
  $('account-email').textContent = user?.email || '';
  loadAll();
}

async function loadAll() {
  setStatus('Загрузка...', 'loading');
  try {
    const [memes, sits] = await Promise.all([
      api('memes?select=*&order=id.desc'),
      api('situations?select=*&order=id.desc'),
    ]);
    renderMemes(memes || []);
    renderSituations(sits || []);
    loadSuggestions();
    setStatus('Подключено ✓', 'ok');
  } catch (e) {
    if (e instanceof AuthError) return showLogin(e.message);
    setStatus('Ошибка', 'error');
    toast(`Ошибка загрузки: ${e.message}`, 'error');
  }
}

// ── Мемы ───────────────────────────────────────────────
let memes = [];
function renderMemes(list) {
  memes = list;
  $('meme-count').textContent = list.filter(m => m.active).length + ' / ' + list.length;
  const grid = $('meme-grid');
  if (!list.length) { grid.innerHTML = '<div class="empty-note wide">Нет мемов. Загрузи первый!</div>'; return; }
  grid.innerHTML = list.map(m => `
    <div class="meme-item ${m.active ? '' : 'inactive'}" id="meme-${m.id}">
      <img class="admin-meme" src="${esc(m.image_url)}" alt="${esc(m.title)}" loading="lazy">
      <div class="meme-item-footer">
        <div class="meme-item-title" title="${esc(m.title)}">${esc(m.title)}</div>
        <button class="meme-del-btn" data-action="toggleMeme" data-id="${m.id}" title="${m.active ? 'Скрыть' : 'Показать'}">${m.active ? '👁' : '🚫'}</button>
        <button class="meme-del-btn" data-action="deleteMeme" data-id="${m.id}" title="Удалить">🗑</button>
      </div>
    </div>`).join('');
}

// ── Подготовка картинки ────────────────────────────────
// Фото с айфона приходит в HEIC. Safari его понимает, остальные браузеры нет,
// поэтому переводим в JPEG здесь же, до отправки в хранилище.
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('браузер не смог открыть файл')); };
    img.src = url;
  });
}

async function prepareImage(file) {
  if (file.type === 'image/gif') return file;      // анимацию трогать нельзя

  const img = await loadImage(file);
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  if (!w0 || !h0) throw new Error('пустая картинка');
  if (!needsJpeg(file.type, Math.max(w0, h0))) return file;

  const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * k);
  canvas.height = Math.round(h0 * k);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';                      // прозрачность иначе станет чёрной
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) throw new Error('не удалось перевести в JPEG');
  return new File([blob], jpegName(file.name), { type: 'image/jpeg' });
}

async function uploadMemes(input) {
  const files = Array.from(input.files);
  if (!files.length) return;
  const typed = $('meme-title-input').value.trim();
  const prog = $('upload-progress'), bar = $('upload-progress-bar');
  prog.style.display = 'block';
  bar.style.width = '0';

  let done = 0;
  for (const file of files) {
    try {
      const prepared = await prepareImage(file);
      const url = await storageUpload(storageName(prepared.name), prepared);
      // Введённое название относится к единственному файлу
      const title = (files.length === 1 && typed) || titleFromFile(file.name);
      await api('memes', { method: 'POST', body: JSON.stringify({ title, image_url: url, active: true }) });
      done++;
      bar.style.width = `${(done / files.length) * 100}%`;
    } catch (e) {
      toast(`Ошибка загрузки ${file.name}: ${e.message}`, 'error');
    }
  }
  setTimeout(() => { prog.style.display = 'none'; bar.style.width = '0'; }, 800);
  input.value = '';
  if (done && files.length === 1) $('meme-title-input').value = '';
  toast(`Загружено ${done}/${files.length} мемов${done === files.length ? ' ✓' : ''}`, done === files.length ? 'success' : 'error');
  await loadAll();
}

// ── Проверка картинок ──────────────────────────────────
// Проверка идёт в браузере админа. Safari показывает HEIC, поэтому одной
// удачной загрузки мало — формат смотрим отдельно, по расширению ссылки.
function testImage(url, ms = 15000) {
  return new Promise(resolve => {
    const img = new Image();
    let settled = false;
    const finish = v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish(false), ms);
    img.onload = () => finish(img.naturalWidth > 0);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

function checkRow(m, cls, tag) {
  return `
    <div class="chk-row">
      <img class="chk-thumb admin-meme" src="${esc(m.image_url)}" alt="" loading="lazy">
      <div class="chk-name">${esc(m.title || 'без названия')}<span>.${esc(urlExt(m.image_url) || 'без расширения')}</span></div>
      <span class="chk-tag ${cls}">${tag}</span>
      <button class="meme-del-btn" data-action="deleteMeme" data-id="${m.id}" title="Удалить">🗑</button>
    </div>`;
}

async function checkImages() {
  const box = $('check-results');
  if (!memes.length) { toast('Сначала загрузи мемы'); return; }
  box.hidden = false;

  const broken = [], risky = [];
  let checked = 0;
  // Пятёрками: по одной долго, все разом браузер не вытянет
  for (let i = 0; i < memes.length; i += 5) {
    const chunk = memes.slice(i, i + 5);
    const results = await Promise.all(chunk.map(m => testImage(m.image_url)));
    chunk.forEach((m, k) => {
      if (!results[k]) broken.push(m);
      else if (isRiskyImage(m.image_url)) risky.push(m);
    });
    checked += chunk.length;
    box.innerHTML = `<div class="chk-note">Проверяю ${checked} из ${memes.length}…</div>`;
  }

  if (!broken.length && !risky.length) {
    box.innerHTML = `<span class="chk-tag chk-ok">Всё в порядке</span>
      <div class="chk-note">Проверено мемов: ${memes.length}. Все картинки открываются и лежат в понятном всем формате.</div>`;
    return;
  }

  let html = '';
  if (broken.length) {
    html += `<span class="chk-tag chk-bad">Не открываются: ${broken.length}</span>
      <div class="chk-note">В игре вместо них пустая карточка. Удали и залей заново.</div>`;
    html += broken.map(m => checkRow(m, 'chk-bad', 'битый')).join('');
  }
  if (risky.length) {
    html += `<span class="chk-tag chk-risk chk-gap">Формат не для всех: ${risky.length}</span>
      <div class="chk-note">Здесь они видны, потому что этот браузер такой формат понимает. На Android и в Chrome карточки будут пустыми. Удали и залей заново — загрузка теперь сама переводит в JPEG.</div>`;
    html += risky.map(m => checkRow(m, 'chk-risk', 'не везде')).join('');
  }
  box.innerHTML = html;   // пустые картинки подсветит общий обработчик ошибок
}

async function toggleMeme(el) {
  const m = memes.find(x => x.id === Number(el.dataset.id));
  if (!m) return;
  try {
    await api(`memes?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ active: !m.active }) });
    toast(m.active ? 'Мем скрыт' : 'Мем активирован', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

async function deleteMeme(el) {
  const m = memes.find(x => x.id === Number(el.dataset.id));
  if (!m || !confirm('Удалить мем?')) return;
  try {
    await api(`memes?id=eq.${m.id}`, { method: 'DELETE' });
    const path = String(m.image_url).split(`/${SUPABASE.memesBucket}/`)[1];
    if (path) await storageDelete(path).catch(() => {});
    toast('Мем удалён', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

// ── Ситуации ───────────────────────────────────────────
let sits = [];
function renderSituations(list) {
  sits = list;
  $('sit-count').textContent = list.filter(s => s.active).length + ' / ' + list.length;
  const el = $('sit-list');
  if (!list.length) { el.innerHTML = '<div class="empty-note">Нет ситуаций. Добавь первую!</div>'; return; }
  el.innerHTML = list.map(s => `
    <div class="sit-item ${s.active ? '' : 'inactive'}">
      <div class="sit-text">${esc(s.text)}</div>
      <div class="sit-actions">
        <span class="${s.active ? 'badge-active' : 'badge-inactive'}">${s.active ? 'ON' : 'OFF'}</span>
        <button class="sit-toggle-btn" data-action="toggleSit" data-id="${s.id}" title="${s.active ? 'Скрыть' : 'Показать'}">${s.active ? '👁' : '🚫'}</button>
        <button class="sit-del-btn" data-action="deleteSit" data-id="${s.id}" title="Удалить">🗑</button>
      </div>
    </div>`).join('');
}

async function addSituation() {
  const inp = $('sit-input');
  const text = inp.value.trim();
  if (!text) return toast('Введи текст ситуации!', 'error');
  try {
    await api('situations', { method: 'POST', body: JSON.stringify({ text, active: true }) });
    inp.value = '';
    toast('Ситуация добавлена ✓', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

async function toggleSit(el) {
  const s = sits.find(x => x.id === Number(el.dataset.id));
  if (!s) return;
  try {
    await api(`situations?id=eq.${s.id}`, { method: 'PATCH', body: JSON.stringify({ active: !s.active }) });
    toast(s.active ? 'Ситуация скрыта' : 'Ситуация активирована', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

async function deleteSit(el) {
  const id = Number(el.dataset.id);
  if (!confirm('Удалить ситуацию?')) return;
  try {
    await api(`situations?id=eq.${id}`, { method: 'DELETE' });
    toast('Ситуация удалена', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

async function deleteAllSituations() {
  if (!confirm(`Удалить ВСЕ ${sits.length} ситуаций? Это нельзя отменить!`)) return;
  if (!confirm('Ты уверен? Все ситуации будут удалены безвозвратно.')) return;
  try {
    await api('situations?id=gt.0', { method: 'DELETE' });
    toast('Все ситуации удалены', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

// ── Импорт: Excel / CSV и фото ─────────────────────────
const imports = { excel: [], ocr: [] };

function switchTab(el) {
  const tab = el.dataset.tab;
  $('import-excel').hidden = tab !== 'excel';
  $('import-photo').hidden = tab !== 'photo';
  $('tab-excel').classList.toggle('active', tab === 'excel');
  $('tab-photo').classList.toggle('active', tab === 'photo');
}

async function handleExcel(input) {
  const file = input.files[0];
  if (!file) return;
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    let rows;
    if (/\.csv$/i.test(file.name)) {
      rows = parseCSV(new TextDecoder('utf-8').decode(buf));
    } else {
      if (!window.XLSX) throw new Error('библиотека Excel не загрузилась, обнови страницу');
      const wb = window.XLSX.read(buf, { type: 'array' });
      rows = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
    }
    showPreview('excel', extractSituations(rows), 'Не удалось найти ситуации в файле');
  } catch (e) {
    toast(`Ошибка чтения файла: ${e.message}`, 'error');
  } finally {
    input.value = '';
  }
}

async function handlePhotos(input) {
  const files = Array.from(input.files);
  if (!files.length) return;
  const status = $('ocr-status'), text = $('ocr-status-text'), bar = $('ocr-bar');
  $('ocr-preview').hidden = true;
  status.hidden = false;
  const lines = [];
  let worker = null;
  try {
    if (!window.Tesseract) throw new Error('распознавание не загрузилось, обнови страницу');
    worker = await window.Tesseract.createWorker('rus+eng', 1, {
      logger: m => {
        if (m.status === 'recognizing text') {
          bar.style.width = Math.round(m.progress * 100) + '%';
          text.textContent = `Распознаю... ${Math.round(m.progress * 100)}%`;
        }
      },
    });
    for (let i = 0; i < files.length; i++) {
      text.textContent = `Файл ${i + 1}/${files.length} — распознаю...`;
      bar.style.width = '0';
      const { data } = await worker.recognize(files[i]);
      lines.push(...ocrLines(data.text));
    }
    showPreview('ocr', lines, 'Текст не распознан. Попробуй фото с более чётким текстом.');
  } catch (e) {
    toast(`Ошибка распознавания: ${e.message}`, 'error');
  } finally {
    if (worker) await worker.terminate().catch(() => {});
    status.hidden = true;
    input.value = '';
  }
}

// Предпросмотр импорта. То, что уже есть в базе, по умолчанию не отмечено.
function showPreview(source, lines, emptyMsg) {
  if (!lines.length) return toast(emptyMsg, 'error');
  const have = new Set(sits.map(s => normalize(s.text)));
  const seen = new Set();
  imports[source] = lines;
  const dupes = lines.filter(l => { const k = normalize(l); const d = have.has(k) || seen.has(k); seen.add(k); return d; });
  const dupSet = new Set(dupes);
  $(`${source}-preview-label`).textContent =
    `Найдено ${lines.length}` + (dupes.length ? ` (повторов: ${dupes.length})` : '') + ' — сними галочку, чтобы исключить';
  $(`${source}-preview-list`).innerHTML = lines.map((l, i) => {
    const dup = dupSet.has(l) && (have.has(normalize(l)) || lines.findIndex(x => normalize(x) === normalize(l)) !== i);
    return `<label class="preview-sit-item ${dup ? 'excluded' : ''}" id="${source}-${i}">
      <input type="checkbox" class="preview-sit-check" data-change="togglePreviewItem" ${dup ? '' : 'checked'}>
      <span>${esc(l)}</span>${dup ? '<span class="dup-note">уже есть</span>' : ''}
    </label>`;
  }).join('');
  $(`${source}-preview`).hidden = false;
}

async function importLines(el) {
  const source = el.dataset.source;
  const chosen = imports[source].filter((_, i) => $(`${source}-${i}`)?.querySelector('input').checked);
  if (!chosen.length) return toast('Нет выбранных ситуаций', 'error');
  try {
    await api('situations', { method: 'POST', body: JSON.stringify(chosen.map(text => ({ text, active: true }))) });
    $(`${source}-preview`).hidden = true;
    imports[source] = [];
    toast(`Импортировано ${chosen.length} ситуаций ✓`, 'success');
    loadAll();
  } catch (e) { fail(e); }
}

// ── Предложения игроков ────────────────────────────────
let sugs = [], showHandled = false;

async function loadSuggestions() {
  try {
    sugs = await api('suggestions?select=*&order=created_at.desc') || [];
    renderSuggestions();
  } catch {
    $('sug-list').innerHTML = '<div class="empty-note">Таблица предложений ещё не создана.<br>' +
      '<span class="c-blue">Нажми «Показать SQL» и выполни его заново</span> — добавится блок suggestions.</div>';
    $('sug-count').textContent = '—';
  }
}

function whenStr(iso) {
  if (!iso) return '';
  const d = new Date(iso), diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'только что';
  if (diff < 3600) return Math.floor(diff / 60) + ' мин назад';
  if (diff < 86400) return Math.floor(diff / 3600) + ' ч назад';
  if (diff < 604800) return Math.floor(diff / 86400) + ' дн назад';
  return d.toLocaleDateString('ru-RU');
}

const SUG_LABELS = { situation: 'Ситуация', meme: 'Мем', other: 'Другое' };

function renderSuggestions() {
  const list = showHandled ? sugs : sugs.filter(s => !s.handled);
  const pending = sugs.filter(s => !s.handled).length;
  $('sug-count').textContent = pending + (sugs.length !== pending ? ' / ' + sugs.length : '');
  $('sug-filter-btn').textContent = showHandled ? 'Скрыть обработанные' : 'Показать обработанные';
  const el = $('sug-list');
  if (!list.length) {
    el.innerHTML = `<div class="empty-note">${sugs.length ? 'Все предложения обработаны' : 'Пока ничего не прислали'}</div>`;
    return;
  }
  el.innerHTML = list.map(s => {
    const t = SUG_LABELS[s.type] ? s.type : 'other';
    const who = [s.player, s.room ? 'комната ' + s.room : ''].filter(Boolean).join(' · ');
    return `<div class="sug-item ${s.handled ? 'handled' : ''}">
      <div class="sug-head">
        <span class="sug-type sug-t-${t}">${SUG_LABELS[t]}</span>
        ${who ? `<span class="sug-who">${esc(who)}</span>` : ''}
        <span class="sug-meta">${whenStr(s.created_at)}</span>
      </div>
      <div class="sug-text">${esc(s.text)}</div>
      <div class="sug-acts">
        ${t === 'situation' && !s.handled ? `<button class="sug-btn use" data-action="sugToSituation" data-id="${s.id}">В ситуации</button>` : ''}
        <button class="sug-btn" data-action="sugHandled" data-id="${s.id}">${s.handled ? 'Вернуть' : 'Обработано'}</button>
        <button class="sug-btn del" data-action="sugDelete" data-id="${s.id}">Удалить</button>
      </div>
    </div>`;
  }).join('');
}

async function setHandled(id, val) {
  await api('suggestions?id=eq.' + id, { method: 'PATCH', body: JSON.stringify({ handled: val }) });
  const s = sugs.find(x => x.id === id);
  if (s) s.handled = val;
  renderSuggestions();
}

async function sugHandled(el) {
  const s = sugs.find(x => x.id === Number(el.dataset.id));
  if (s) setHandled(s.id, !s.handled).catch(fail);
}

async function sugDelete(el) {
  const id = Number(el.dataset.id);
  if (!confirm('Удалить предложение?')) return;
  try {
    await api('suggestions?id=eq.' + id, { method: 'DELETE' });
    sugs = sugs.filter(x => x.id !== id);
    renderSuggestions();
    toast('Удалено', 'success');
  } catch (e) { fail(e); }
}

async function sugToSituation(el) {
  const s = sugs.find(x => x.id === Number(el.dataset.id));
  if (!s) return;
  try {
    await api('situations', { method: 'POST', body: JSON.stringify({ text: s.text, active: true }) });
    await setHandled(s.id, true);
    toast('Добавлено в ситуации', 'success');
    loadAll();
  } catch (e) { fail(e); }
}

async function clearHandled() {
  const n = sugs.filter(s => s.handled).length;
  if (!n) return toast('Нечего очищать');
  if (!confirm(`Удалить обработанные предложения (${n} шт.)?`)) return;
  try {
    await api('suggestions?handled=eq.true', { method: 'DELETE' });
    sugs = sugs.filter(s => !s.handled);
    renderSuggestions();
    toast('Удалено: ' + n, 'success');
  } catch (e) { fail(e); }
}

// ── SQL ────────────────────────────────────────────────
const copy = text => navigator.clipboard.writeText(text).then(() => toast('SQL скопирован!', 'success'));
const showSQL = async () => {
  try { $('sql-code').textContent = await setupSQL(currentUser().id); $('sql-modal').hidden = false; } catch (e) { fail(e); }
};
const closeSQL = () => { $('sql-modal').hidden = true; };

// ── Запуск ─────────────────────────────────────────────
bindActions({
  loadAll, showSQL, closeSQL, checkAdmin,
  signOut: logout,
  closeSQLOutside: (el, e) => { if (e.target === el) closeSQL(); },
  copySQL: () => copy($('sql-code').textContent),
  copySetupSQL: () => copy($('setup-sql').textContent),
  pickMemeFiles: () => $('meme-file-input').click(),
  checkImages,
  pickExcel: () => $('excel-input').click(),
  pickPhoto: () => $('photo-sit-input').click(),
  toggleMeme, deleteMeme,
  addSituation, toggleSit, deleteSit, deleteAllSituations,
  switchTab, importLines,
  toggleHandled: () => { showHandled = !showHandled; renderSuggestions(); },
  clearHandled, sugHandled, sugDelete, sugToSituation,
});

$('meme-file-input').addEventListener('change', e => uploadMemes(e.target));
$('excel-input').addEventListener('change', e => handleExcel(e.target));
$('photo-sit-input').addEventListener('change', e => handlePhotos(e.target));
document.addEventListener('change', e => {
  if (e.target.matches('[data-change="togglePreviewItem"]')) {
    e.target.closest('.preview-sit-item').classList.toggle('excluded', !e.target.checked);
  }
});
$('sit-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addSituation(); }
});
softenBrokenImages('img.admin-meme');

$('login-form').addEventListener('submit', login);

if (currentUser()) checkAdmin(); else showLogin();
