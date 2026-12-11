import { components, type Frame, isCream, isInk, type Rect } from "./detect.ts";

/** 見本と照合するときのマス目の大きさ（文字の外接矩形に余白を足した範囲を等分する）。 */
const GRID_W = 20;
const GRID_H = 28;
/** 外接矩形の外に足す余白（幅・高さに対する割合）。文字の外が地の色であることも照合に含める。 */
const PAD_X = 0.2;
const PAD_Y = 0.12;

/**
 * カード隅のランク文字のまわりの切り出し。見本との照合は、外接矩形の取り方を少しずつ
 * 変えながらこの切り出しの上で行う（スートの記号が下に付いてくる、カードが傾いて写る、
 * などで外接矩形がずれても合うように）。
 */
export interface GlyphPatch {
  width: number;
  height: number;
  /** 画素ごとのインクの濃さ（0〜1）。カードの地の色からどれだけ離れているか。 */
  ink: number[];
  /** 文字の外接矩形（切り出しの中の座標）。 */
  box: Rect;
  /** 濃いインクの平均色（0〜1）。ジョーカー（黒）と J（赤・青緑）の区別に使う。 */
  color: [number, number, number];
}

/**
 * 認識に使う見本。公式のカード画像（assets/cards/）から scripts/build-templates.ts で作るか、
 * 画面で「覚える」と、読み取った文字から作る。同じランクに見本が複数あってよい。
 */
export interface GlyphTemplate {
  /** 0 = ジョーカー、1〜13 = A〜K。 */
  card: number;
  /** GRID_W × GRID_H のインクの濃さ（ぼかして平均 0・長さ 1 にしたもの）。 */
  map: number[];
  /** 文字の幅 / 高さ。 */
  aspect: number;
  /** インクが黒か（ジョーカー）。 */
  dark: boolean;
}

/** カード隅の切り出し範囲（カードの外接矩形に対する割合）。 */
const CORNER_W = 0.36;
const CORNER_H = 0.42;
/** 外接矩形は粗く求めているので、少し外側から切り出す。 */
const MARGIN = 0.06;
/** 切り出しの端からこの画素数以内にある、この面積以下のインクは背景の残りとみなす。 */
const SPECK_EDGE = 2;
const SPECK_AREA = 4;
/** 地の色からの差（0〜255）がこの範囲で、インクの濃さが 0 から 1 になる。 */
const INK_LOW = 25;
const INK_HIGH = 95;

/**
 * カードの左上の隅からランク文字を探し、まわりを切り出す。見つからなければ null。
 * 切り出し範囲の端に触れるインクは背景や絵柄とみなして捨て、周りがカードの地の色に
 * 囲まれた一番上の文字（10 なら 2 文字分）を使う。
 */
export function extractGlyph(frame: Frame, card: Rect): { patch: GlyphPatch; box: Rect } | null {
  // 光の当たり方で文字が薄く写ることがあるので、見つからなければ「地の色でないもの」を文字として探し直す
  return extractWith(frame, card, true);
}

