import { readdirSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import templates from "./defaultTemplates.json";
import { type GlyphTemplate, recognize } from "./recognize";

describe("recognize", () => {
  // test/fixtures/ の画像（画面の読み取りパネルの「この画面を fixture に保存」で増やせる）をすべて読む
  const fixtures = readdirSync("test/fixtures")
    .filter((f) => f.endsWith(".png"))
    .map((f) => f.replace(/\.png$/, ""));
  it.each(fixtures)("%s から盤面・両者の手札・手番を読み取る", (name) => {
    const frame = PNG.sync.read(readFileSync(`test/fixtures/${name}.png`));
    const obs = recognize(frame, templates as GlyphTemplate[]);
    const expected = JSON.parse(readFileSync(`test/fixtures/${name}.json`, "utf8"));
    const board = obs.board.map((r) => (r ? r.card : null));
    expect(board).toEqual(Array.from({ length: 13 }, (_, i) => expected.board[String(i)] ?? null));
    expect(obs.hands.map((h) => h.map((r) => r.card))).toEqual(expected.hands);
    expect(obs.turn).toBe(expected.turn);
  });

  it("見本がなければカードは分からないままにする", () => {
    const frame = PNG.sync.read(readFileSync("test/fixtures/ja-start.png"));
    const obs = recognize(frame, []);
    expect(obs.hands[0]).toHaveLength(4);
    expect(obs.hands[0].every((r) => r.card === null && r.feature !== null)).toBe(true);
  });
});
