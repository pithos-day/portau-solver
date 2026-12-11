import { components, type Frame, isCream, isInk, type Rect } from "./detect.ts";

const GRID_W = 10;
const GRID_H = 14;

/** カード隅のランク文字の特徴量。 */
export interface GlyphFeature {
  /** GRID_W × GRID_H のマス目ごとのインクの割合。 */
  grid: number[];
  /** 文字の幅 / 高さ。 */
  aspect: number;
  /** インクの平均色（0〜1）。ジョーカー（黒）と J（赤・青緑）の区別に使う。 */
  color: [number, number, number];
}

/** カード隅の切り出し範囲（カードの外接矩形に対する割合）。 */
const CORNER_W = 0.36;
const CORNER_H = 0.42;
/** 外接矩形は粗く求めているので、少し外側から切り出す。 */
const MARGIN = 0.06;

/**
 * カードの左上の隅からランク文字を探して特徴量にする。見つからなければ null。
 * 切り出し範囲の端に触れるインクは背景や絵柄とみなして捨て、周りがカードの地の色に
 * 囲まれた一番上の文字（10 なら 2 文字分）を使う。
 */
export function extractGlyph(
  frame: Frame,
  card: Rect,
): { feature: GlyphFeature; box: Rect } | null {
  // 光の当たり方で文字が薄く写ることがあるので、見つからなければ「地の色でないもの」を文字として探し直す
  return extractWith(frame, card, true);
}

