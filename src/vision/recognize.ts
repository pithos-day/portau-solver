import { type Frame, findCardBlobs, type Rect } from "./detect.ts";
import { extractGlyph, type GlyphPatch, type GlyphTemplate, matchGlyph } from "./glyph.ts";

export type { GlyphPatch, GlyphTemplate } from "./glyph.ts";

/** カード（0 = ジョーカー、1〜13 = A〜K）。game/types.ts と同じ表し方。 */
type Card = number;
type PlayerId = 0 | 1;

/**
 * 画面の配置（1920×1080 のときの座標を幅・高さで割った値）。
 * Warframe のポルタウの画面（日本語、16:9）に合わせてある。
 */
const LAYOUT = {
  /** これより上は相手の手札。 */
  opponentMaxY: 0.36,
  /** これより下は自分の手札。間は盤面。 */
  boardMaxY: 0.62,
  /** スロット A の中心の x と、スロットの間隔。 */
  slotX0: 165 / 1920,
  slotStep: 132.5 / 1920,
  /** 手札の 1 枚の幅 / 高さ（重なった手札を枚数に分けるのに使う）。 */
  myCardRatio: 0.7,
  opponentCardRatio: 1.05,
  /** 「プレイ中 / 待機中」の表示の中心。 */
  labels: [
    { x: 168 / 1920, y: 955 / 1080 },
    { x: 168 / 1920, y: 340 / 1080 },
  ],
  labelW: 240 / 1920,
  labelH: 44 / 1080,
};

/** 見本との距離がこれより大きければ「分からない」とする。 */
const MATCH_THRESHOLD = 0.42;
/**
 * 距離がこれより大きいときは、2 番目に近いランクとの差が MIN_MARGIN 以上なければ「分からない」とする。
 * 見本は公式画像から作っていて画面の写りとは少し違うので、似た形（Q と 2、K と 10 など）を
 * 取り違えるより、聞いて覚えるほうを選ぶ。
 */
const CONFIDENT_DISTANCE = 0.2;
const MIN_MARGIN = 0.06;

export interface CardReading {
  rect: Rect;
  /** 隅の文字の位置。見つからなければ null。 */
  glyphBox: Rect | null;
  /** 隅の文字のまわりの切り出し（「覚える」で見本にする）。文字が見つからなければ null。 */
  patch: GlyphPatch | null;
  /** 認識したカード。分からなければ null。 */
  card: Card | null;
  distance: number;
  /** 2 番目に近いランクの見本との距離の差。小さいほど紛らわしい。 */
  margin: number;
}

export interface Observation {
  /** スロットごとの読み取り結果（空きは null）。 */
  board: (CardReading | null)[];
  /** [自分, 相手] の手札（左から順）。 */
  hands: [CardReading[], CardReading[]];
  /** 「プレイ中」と表示されている側。分からなければ null。 */
  turn: PlayerId | null;
}

export function classify(
  patch: GlyphPatch | null,
  templates: readonly GlyphTemplate[],
): { card: Card | null; distance: number; margin: number } {
  if (!patch) return { card: null, distance: Number.POSITIVE_INFINITY, margin: 0 };
  const { template, distance, margin } = matchGlyph(patch, templates);
  const ok =
    template !== null &&
    distance <= MATCH_THRESHOLD &&
    (distance <= CONFIDENT_DISTANCE || margin >= MIN_MARGIN);
  return { card: ok ? template.card : null, distance, margin };
}

function read(frame: Frame, rect: Rect, templates: readonly GlyphTemplate[]): CardReading {
  const g = extractGlyph(frame, rect);
  const { card, distance, margin } = classify(g?.patch ?? null, templates);
  return { rect, glyphBox: g?.box ?? null, patch: g?.patch ?? null, card, distance, margin };
}

/** 重なって 1 つの塊になった手札を、1 枚の縦横比から枚数を見積もって等分する。 */
function splitHand(blob: Rect, ratio: number): Rect[] {
  const n = Math.max(1, Math.round(blob.w / (blob.h * ratio)));
  return Array.from({ length: n }, (_, k) => ({
    x: blob.x + (blob.w / n) * k,
    y: blob.y,
    w: blob.w / n,
    h: blob.h,
  }));
}

/** 「プレイ中」「待機中」の白い文字の横幅。プレイ中のほうが 1 文字長い。 */
function labelWidth(frame: Frame, cx: number, cy: number, w: number, h: number): number {
  const x0 = Math.max(0, Math.round(cx - w / 2));
  const x1 = Math.min(frame.width - 1, Math.round(cx + w / 2));
  const y0 = Math.max(0, Math.round(cy - h / 2));
  const y1 = Math.min(frame.height - 1, Math.round(cy + h / 2));
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (let x = x0; x <= x1; x++) {
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      const i = (y * frame.width + x) * 4;
      const r = frame.data[i] ?? 0;
      const g = frame.data[i + 1] ?? 0;
      const b = frame.data[i + 2] ?? 0;
      if (Math.min(r, g, b) > 200) n++;
    }
    if (n >= 2) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }
  return maxX >= minX ? maxX - minX + 1 : 0;
}

function detectTurn(frame: Frame): PlayerId | null {
  const widths = LAYOUT.labels.map((p) =>
    labelWidth(
      frame,
      p.x * frame.width,
      p.y * frame.height,
      LAYOUT.labelW * frame.width,
      LAYOUT.labelH * frame.height,
    ),
  );
  const [mine = 0, theirs = 0] = widths;
  if (mine === 0 || theirs === 0) return null;
  if (mine > theirs * 1.15) return 0;
  if (theirs > mine * 1.15) return 1;
  return null;
}

export function recognize(frame: Frame, templates: readonly GlyphTemplate[]): Observation {
  const board: (CardReading | null)[] = new Array(13).fill(null);
  const mine: CardReading[] = [];
  const theirs: CardReading[] = [];
  const blobs = findCardBlobs(frame).sort((a, b) => a.x - b.x);
  for (const blob of blobs) {
    const cy = (blob.y + Math.min(blob.h, blob.w * 1.5) / 2) / frame.height;
    if (cy < LAYOUT.opponentMaxY) {
      for (const r of splitHand(blob, LAYOUT.opponentCardRatio))
        theirs.push(read(frame, r, templates));
    } else if (cy > LAYOUT.boardMaxY) {
      for (const r of splitHand(blob, LAYOUT.myCardRatio)) mine.push(read(frame, r, templates));
    } else {
      const cx = (blob.x + blob.w / 2) / frame.width;
      const slot = Math.round((cx - LAYOUT.slotX0) / LAYOUT.slotStep);
      if (slot >= 0 && slot < 13) board[slot] = read(frame, blob, templates);
    }
  }
  return { board, hands: [mine, theirs], turn: detectTurn(frame) };
}
