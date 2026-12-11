import { describe, expect, it } from "vitest";
import { type Card, DEFAULT_RULES, type GameState } from "../game/types";
import { solve } from "./solver";

/** 指定したスロット以外をジョーカー以外のカードで埋めた盤面。 */
function boardExcept(empty: number[]): (Card | null)[] {
  return Array.from({ length: 13 }, (_, slot) => (empty.includes(slot) ? null : slot + 1));
}

function deckOf(cards: Record<number, number>): number[] {
  const deck = new Array<number>(15).fill(0);
  for (const [c, n] of Object.entries(cards)) deck[Number(c)] = n;
  return deck;
}

describe("solve", () => {
  it("最後の 1 スロットは置くのが最善で、読み切る", () => {
    const state: GameState = {
      board: boardExcept([2]),
      players: [
        { hand: [3, 1, 1, 1], score: 10, trades: 4 },
        { hand: [5, 5, 5, 5], score: 8, trades: 4 },
      ],
      turn: 0,
      deck: deckOf({ 7: 2 }),
      fresh: [],
    };
    const result = solve(state, DEFAULT_RULES, { timeLimitMs: 2000 });
    expect(result.exact).toBe(true);
    expect(result.actions[0]?.action).toEqual({ kind: "place", card: 3, slot: 2 });
    expect(result.actions[0]?.value).toBe(10 + 7 - 8);
  });

  it("相手の手番では自分の得点差が最小になる行動を最善とする", () => {
    const state: GameState = {
      board: boardExcept([2, 12]),
      players: [
        { hand: [1, 1, 1, 1], score: 0, trades: 0 },
        { hand: [3, 13, 2, 2], score: 0, trades: 0 },
      ],
      turn: 1,
      deck: deckOf({ 4: 4 }),
      fresh: [],
    };
    // 相手が 3 を置くと 7 点、そのあと自分はパスして相手が K で 2 点 → -9
    // 相手が K を置くと 2 点、そのあと 3 で 4 点 → -6
    const result = solve(state, DEFAULT_RULES, { timeLimitMs: 2000 });
    expect(result.exact).toBe(true);
    expect(result.actions[0]?.action).toEqual({ kind: "place", card: 3, slot: 2 });
    expect(result.actions[0]?.value).toBe(-9);
  });

  it("交換の期待値を手計算どおりに求める", () => {
    // 残りは K のスロットだけ。自分の手札は死に札だけで、相手は K を持っている。
    // 山札は K と死に札が 1 枚ずつ。
    // 交換: 1/2 で K を引いて置く（5-1+2=6）、1/2 で死に札を引いてもう一度交換して K（5-2+2=5）
    //       → 期待値 5.5
    // パス・手札を捨てる: 相手が K を置いて 5-2=3
    const state: GameState = {
      board: boardExcept([12]),
      players: [
        { hand: [1, 2, 3, 4], score: 5, trades: 4 },
        { hand: [13], score: 0, trades: 0 },
      ],
      turn: 0,
      deck: deckOf({ 13: 1, 7: 1 }),
      fresh: [],
    };
    const result = solve(state, DEFAULT_RULES, { timeLimitMs: 2000 });
    expect(result.exact).toBe(true);
    expect(result.actions[0]?.action.kind).toBe("trade");
    expect(result.actions[0]?.value).toBeCloseTo(5.5);
    const discard = result.actions.find((a) => a.action.kind === "discardHand");
    expect(discard?.value).toBeCloseTo(3);
    // 死に札の交換は 1 つにまとめる
    expect(result.actions.filter((a) => a.action.kind === "trade")).toHaveLength(1);
  });

  it("序盤でも時間内に結果を返す", () => {
    const board: (Card | null)[] = new Array(13).fill(null);
    board[6] = 7;
    const state: GameState = {
      board,
      players: [
        { hand: [0, 2, 5, 11], score: 0, trades: 4 },
        { hand: [1, 3, 9, 13], score: 0, trades: 4 },
      ],
      turn: 0,
      deck: deckOf({ 0: 3, 1: 3, 2: 3, 3: 3, 4: 4, 5: 3, 6: 4, 7: 3, 8: 4, 9: 3, 10: 4, 11: 3 }),
      fresh: [],
    };
    const start = performance.now();
    const result = solve(state, DEFAULT_RULES, { timeLimitMs: 500 });
    expect(performance.now() - start).toBeLessThan(1500);
    expect(result.depth).toBeGreaterThanOrEqual(1);
    expect(result.actions.length).toBeGreaterThan(0);
  });
});