function extractWith(
  frame: Frame,
  card: Rect,
  faint: boolean,
): { feature: GlyphFeature; box: Rect } | null {
  const cx = Math.max(0, Math.round(card.x - card.w * MARGIN));
  const cy = Math.max(0, Math.round(card.y - card.h * MARGIN));
  const cw = Math.min(frame.width - cx, Math.round(card.w * (CORNER_W + MARGIN)));
  const ch = Math.min(frame.height - cy, Math.round(card.h * (CORNER_H + MARGIN)));
  if (cw < 8 || ch < 8) return null;
  const ink = new Uint8Array(cw * ch);
  const cream = new Uint8Array(cw * ch);
  const d = frame.data;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = ((cy + y) * frame.width + cx + x) * 4;
      const r = d[i] ?? 0;
      const g = d[i + 1] ?? 0;
      const b = d[i + 2] ?? 0;
      if (isCream(r, g, b)) cream[y * cw + x] = 1;
      else if (faint || isInk(r, g, b)) ink[y * cw + x] = 1;
    }
  }

  /** 成分を囲む枠のうち地の色の割合。全体と左右の辺それぞれで測る。 */
  const creamAround = (c: { minX: number; minY: number; maxX: number; maxY: number }) => {
    const ratio = (x0: number, x1: number, y0: number, y1: number, ring: boolean) => {
      let n = 0;
      let total = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (ring && y !== y0 && y !== y1 && x !== x0 && x !== x1) continue;
          if (x < 0 || y < 0 || x >= cw || y >= ch) continue;
          total++;
          if (cream[y * cw + x]) n++;
        }
      }
      return total > 0 ? n / total : 0;
    };
    const x0 = c.minX - 2;
    const x1 = c.maxX + 2;
    const y0 = c.minY - 2;
    const y1 = c.maxY + 2;
    return {
      all: ratio(x0, x1, y0, y1, true),
      sides: Math.min(ratio(x0, x0, y0, y1, false), ratio(x1, x1, y0, y1, false)),
    };
  };

  // カードの外（上端より上、左端より左）を除く。文字がカードの縁に近くても背景とつながらないようにする
  const isCreamAt = (x: number, y: number) => cream[y * cw + x] === 1;
  for (let x = 0; x < cw; x++) {
    let y = 0;
    while (y < ch - 1 && !(isCreamAt(x, y) && isCreamAt(x, y + 1))) y++;
    for (let k = 0; k < y; k++) ink[k * cw + x] = 0;
  }
  for (let y = 0; y < ch; y++) {
    let x = 0;
    while (x < cw - 1 && !(isCreamAt(x, y) && isCreamAt(x + 1, y))) x++;
    for (let k = 0; k < x; k++) ink[y * cw + k] = 0;
  }

  // 細い線がアンチエイリアスで途切れるので、3×3 で膨らませてから連結成分を取る
  const thick = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!ink[y * cw + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < cw && yy < ch) thick[yy * cw + xx] = 1;
        }
      }
    }
  }
  // 文字は左右とも地の色に挟まれる。カードの縁の影など、片側が背景の成分は捨てる
  const isSurrounded = (c: { minX: number; minY: number; maxX: number; maxY: number }) => {
    const r = creamAround(c);
    return r.all > 0.3;
  };
  const minArea = Math.max(10, (cw * ch) / 300);
  // 下端に触れる成分は残す（ジョーカーの縦書きの JOKER は切り出し範囲の下まで続く。
  // 下の方は後で最初の空き行で切る）
  const comps = components(thick, cw, ch).filter(
    (c) => c.area >= minArea && c.minX > 0 && c.minY > 0 && c.maxX < cw - 1 && isSurrounded(c),
  );
  if (comps.length === 0) return null;

  // 左上の文字（一番上で、ある程度の高さがある成分）と、その高さの範囲に収まる成分
  // （10 の 1 と 0、J の払いなど）をまとめる。下にあるスートの記号は含めない
  const tallest = Math.max(...comps.map((c) => c.maxY - c.minY + 1));
  const candidates = comps.filter((c) => c.maxY - c.minY + 1 >= tallest * 0.5);
  const top = candidates.reduce((a, b) => (b.minY < a.minY ? b : a));
  const topH = top.maxY - top.minY + 1;
  const group = comps.filter((c) => {
    const ch2 = c.maxY - c.minY + 1;
    const overlap = Math.min(c.maxY, top.maxY) - Math.max(c.minY, top.minY) + 1;
    const gap = Math.max(c.minX - top.maxX, top.minX - c.maxX);
    // 離れた小さな成分（隣のカードとの境目の影など）は含めない
    return overlap >= 0.6 * ch2 && gap < topH * 0.4 && c.area >= top.area * 0.15;
  });
  const box = {
    minX: Math.min(...group.map((c) => c.minX)),
    minY: Math.min(...group.map((c) => c.minY)),
    maxX: Math.max(...group.map((c) => c.maxX)),
    maxY: Math.max(...group.map((c) => c.maxY)),
  };
  // 膨らませたせいで下のスート記号とつながることがあるので、元のインクで
  // 上から見て最初に空いた行で切る（ジョーカーの縦書きも最初の 1 文字になる）
  const rowInk = (y: number) => {
    let n = 0;
    for (let x = box.minX; x <= box.maxX; x++) if (ink[y * cw + x]) n++;
    return n;
  };
  const rowHasInk = (y: number) => {
    for (let x = box.minX; x <= box.maxX; x++) if (ink[y * cw + x]) return true;
    return false;
  };
  while (box.minY < box.maxY && !rowHasInk(box.minY)) box.minY++;
  for (let y = box.minY + 1; y < box.maxY; y++) {
    // 細い斜線は 1 行だけ途切れることがあるので、2 行続けて空いたところで切る。
    // 文字とスートの間に薄い滲みが数ドット残ることがあるので、文字の上の方（A の頂点など）を
    // 過ぎたら 2 ドット以下の行も空きとみなす
    const sparse = y - box.minY >= (box.maxY - box.minY) * 0.4 ? 2 : 0;
    if (rowInk(y) <= sparse && rowInk(y + 1) <= sparse) {
      box.maxY = y - 1;
      break;
    }
  }
  const colHasInk = (x: number) => {
    for (let y = box.minY; y <= box.maxY; y++) if (ink[y * cw + x]) return true;
    return false;
  };
  while (box.minX < box.maxX && !colHasInk(box.minX)) box.minX++;
  while (box.maxX > box.minX && !colHasInk(box.maxX)) box.maxX--;
  const gw = box.maxX - box.minX + 1;
  const gh = box.maxY - box.minY + 1;
  if (gh < 5) return null;

  const grid = new Array<number>(GRID_W * GRID_H).fill(0);
  const counts = new Array<number>(GRID_W * GRID_H).fill(0);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (let y = box.minY; y <= box.maxY; y++) {
    for (let x = box.minX; x <= box.maxX; x++) {
      const gx = Math.min(GRID_W - 1, Math.floor(((x - box.minX) / gw) * GRID_W));
      const gy = Math.min(GRID_H - 1, Math.floor(((y - box.minY) / gh) * GRID_H));
      const k = gy * GRID_W + gx;
      counts[k] = (counts[k] ?? 0) + 1;
      if (ink[y * cw + x]) {
        grid[k] = (grid[k] ?? 0) + 1;
        const i = ((cy + y) * frame.width + cx + x) * 4;
        sr += d[i] ?? 0;
        sg += d[i + 1] ?? 0;
        sb += d[i + 2] ?? 0;
        n++;
      }
    }
  }
  for (let k = 0; k < grid.length; k++)
    grid[k] = (counts[k] ?? 0) > 0 ? (grid[k] ?? 0) / (counts[k] ?? 1) : 0;
  return {
    feature: {
      grid,
      aspect: gw / gh,
      color: [sr / n / 255, sg / n / 255, sb / n / 255],
    },
    box: { x: cx + box.minX, y: cy + box.minY, w: gw, h: gh },
  };
}

/** 2 つの特徴量の距離。小さいほど似ている。 */
export function glyphDistance(a: GlyphFeature, b: GlyphFeature): number {
  let shape = 0;
  for (let k = 0; k < a.grid.length; k++) {
    const diff = (a.grid[k] ?? 0) - (b.grid[k] ?? 0);
    shape += diff * diff;
  }
  shape = Math.sqrt(shape / a.grid.length);
  const aspect = Math.abs(Math.log(a.aspect / b.aspect));
  // 色は「黒っぽいか」だけを見る（赤と青緑はどのランクにもある）
  const dark = (c: [number, number, number]) => {
    const max = Math.max(...c);
    return max === 0 || (max - Math.min(...c)) / max < 0.3;
  };
  const color = dark(a.color) === dark(b.color) ? 0 : 1;
  return shape + 0.5 * aspect + 0.5 * color;
}
