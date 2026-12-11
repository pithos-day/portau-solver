/** RGBA の画像（ImageData と同じ形）。 */
export interface Frame {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** カードの地の色（白〜クリーム色）か。 */
export function isCream(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return min > 150 && max - min < 70;
}

/** カードに印刷された文字や絵の色（鮮やかな色か暗い色）か。 */
export function isInk(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min > 50 || max < 110;
}

interface Component {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

/** 2 値マスクの 4 近傍の連結成分。 */
export function components(mask: Uint8Array, width: number, height: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const out: Component[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const c: Component = { minX: width, minY: height, maxX: -1, maxY: -1, area: 0 };
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop() as number;
      const x = i % width;
      const y = (i - x) / width;
      c.area++;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      const push = (j: number) => {
        if (mask[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      };
      if (x > 0) push(i - 1);
      if (x < width - 1) push(i + 1);
      if (y > 0) push(i - width);
      if (y < height - 1) push(i + width);
    }
    out.push(c);
  }
  return out;
}

const STEP = 4;

/**
 * 画面からカードらしい白い長方形を探す。重なった手札は 1 つの塊になるので、
 * 呼び出し側で枚数に分ける。
 */
export function findCardBlobs(frame: Frame): Rect[] {
  const w = Math.floor(frame.width / STEP);
  const h = Math.floor(frame.height / STEP);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * STEP * frame.width + x * STEP) * 4;
      const d = frame.data;
      if (isCream(d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0)) mask[y * w + x] = 1;
    }
  }
  const minH = h * 0.07;
  return components(mask, w, h)
    .filter((c) => {
      const cw = c.maxX - c.minX + 1;
      const ch = c.maxY - c.minY + 1;
      const fill = c.area / (cw * ch);
      return ch >= minH && ch <= h * 0.35 && cw >= ch * 0.5 && fill > 0.35;
    })
    .map((c) => ({
      x: c.minX * STEP,
      y: c.minY * STEP,
      w: (c.maxX - c.minX + 1) * STEP,
      h: (c.maxY - c.minY + 1) * STEP,
    }));
}
