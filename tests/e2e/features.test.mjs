// Сквозные сценарии: своя ситуация с оценкой, фото вместо мема,
// напоминание выбрать мем, кнопка меню не закрывает плашку раунда.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Game, closeBrowser } from './harness.mjs';

after(closeBrowser);

async function withGame(opts, fn) {
  const g = new Game(opts);
  try { await fn(g); } catch (e) { e.message += '\n' + (await g.describe().catch(() => '')); throw e; } finally { await g.close(); }
}

// 1×1 PNG — «снимок с камеры»
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const others = g => g.active().filter(p => p.idx !== g.room().readerIdx);
const reader = g => g.byIdx(g.room().readerIdx);

test('своя ситуация читающего и оценка звёздами (в очки не идёт)', () => withGame({}, async g => {
  const host = await g.setup(4, { rounds: 5 });
  await g.start(host);
  const r = reader(g);
  await r.waitScreen('screen-reader');
  await r.page.click('#own-sit-open');
  assert.equal(await r.page.isDisabled('#own-sit-go'), true, 'пустую ситуацию не разыграть');
  await r.page.fill('#own-sit-text', 'Когда шеф пришёл на работу в пижаме');
  assert.match(await r.page.textContent('#own-sit-count'), /^35 \/ 200$/);
  await r.page.click('#own-sit-go');
  await g.waitFor(() => g.room().phase === 'picking', 'picking');
  assert.equal(g.room().situation, 'Когда шеф пришёл на работу в пижаме');
  assert.equal(g.room().ownSit, true);

  const [a, b, c] = others(g);
  await a.waitScreen('screen-pick');
  assert.match(await a.page.textContent('#pick-sit-label'), new RegExp(`Своя ситуация — ${r.label}`));
  assert.match(await a.page.textContent('#pick-sit-text'), /пижаме/);
  for (const p of [a, b, c]) await p.submitCard(0);
  await g.waitFor(() => g.room().phase === 'judging', 'judging');

  // Пока судья выбирает — оценивают
  await a.waitScreen('screen-waiting-judge');
  await a.page.waitForSelector('#wj-rating:not([hidden]) .sr-star');
  const icons = await a.page.$$eval('#wj-rating .sr-star', bs => bs.map(b => b.textContent));
  assert.deepEqual(icons, ['💩', '💩', '💩⭐', '⭐', '⭐'], '1–2 какашки, 3 — пополам, 4–5 звёзды');
  await a.page.locator('#wj-rating .sr-star').nth(3).click();               // 4 звезды
  await a.page.waitForFunction(() => document.querySelectorAll('#wj-rating .sr-star.on').length === 1);
  await g.waitFor(() => g.room().ratings?.[a.idx] === 4, 'оценка A');
  await b.page.waitForSelector('#wj-rating .sr-star');
  await b.page.locator('#wj-rating .sr-star').nth(1).click();               // 2 звезды
  await g.waitFor(() => g.room().ratings?.[b.idx] === 2, 'оценка B');

  await r.judge(0);
  await g.waitFor(() => g.room().phase === 'result', 'result');
  // Читающий видит среднюю оценку, звёзд для себя — нет
  await r.waitScreen('screen-result');
  await r.page.waitForFunction(() => /3,0/.test(document.getElementById('result-rating').textContent));
  assert.equal(await r.page.locator('#result-rating .sr-star').count(), 0);
  // Третий игрок оценивает уже на итоге раунда
  await c.waitScreen('screen-result');
  await c.page.locator('#result-rating .sr-star').nth(4).click();
  await g.waitFor(() => g.room().ratings?.[c.idx] === 5, 'оценка C');
  await r.page.waitForFunction(() => /3,7.*3 из 3/s.test(document.getElementById('result-rating').textContent));
  const total = Object.values(g.room().players).reduce((s, p) => s + p.score, 0);
  assert.equal(total, 1, 'оценки не дают очков');

  // Следующий раунд — обычный, без оценок
  await g.nextRound();
  assert.equal(g.room().ownSit, false);
  await g.playRound();
  for (const p of g.active()) {
    await p.waitScreen('screen-result');
    assert.equal(await p.page.isHidden('#result-rating'), true);
  }
}));

