// Фото с камеры вместо мема: уменьшаем на устройстве до разумного размера,
// чтобы его можно было быстро отправить и показать всем за столом.
const MAX_CHARS = 250_000;           // сервер принимает до 400 000 символов
const STEPS = [[1024, 0.8], [900, 0.72], [760, 0.66], [640, 0.6], [520, 0.55], [420, 0.5]];

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('не удалось открыть фото')); };
    img.src = url;
  });
}

// Возвращает data:image/jpeg;base64,... не длиннее MAX_CHARS.
// Поворот по EXIF браузеры применяют сами при отрисовке <img>.
export async function compressPhoto(file) {
  const img = await loadImage(file);
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  if (!w0 || !h0) throw new Error('пустое фото');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let out = '';
  for (const [side, q] of STEPS) {
    const k = Math.min(1, side / Math.max(w0, h0));
    canvas.width = Math.round(w0 * k);
    canvas.height = Math.round(h0 * k);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    out = canvas.toDataURL('image/jpeg', q);
    if (out.length <= MAX_CHARS) return out;
  }
  if (out.length > MAX_CHARS) throw new Error('фото слишком большое');
  return out;
}
