/**
 * ラベル付きのスクリーンショット（test/fixtures/*.png と同名の .json）から、
 * カード認識の初期の見本 src/vision/defaultTemplates.json を作る。
 *   node scripts/build-templates.ts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { type GlyphTemplate, recognize } from "../src/vision/recognize.ts";

interface Labels {
  board: Record<string, number>;
  hands: [number[], number[]];
}

const dir = "test/fixtures";
const templates: GlyphTemplate[] = [];
for (const name of readdirSync(dir)
  .filter((f) => f.endsWith(".png"))
  .sort()) {
  const labels = JSON.parse(
    readFileSync(`${dir}/${name.replace(/\.png$/, ".json")}`, "utf8"),
  ) as Labels;
  const obs = recognize(PNG.sync.read(readFileSync(`${dir}/${name}`)), []);
  const add = (
    feature: GlyphTemplate["feature"] | null | undefined,
    card: number | undefined,
    where: string,
  ) => {
    if (card === undefined) throw new Error(`${name}: ${where} にラベルがない`);
    if (!feature) throw new Error(`${name}: ${where} の文字が見つからない`);
    const round = (v: number) => Math.round(v * 1000) / 1000;
    templates.push({
      card,
      feature: {
        grid: feature.grid.map(round),
        aspect: round(feature.aspect),
        color: feature.color.map(round) as [number, number, number],
      },
    });
  };
  obs.board.forEach((r, slot) => {
    if (r) add(r.feature, labels.board[String(slot)], `盤面 ${slot}`);
  });
  for (const id of [0, 1] as const) {
    const hand = obs.hands[id];
    if (hand.length !== labels.hands[id].length) {
      throw new Error(`${name}: 手札 ${id} の枚数が違う（${hand.length} 枚を検出）`);
    }
    hand.forEach((r, i) => {
      add(r.feature, labels.hands[id][i], `手札 ${id}-${i}`);
    });
  }
}
writeFileSync("src/vision/defaultTemplates.json", `${JSON.stringify(templates)}\n`);
console.log(`${templates.length} 個の見本を書き出しました`);
