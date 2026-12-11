/**
 * 公式のカード画像（assets/cards/<スート>-<ランク>.png）から、カード認識の見本
 * src/vision/defaultTemplates.json を作る。画像は先に pnpm cards で取ってくる。
 *   pnpm templates
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import type { Frame } from "../src/vision/detect.ts";
import { extractGlyph, type GlyphTemplate, templateFromPatch } from "../src/vision/glyph.ts";
import { CARD_DIR, RANKS, SUITS } from "./cards.ts";

/** 透過部分（角の丸み）を塗る色。ゲームの背景に近い暗い色にしておく。 */
const BACKGROUND = [30, 40, 60];

function toFrame(png: PNG): Frame {
  const data = new Uint8Array(png.width * png.height * 4);
  for (let i = 0; i < png.width * png.height; i++) {
    const a = (png.data[i * 4 + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c++) {
      data[i * 4 + c] = Math.round((png.data[i * 4 + c] ?? 0) * a + (BACKGROUND[c] ?? 0) * (1 - a));
    }
    data[i * 4 + 3] = 255;
  }
  return { width: png.width, height: png.height, data };
}

const files = new Set(readdirSync(CARD_DIR));
const templates: GlyphTemplate[] = [];
for (const [rank, card] of Object.entries(RANKS)) {
  // 文字の形はスートによらず同じ（色だけが違う）なので、4 枚を平均して 1 つの見本にする
  const perSuit: GlyphTemplate[] = [];
  for (const suit of SUITS) {
    const name = `${suit}-${rank}.png`;
    if (!files.has(name))
      throw new Error(`${CARD_DIR}/${name} がありません（pnpm cards で取ってくる）`);
    const frame = toFrame(PNG.sync.read(readFileSync(`${CARD_DIR}/${name}`)));
    const glyph = extractGlyph(frame, { x: 0, y: 0, w: frame.width, h: frame.height });
    const t = glyph && templateFromPatch(card, glyph.patch);
    if (!t) throw new Error(`${name}: 隅の文字が見つからない`);
    perSuit.push(t);
  }
  const mean = (f: (t: GlyphTemplate) => number) =>
    perSuit.reduce((s, t) => s + f(t), 0) / perSuit.length;
  const map = perSuit[0]?.map.map((_, k) => mean((t) => t.map[k] ?? 0)) ?? [];
  const norm = Math.hypot(...map);
  templates.push({
    card,
    map: map.map((v) => Math.round((v / norm) * 10000) / 10000),
    aspect: Math.round(mean((t) => t.aspect) * 1000) / 1000,
    dark: perSuit.every((t) => t.dark),
  });
}
writeFileSync("src/vision/defaultTemplates.json", `${JSON.stringify(templates)}\n`);
console.log(`${templates.length} 個の見本を書き出しました`);