test('фото с камеры вместо мема: видно на столе всем, рука не тратится', () => withGame({}, async g => {
  const host = await g.setup(3, { rounds: 5 });
  await g.start(host);
  const r = reader(g);
  await r.waitScreen('screen-reader');
  await r.page.click('#sh-top');
  const [a, b] = others(g);
  await a.waitScreen('screen-pick');
  const handBefore = await a.page.locator('#pick-hand .hand-card').count();

  await a.page.setInputFiles('#photo-input', { name: 'camera.png', mimeType: 'image/png', buffer: PNG });
  await a.page.waitForSelector('#lb.open');
  assert.match(await a.page.getAttribute('#lb-img', 'src'), /^data:image\/jpeg;base64,/);
  await a.page.click('#lb-go');
  await a.page.waitForSelector('#hc-photo.selected-hand');
  assert.equal(await a.page.locator('#pick-hand .hand-card').count(), handBefore + 1);
  await a.waitEnabled('#submit-btn');
  await a.page.click('#submit-btn');
  await a.waitScreen('screen-waiting-others');
  assert.equal((await g.backend.secrets(g.code)).hands[a.idx].length, 5, 'рука не тронута');

  await b.submitCard(0);
  await g.waitFor(() => g.room().phase === 'judging', 'judging');
  const photoCard = g.room().tableCards.find(c => c.photo);
  assert.ok(photoCard, 'фото на столе');
  assert.ok(!JSON.stringify(g.room()).includes('base64'), 'картинка не лежит в общей комнате');

  // Судья видит само фото
  await r.waitScreen('screen-judge');
  await r.page.locator('#judge-table .table-card.face-down').first().click();
  await r.page.waitForFunction(() => [...document.querySelectorAll('#judge-table img[data-photo]')]
    .some(i => i.src.startsWith('data:image/jpeg')));
  // Победило фото
  const pos = g.room().tableCards.indexOf(g.room().tableCards.find(c => c.photo));
  await r.page.locator('#judge-table .table-card.face-up').nth(pos).click();
  await r.page.waitForFunction(() => document.getElementById('lb-img').src.startsWith('data:image/jpeg'));
  await r.page.click('#lb-go');
  await r.waitEnabled('#judge-confirm-btn');
  await r.page.click('#judge-confirm-btn');
  await g.waitFor(() => g.room().phase === 'result', 'result');
  assert.equal(g.room().winnerIdx, a.idx);
  for (const p of [r, a, b]) {
    await p.waitScreen('screen-result');
    await p.page.waitForFunction(() => document.querySelector('#result-winner-area img')?.src.startsWith('data:image/jpeg'));
  }
}));

test('напоминание каждые 10 секунд, пока мем не отправлен; меню не закрывает плашку раунда', () => withGame({}, async g => {
  const host = await g.setup(3, { rounds: 5 });
  await g.start(host);
  const r = reader(g);
  await r.waitScreen('screen-reader');
  await r.page.click('#sh-top');
  const [a, b] = others(g);
  for (const p of [a, b, r]) {
    await p.page.evaluate(() => {
      window.__vib = 0;
      navigator.vibrate = () => { window.__vib++; return true; };
    });
  }
  await a.waitScreen('screen-pick');

  // Кнопка меню и плашка раунда не пересекаются
  const box = async (p, sel) => p.page.locator(sel).boundingBox();
  const burger = await box(a, '#hamburger-btn');
  const badge = await box(a, '#pick-round-badge');
  assert.ok(badge.x >= burger.x + burger.width, `плашка раунда под кнопкой меню: ${JSON.stringify({ burger, badge })}`);

  await a.page.waitForTimeout(4000);
  assert.equal(await a.page.evaluate(() => window.__vib), 0, 'раньше 10 секунд не напоминаем');
  await a.page.waitForFunction(() => window.__vib >= 1, null, { timeout: 9000 });
  assert.ok(await a.page.evaluate(() => document.getElementById('screen-pick').classList.contains('nudge')));
  await a.submitCard(0);
  const n = await a.page.evaluate(() => window.__vib);
  await b.page.waitForFunction(() => window.__vib >= 1, null, { timeout: 2000 });   // b всё ещё думает
  await a.page.waitForTimeout(10500);
  assert.equal(await a.page.evaluate(() => window.__vib), n, 'после отправки напоминаний нет');
  assert.equal(await r.page.evaluate(() => window.__vib), 0, 'читающему не напоминаем');
}));