function extractWith(
  frame: Frame,
  card: Rect,
  faint: boolean,
): { patch: GlyphPatch; box: Rect } | null {
  const cx = Math.max(0, Math.round(card.x - card.w * MARGIN));
  const cy = Math.max(0, Math.round(card.y - card.h * MARGIN));
  const cw = Math.min(frame.width - cx, Math.round(card.w * (CORNER_W + MARGIN)));
  const ch = Math.min(frame.height - cy, Math.round(card.h * (CORNER_H + MARGIN)));
  if (cw < 8 || ch < 8) return null;
  const ink = new Uint8Array(cw * ch);
  const cream = new Uint8Array(cw * ch);
  const creamSum = [0, 0, 0];
  let creamN = 0;
  const d = frame.data;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = ((cy + y) * frame.width + cx + x) * 4;
      const r = d[i] ?? 0;
      const g = d[i + 1] ?? 0;
      const b = d[i + 2] ?? 0;
      if (isCream(r, g, b)) {
        cream[y * cw + x] = 1;
        creamSum[0] += r;
        creamSum[1] += g;
        creamSum[2] += b;
        creamN++;
      } else if (faint || isInk(r, g, b)) ink[y * cw + x] = 1;
    }
  }
  if (creamN === 0) return null;
  const base = creamSum.map((v) => v / creamN);
  // 地の色からの離れ具合でインクの濃さを測る（2 値にすると、ぼけた画面とくっきりした公式画像で
  // 線の太さが変わってしまう）
  const soft = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = ((cy + y) * frame.width + cx + x) * 4;
      const diff = Math.max(
        Math.abs((d[i] ?? 0) - (base[0] ?? 0)),
        Math.abs((d[i + 1] ?? 0) - (base[1] ?? 0)),
        Math.abs((d[i + 2] ?? 0) - (base[2] ?? 0)),
      );
      soft[y * cw + x] = Math.min(1, Math.max(0, (diff - INK_LOW) / (INK_HIGH - INK_LOW)));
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

  // カードの外（上端より上、左端より左）を除く。文字がカードの縁に近くても背景とつながらないようにする。
  // 列ごとに「最初に地の色が 2 画素続く位置」を縁とするが、縁のすぐそばの文字（3 や Q の上端など）では
  // 文字の下まで進んでしまう。そこで縁を直線で当てはめ、直線のすぐ近くに地の色が 1 画素でもあれば
  // そこを縁とする（重なった手札で直線が隣のカードの縁に合ったときは、近くが背景なので使われない）
  const isCreamAt = (x: number, y: number) => cream[y * cw + x] === 1;
  const firstTop = Array.from({ length: cw }, (_, x) => {
    let y = 0;
    while (y < ch - 1 && !(isCreamAt(x, y) && isCreamAt(x, y + 1))) y++;
    return y;
  });
  const firstLeft = Array.from({ length: ch }, (_, y) => {
    let x = 0;
    while (x < cw - 1 && !(isCreamAt(x, y) && isCreamAt(x + 1, y))) x++;
    return x;
  });
  const topEdge = edgeLine(firstTop);
  const leftEdge = edgeLine(firstLeft);
  for (let x = 0; x < cw; x++) {
    let y = firstTop[x] ?? 0;
    const e = topEdge(x);
    for (let yy = Math.max(0, e - EDGE_NEAR); yy <= e + EDGE_NEAR && yy < y; yy++) {
      if (isCreamAt(x, yy)) {
        y = yy;
        break;
      }
    }
    for (let k = 0; k < y; k++) {
      ink[k * cw + x] = 0;
      soft[k * cw + x] = 0;
    }
  }
  for (let y = 0; y < ch; y++) {
    let x = firstLeft[y] ?? 0;
    const e = leftEdge(y);
    for (let xx = Math.max(0, e - EDGE_NEAR); xx <= e + EDGE_NEAR && xx < x; xx++) {
      if (isCreamAt(xx, y)) {
        x = xx;
        break;
      }
    }
    for (let k = 0; k < x; k++) {
      ink[y * cw + k] = 0;
      soft[y * cw + k] = 0;
    }
  }

  // 切り出しの端の近くに残った背景の小さな点を消す（膨らませたときに文字と切り出しの端をつながないように）
  for (const c of components(ink, cw, ch)) {
    if (c.area > SPECK_AREA || (c.minX > SPECK_EDGE && c.minY > SPECK_EDGE)) continue;
    for (let y = c.minY; y <= c.maxY; y++) {
      for (let x = c.minX; x <= c.maxX; x++) {
        ink[y * cw + x] = 0;
        soft[y * cw + x] = 0;
      }
    }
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

  // 照合で外接矩形を広げたり下に伸ばしたりするので、まわりも含めて切り出す
  const px0 = Math.max(0, box.minX - Math.ceil(gw * 0.6));
  const px1 = Math.min(cw - 1, box.maxX + Math.ceil(gw * 0.6));
  const py0 = Math.max(0, box.minY - Math.ceil(gh * 0.3));
  const py1 = Math.min(ch - 1, box.maxY + Math.ceil(gh * 0.6));
  const pw = px1 - px0 + 1;
  const ph = py1 - py0 + 1;
  const patchInk = new Array<number>(pw * ph);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const v = soft[(py0 + y) * cw + px0 + x] ?? 0;
      patchInk[y * pw + x] = Math.round(v * 1000) / 1000;
      const inBox =
        px0 + x >= box.minX && px0 + x <= box.maxX && py0 + y >= box.minY && py0 + y <= box.maxY;
      if (inBox && v > 0.5) {
        // 縁のぼけた画素は地の色が混ざるので、濃いところだけで色を測る
        const i = ((cy + py0 + y) * frame.width + cx + px0 + x) * 4;
        const wt = v * v;
        sr += (d[i] ?? 0) * wt;
        sg += (d[i + 1] ?? 0) * wt;
        sb += (d[i + 2] ?? 0) * wt;
        n += wt;
      }
    }
  }
  if (n === 0) return null;
  return {
    patch: {
      width: pw,
      height: ph,
      ink: patchInk,
      box: { x: box.minX - px0, y: box.minY - py0, w: gw, h: gh },
      color: [sr / n / 255, sg / n / 255, sb / n / 255],
    },
    box: { x: cx + box.minX, y: cy + box.minY, w: gw, h: gh },
  };
}

