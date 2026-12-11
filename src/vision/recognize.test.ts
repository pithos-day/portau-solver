import { readdirSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import templates from "./defaultTemplates.json";
import { type GlyphTemplate, templateFromPatch } from "./glyph";
import { type Observation, recognize } from "./recognize";

interface Expected {
  board: Record<string, number>;
  hands: [number[], number[]];
  turn: 0 | 1 | null;
}

// test/fixtures/ の画像（画面の読み取りパネルの「この画面を fixture に保存」で増やせる）をすべて読む。
// 見本は公式のカード画像だけから作っているので、どの fixture も見本作りには使っていない
const fixtures = readdirSync("test/fixtures")
  .filter((f) => f.endsWith(".png"))
  .map((f) => f.replace(/\.png$/, ""))
  .sort()
  .map((name) => ({
    name,
    frame: PNG.sync.read(readFileSync(`test/fixtures/${name}.png`)),
    expected: JSON.parse(readFileSync(`test/fixtures/${name}.json`, "utf8")) as Expected,
  }));
const official = templates as GlyphTemplate[];

/** 読み取り結果と正解を、カード 1 枚ずつの組にする。 */
function pairs(obs: Observation, expected: Expected) {
  const out: { where: string; read: number | null; want: number | null }[] = [];
  obs.board.forEach((r, slot) => {
    out.push({
      where: `盤面 ${slot}`,
      read: r?.card ?? null,
      want: expected.board[String(slot)] ?? null,
    });
  });
  for (const id of [0, 1] as const) {
    obs.hands[id].forEach((r, i) => {
      out.push({ where: `手札 ${id}-${i}`, read: r.card, want: expected.hands[id][i] ?? null });
    });
  }
  return out;
}

describe("recognize（公式画像の見本だけ）", () => {
  const results = fixtures.map((f) => ({ ...f, obs: recognize(f.frame, official) }));

  it.each(results)(
    "$name: カードの位置・枚数・手番を読み取り、読めたカードは取り違えない",
    ({ obs, expected }) => {
      // 置かれている場所と手札の枚数
      expect(obs.board.map((r) => r !== null)).toEqual(
        Array.from({ length: 13 }, (_, i) => expected.board[String(i)] !== undefined),
      );
      expect(obs.hands.map((h) => h.length)).toEqual(expected.hands.map((h) => h.length));
      expect(obs.turn).toBe(expected.turn);
      // 分からないカードは「分からない」のままでよい（画面で覚えさせる）が、別のカードと読んではいけない
      const wrong = pairs(obs, expected).filter((p) => p.read !== null && p.read !== p.want);
      expect(wrong).toEqual([]);
    },
  );

  it("全体の 9 割以上のカードを読める", () => {
    const all = results
      .flatMap(({ obs, expected }) => pairs(obs, expected))
      .filter((p) => p.want !== null);
    const read = all.filter((p) => p.read === p.want).length;
    expect(read / all.length).toBeGreaterThanOrEqual(0.9);
  });
});

/**
 * 画面共有で写る画面をまねる。色を 2 割抜き（HDR の色あせなど）、色だけ 2×2 画素ごとに間引く
 * （映像の 4:2:0）。どちらも細い線の色をくすませる。
 */
function likeScreenShare(frame: PNG): PNG {
  const { width: w, height: h, data: src } = frame;
  const out = new PNG({ width: w, height: h });
  const luma = new Float32Array(w * h);
  const cb = new Float32Array(w * h);
  const cr = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [0, 1, 2].map((c) => src[i * 4 + c] as number) as [number, number, number];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = y;
    cb[i] = ((b - y) / 1.8556) * 0.8;
    cr[i] = ((r - y) / 1.5748) * 0.8;
  }
  for (let y0 = 0; y0 < h; y0 += 2) {
    for (let x0 = 0; x0 < w; x0 += 2) {
      const block = [0, 1, w, w + 1].map((o) => y0 * w + x0 + o).filter((i) => i < w * h);
      const u = block.reduce((s, i) => s + (cb[i] as number), 0) / block.length;
      const v = block.reduce((s, i) => s + (cr[i] as number), 0) / block.length;
      for (const i of block) {
        const y = luma[i] as number;
        const r = y + 1.5748 * v;
        const b = y + 1.8556 * u;
        const g = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
        out.data[i * 4] = r;
        out.data[i * 4 + 1] = g;
        out.data[i * 4 + 2] = b;
        out.data[i * 4 + 3] = 255;
      }
    }
  }
  return out;
}

describe("recognize（画面共有のように色がくすんだ画面）", () => {
  const results = fixtures.map((f) => ({
    ...f,
    obs: recognize(likeScreenShare(f.frame), official),
  }));

  // 青緑の 2 や 4 をジョーカーと読んでいた（色を黒か色付きかの 2 値で決めていたため）
  it.each(results)("$name: 読めたカードは取り違えない", ({ obs, expected }) => {
    const wrong = pairs(obs, expected).filter((p) => p.read !== null && p.read !== p.want);
    expect(wrong).toEqual([]);
  });

  it("全体の 8 割以上のカードを読める", () => {
    const all = results
      .flatMap(({ obs, expected }) => pairs(obs, expected))
      .filter((p) => p.want !== null);
    const read = all.filter((p) => p.read === p.want).length;
    expect(read / all.length).toBeGreaterThanOrEqual(0.8);
  });
});

describe("recognize（画面で覚えた見本を足す）", () => {
  /** fixture の中で読めなかったカードを、正解のランクで覚えさせた見本。 */
  const learnedFrom = (f: (typeof fixtures)[number]): GlyphTemplate[] => {
    const obs = recognize(f.frame, official);
    const out: GlyphTemplate[] = [];
    obs.board.forEach((r, slot) => {
      const want = f.expected.board[String(slot)];
      const t =
        r?.card === null && r.patch && want !== undefined && templateFromPatch(want, r.patch);
      if (t) out.push(t);
    });
    for (const id of [0, 1] as const) {
      obs.hands[id].forEach((r, i) => {
        const want = f.expected.hands[id][i];
        const t =
          r.card === null && r.patch && want !== undefined && templateFromPatch(want, r.patch);
        if (t) out.push(t);
      });
    }
    return out;
  };

  // ほかの fixture で覚えたものだけを使う（同じ画面で覚えたものは使わない）
  it.each(fixtures)("$name: ほかの画面で覚えたランクはすべて読める", (f) => {
    const learned = fixtures.filter((o) => o !== f).flatMap(learnedFrom);
    const obs = recognize(f.frame, [...official, ...learned]);
    const known = new Set(learned.map((t) => t.card));
    for (const p of pairs(obs, f.expected)) {
      if (p.read === null && p.want !== null && !known.has(p.want)) continue;
      expect(p, p.where).toEqual({ ...p, read: p.want });
    }
  });
});

describe("recognize（見本なし）", () => {
  it("見本がなければカードは分からないままにする", () => {
    const frame = PNG.sync.read(readFileSync("test/fixtures/ja-start.png"));
    const obs = recognize(frame, []);
    expect(obs.hands[0]).toHaveLength(4);
    expect(obs.hands[0].every((r) => r.card === null && r.patch !== null)).toBe(true);
  });
});
