import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV, detectDelimiter, extractSituations, ocrLines, normalize, titleFromFile,
         needsJpeg, jpegName, urlExt, isRiskyImage } from '../../js/admin/import.js';

test('разделитель: точка с запятой, запятая, табуляция', () => {
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a,b,c'), ',');
  assert.equal(detectDelimiter('a\tb'), '\t');
  assert.equal(detectDelimiter('"a;b",c'), ',');
});

test('CSV: кавычки, экранирование, перенос внутри ячейки, CRLF, BOM', () => {
  const rows = parseCSV('﻿"x; y";"он сказал ""да"""\r\n"две\nстроки";z\r\n\r\nпоследняя');
  assert.deepEqual(rows, [['x; y', 'он сказал "да"'], ['две\nстроки', 'z'], [], ['последняя']]);
});

test('ситуации из первого столбца, короткие и заголовки пропускаются', () => {
  assert.deepEqual(extractSituations([['Ситуация'], ['Когда опоздал на поезд'], ['коротко'], ['Карта игрока (заголовок)']]),
    ['Когда опоздал на поезд']);
});

test('ситуации в формате «Карта N»', () => {
  const rows = [
    ['Карта 1', '', 'Карта 2'],
    ['Когда кот сел на ноутбук', '', 'Когда начальник пишет в пятницу'],
    ['Когда забыл зарядку дома', '', ''],
    ['Карта 3'],
    ['Когда тесты прошли с первого раза'],
  ];
  assert.deepEqual(extractSituations(rows), [
    'Когда кот сел на ноутбук', 'Когда начальник пишет в пятницу', 'Когда забыл зарядку дома',
    'Когда тесты прошли с первого раза',
  ]);
});

test('OCR: пустые строки и номера отбрасываются', () => {
  assert.deepEqual(ocrLines('12\n\n  Когда вышел из дома  \nкот'), ['Когда вышел из дома']);
});

test('сравнение текстов без учёта регистра, ё и знаков', () => {
  assert.equal(normalize('Ёлка, «ЕЛКА»!'), normalize('елка елка'));
  assert.equal(titleFromFile('кот_в-шоке.final.png'), 'кот в шоке.final');
});

test('в JPEG переводим только то, что откроется не везде или слишком большое', () => {
  assert.equal(needsJpeg('image/heic', 4032), true);     // фото с айфона
  assert.equal(needsJpeg('image/heif', 3024), true);
  assert.equal(needsJpeg('image/tiff', 900), true);
  assert.equal(needsJpeg('', 800), true);                // тип не определился
  assert.equal(needsJpeg('IMAGE/JPEG', 1200), false);    // регистр не важен
  assert.equal(needsJpeg('image/png', 800), false);
  assert.equal(needsJpeg('image/webp', 1600), false);    // ровно на границе
  assert.equal(needsJpeg('image/jpeg', 4000), true);     // большое — уменьшаем
});

test('анимацию не трогаем, даже крупную', () => {
  assert.equal(needsJpeg('image/gif', 4000), false);
});

test('имя файла после перевода в JPEG', () => {
  assert.equal(jpegName('IMG_0042.HEIC'), 'IMG_0042.jpg');
  assert.equal(jpegName('кот.v2.png'), 'кот.v2.jpg');
  assert.equal(jpegName('безрасширения'), 'безрасширения.jpg');
});

test('расширение из ссылки, с параметрами и в любом регистре', () => {
  assert.equal(urlExt('https://x.co/s/memes/1_ab_IMG.HEIC'), 'heic');
  assert.equal(urlExt('https://x.co/s/memes/kot.png?token=1'), 'png');
  assert.equal(urlExt('https://x.co/s/memes/noext'), '');
  assert.equal(urlExt(null), '');
});

test('формат, который увидят не все', () => {
  assert.equal(isRiskyImage('https://x.co/a.heic'), true);
  assert.equal(isRiskyImage('https://x.co/a.TIFF'), true);
  assert.equal(isRiskyImage('https://x.co/a.jpg'), false);
  assert.equal(isRiskyImage('https://x.co/a.png?t=1'), false);
});