/**
 * カードの縁の位置（列ごと・行ごとに最初に地の色になった位置 first）に直線を当てはめる。
 * 縁のそばに文字があると first はそこだけ奥にずれるので、傾きを振って「直線の近くに乗る点が
 * 一番多い」ものを選ぶ。直線の位置は奥にずれた点に引っ張られないよう、下側の分位点で決める。
 */
function edgeLine(first: readonly number[]): (i: number) => number {
  const n = first.length;
  let best = { a: 0, b: 0, score: -1 };
  for (let b = -EDGE_MAX_SLOPE; b <= EDGE_MAX_SLOPE + 1e-9; b += EDGE_SLOPE_STEP) {
    const offsets = first.map((v, i) => v - b * i).sort((p, q) => p - q);
    const a = offsets[Math.floor(n * 0.2)] ?? 0;
    let score = 0;
    for (const o of offsets) if (o >= a - 1 && o <= a + 1.5) score++;
    if (score > best.score) best = { a, b, score };
  }
  const { a, b } = best;
  return (i) => Math.round(a + b * i);
}
const EDGE_MAX_SLOPE = 0.3;
const EDGE_SLOPE_STEP = 0.02;
/** 当てはめた縁からこの画素数以内の地の色を縁とみなす。 */
const EDGE_NEAR = 2;

/**
 * 見本のインクが黒っぽいか（ジョーカー）。赤と青緑はどのランクにもあるので、色はこれだけを見る。
 * ゲームの画面では黒も青みがかって写り、赤は紫寄りにくすむので、「赤みがなく、鮮やかさが低い」で見分ける。
 */
function isDarkInk(color: readonly number[]): boolean {
  const [r = 0, g = 0, b = 0] = color;
  if (r > b) return false;
  const max = Math.max(r, g, b);
  return max === 0 || (max - Math.min(r, g, b)) / max < DARK_SATURATION;
}
const DARK_SATURATION = 0.6;

/**
 * 色の食い違いの罰。インクが鮮やかなほど色付きの見本に、くすんでいるほどジョーカーの見本に近いとみる。
 * 画面共有では、映像の色の間引き（4:2:0）や縮小、HDR の色あせで細い線の色がくすむ。青緑の文字の
 * 鮮やかさは、きれいな画面でも 0.64 前後と黒（0.6 未満）との境目に近い。黒か色付きかを 2 値で決めて
 * 大きな罰を足すと、くすんだ青緑の 2 や 4 がジョーカーと読まれてしまうので、境目の前後でなだらかに
 * 変わる小さな罰にして、形の違いで決まるようにしている。
 */
function colorPenalty(color: readonly number[], dark: boolean): number {
  const [r = 0, g = 0, b = 0] = color;
  const max = Math.max(r, g, b);
  const saturation = max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
  const colorful =
    r > b
      ? 1
      : Math.min(
          1,
          Math.max(0, (saturation - DULL_SATURATION) / (VIVID_SATURATION - DULL_SATURATION)),
        );
  return COLOR_PENALTY * (dark ? colorful : 1 - colorful);
}
const COLOR_PENALTY = 0.15;
/** これ以下の鮮やかさは黒（ジョーカー）とみる。 */
const DULL_SATURATION = 0.45;
/** これ以上の鮮やかさは色付きとみる。 */
const VIVID_SATURATION = 0.65;

const CELLS = GRID_W * GRID_H;

/**
 * 切り出しの中の矩形（余白込み）を GRID_W × GRID_H に縮めたインクの濃さ（各マスの中心を
 * 双線形補間で測る）。angle（ラジアン）を付けると、矩形を中心のまわりに回して測る（傾いて写ったカード用）。
 */
function sample(patch: GlyphPatch, rect: Rect, angle: number, out: Float32Array): void {
  const { width, height, ink } = patch;
  const fullW = rect.w * (1 + 2 * PAD_X);
  const fullH = rect.h * (1 + 2 * PAD_Y);
  const cellW = fullW / GRID_W;
  const cellH = fullH / GRID_H;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // 画素 (i, j) の値は画素の中心 (i + 0.5, j + 0.5) のものとして補間する
  const cx = rect.x + rect.w / 2 - 0.5;
  const cy = rect.y + rect.h / 2 - 0.5;
  const px = (xi: number, yi: number) =>
    xi < 0 || yi < 0 || xi >= width || yi >= height ? 0 : (ink[yi * width + xi] as number);
  for (let gy = 0; gy < GRID_H; gy++) {
    const v = (gy + 0.5) * cellH - fullH / 2;
    // 行の左端の位置と、1 マス右へ進むごとの増分
    let x = cx + (0.5 * cellW - fullW / 2) * cos - v * sin;
    let y = cy + (0.5 * cellW - fullW / 2) * sin + v * cos;
    const stepX = cellW * cos;
    const stepY = cellW * sin;
    for (let gx = 0; gx < GRID_W; gx++, x += stepX, y += stepY) {
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      let p00: number;
      let p10: number;
      let p01: number;
      let p11: number;
      if (x0 >= 0 && y0 >= 0 && x0 + 1 < width && y0 + 1 < height) {
        const k = y0 * width + x0;
        p00 = ink[k] as number;
        p10 = ink[k + 1] as number;
        p01 = ink[k + width] as number;
        p11 = ink[k + width + 1] as number;
      } else {
        p00 = px(x0, y0);
        p10 = px(x0 + 1, y0);
        p01 = px(x0, y0 + 1);
        p11 = px(x0 + 1, y0 + 1);
      }
      out[gy * GRID_W + gx] =
        (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
    }
  }
}

/** 少しぼかして（1-2-1 のフィルタ）平均 0・長さ 1 にする（内積がそのまま正規化相互相関になる）。 */
function normalize(grid: Float32Array): Float32Array | null {
  const tmp = new Float32Array(CELLS);
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const k = y * GRID_W + x;
      const l = x > 0 ? (grid[k - 1] as number) : 0;
      const r = x < GRID_W - 1 ? (grid[k + 1] as number) : 0;
      tmp[k] = l + 2 * (grid[k] as number) + r;
    }
  }
  const out = new Float32Array(CELLS);
  let sum = 0;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const k = y * GRID_W + x;
      const u = y > 0 ? (tmp[k - GRID_W] as number) : 0;
      const d = y < GRID_H - 1 ? (tmp[k + GRID_W] as number) : 0;
      const v = u + 2 * (tmp[k] as number) + d;
      out[k] = v;
      sum += v;
    }
  }
  const mean = sum / CELLS;
  let norm = 0;
  for (let k = 0; k < CELLS; k++) {
    const v = (out[k] as number) - mean;
    out[k] = v;
    norm += v * v;
  }
  if (norm < 1e-9) return null;
  norm = Math.sqrt(norm);
  for (let k = 0; k < CELLS; k++) out[k] = (out[k] as number) / norm;
  return out;
}

/** 読み取った文字をそのまま見本にする（画面で「覚える」とき）。 */
export function templateFromPatch(card: number, patch: GlyphPatch): GlyphTemplate | null {
  const grid = new Float32Array(CELLS);
  sample(patch, patch.box, 0, grid);
  const map = normalize(grid);
  if (!map) return null;
  return {
    card,
    map: Array.from(map, (v) => Math.round(v * 10000) / 10000),
    aspect: patch.box.w / patch.box.h,
    dark: isDarkInk(patch.color),
  };
}

/**
 * 外接矩形の取り方の候補（上端と左端は合わせたまま高さ・幅を変える）。文字の下にスートの記号や
 * 縦書きの JOKER の次の文字がつながって高くなる、10 の 1 と 0 の片方を取りこぼす、などを吸収する。
 */
const HEIGHT_FACTORS = [0.42, 0.48, 0.55, 0.62, 0.7, 0.78, 0.85, 0.92, 1, 1.12, 1.25];
const WIDTH_FACTORS = [0.9, 1, 1.1];
/** カードの傾き（ラジアン）。盤面のカードは扇形に並んで、端ほど大きく傾いて写る。 */
const ANGLES = [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3];
/** 詰めるのは、粗く探した距離が一番近いものからこの差までの見本だけ。 */
const REFINE_MARGIN = 0.15;

/** 文字の縦横比の比（読み取り / 見本）がこの範囲なら差を付けない。盤面のカードは奥に倒れて写るので横長になる。 */
const ASPECT_MIN = 0.8;
const ASPECT_MAX = 1.9;

/** 見本の map を Float32Array にしたものを覚えておく（見本の配列は呼ぶたびに作り直されることがある）。 */
const prepared = new WeakMap<GlyphTemplate, Float32Array>();
function mapOf(t: GlyphTemplate): Float32Array {
  let m = prepared.get(t);
  if (!m) {
    m = Float32Array.from(t.map);
    prepared.set(t, m);
  }
  return m;
}

/** 外接矩形の取り方：[高さ, 幅, 傾き] の候補の番号と、左右・上下のずらし（画素）。 */
type Pose = [number, number, number, number, number];

interface Candidate {
  map: Float32Array;
  aspect: number;
  pose: Pose;
}

/**
 * 切り出した文字と見本の距離（小さいほど似ている）を、見本ごとに一番合う外接矩形で測り、
 * 一番近い見本を返す。距離は 1 − 正規化相互相関に、縦横比と色の食い違いの罰を足したもの。
 */
export function matchGlyph(
  patch: GlyphPatch,
  templates: readonly GlyphTemplate[],
): { template: GlyphTemplate | null; distance: number; margin: number } {
  if (templates.length === 0)
    return { template: null, distance: Number.POSITIVE_INFINITY, margin: 0 };
  const grid = new Float32Array(CELLS);
  const b = patch.box;
  const cache = new Map<string, Candidate | null>();
  const candidate = (pose: Pose): Candidate | null => {
    const [hi, wi, ai, dx, dy] = pose;
    const hf = HEIGHT_FACTORS[hi];
    const wf = WIDTH_FACTORS[wi];
    const angle = ANGLES[ai];
    if (hf === undefined || wf === undefined || angle === undefined) return null;
    const key = pose.join(",");
    if (cache.has(key)) return cache.get(key) ?? null;
    const rect = { x: b.x + dx, y: b.y + dy, w: b.w * wf, h: b.h * hf };
    sample(patch, rect, angle, grid);
    const map = normalize(grid);
    const c = map && { map, aspect: rect.w / rect.h, pose };
    cache.set(key, c);
    return c;
  };
  const distance = (t: GlyphTemplate, c: Candidate) => {
    const m = mapOf(t);
    let dot = 0;
    for (let k = 0; k < CELLS; k++) dot += (c.map[k] as number) * (m[k] as number);
    const ratio = Math.log(c.aspect / t.aspect);
    const aspect = Math.max(0, ratio - Math.log(ASPECT_MAX), Math.log(ASPECT_MIN) - ratio);
    return 1 - dot + 0.5 * aspect + colorPenalty(patch.color, t.dark);
  };

  // 粗く探す：幅はそのまま、ずらしなしで、高さと傾きの組み合わせすべて
  const coarse: Candidate[] = [];
  const unitWidth = WIDTH_FACTORS.indexOf(1);
  for (let hi = 0; hi < HEIGHT_FACTORS.length; hi++) {
    for (let ai = 0; ai < ANGLES.length; ai++) {
      const c = candidate([hi, unitWidth, ai, 0, 0]);
      if (c) coarse.push(c);
    }
  }
  const results = templates.map((t) => {
    let best: Candidate | null = null;
    let d = Number.POSITIVE_INFINITY;
    for (const c of coarse) {
      const dc = distance(t, c);
      if (dc < d) {
        d = dc;
        best = c;
      }
    }
    return { t, best, d };
  });
  const coarseBest = Math.min(...results.map((r) => r.d));

  // 近い見本だけ、高さ・幅・傾き・位置を 1 段ずつ動かして、良くならなくなるまで詰める
  let template: GlyphTemplate | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  const perCard = new Map<number, number>();
  for (const r of results) {
    let d = r.d;
    if (r.best && d <= coarseBest + REFINE_MARGIN) {
      let at = r.best.pose;
      for (let improved = true; improved; ) {
        improved = false;
        for (let axis = 0; axis < 5; axis++) {
          for (const step of [-1, 1]) {
            const next = [...at] as Pose;
            next[axis] = (next[axis] as number) + step;
            if (Math.abs(next[3]) > 2 || Math.abs(next[4]) > 2) continue;
            const c = candidate(next);
            if (!c) continue;
            const dc = distance(r.t, c);
            if (dc < d - 1e-6) {
              d = dc;
              at = next;
              improved = true;
            }
          }
        }
      }
    }
    perCard.set(r.t.card, Math.min(perCard.get(r.t.card) ?? Number.POSITIVE_INFINITY, d));
    if (d < bestD) {
      bestD = d;
      template = r.t;
    }
  }
  let second = Number.POSITIVE_INFINITY;
  for (const [card, d] of perCard) if (card !== template?.card) second = Math.min(second, d);
  return { template, distance: bestD, margin: second - bestD };
}
