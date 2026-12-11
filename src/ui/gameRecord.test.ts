import { describe, expect, it } from "vitest";
import { JOKER } from "../game/types";
import type { SolveResult } from "../solver/solver";
import { type AppState, applyToApp, initialAppState } from "./appState";
import { diffSteps, GameRecorder } from "./gameRecord";

function base(): AppState {
  const app = initialAppState();
  app.board[6] = "card";
  app.hands = [
    [3, 9, 9, 9],
    [2, 4, 6, JOKER],
  ];
  return app;
}

describe("diffSteps", () => {
  it("置いて引いたら place と draw になる", () => {
    const prev = base();
    const next = applyToApp(prev, { kind: "place", card: 9, slot: 8 });
    next.hands[0].push(5);
    expect(diffSteps(prev, next)).toEqual([
      { player: 0, kind: "place", card: 9, slot: 8, points: 2 },
      { player: 0, kind: "draw", card: 5, points: 0 },
    ]);
  });

  it("交換と手札の捨て直しを見分ける", () => {
    const prev = base();
    prev.scores[0] = 3;
    expect(diffSteps(prev, applyToApp(prev, { kind: "trade", card: 3 }))).toEqual([
      { player: 0, kind: "trade", card: 3, points: -1 },
    ]);
    expect(diffSteps(prev, applyToApp(prev, { kind: "discardHand" }))).toEqual([
      { player: 0, kind: "discardHand", points: 0 },
    ]);
  });
});

describe("GameRecorder", () => {
  it("推奨手と比べて損失を記録し、盤面が埋まったら結果をまとめる", () => {
    const prev = initialAppState();
    for (let i = 0; i < 13; i++) if (i !== 2 && i !== 8) prev.board[i] = "card";
    prev.hands = [
      [3, 9, 1, 1],
      [9, 1, 1, 1],
    ];
    const advice: SolveResult = {
      actions: [
        { action: { kind: "place", card: 3, slot: 2 }, value: 5 },
        { action: { kind: "place", card: 9, slot: 8 }, value: 1 },
      ],
      depth: 2,
      exact: true,
      nodes: 1,
      elapsedMs: 1,
    };
    const rec = new GameRecorder(null);
    const mid = applyToApp(prev, { kind: "place", card: 9, slot: 8 });
    expect(rec.onChange(prev, mid, advice)).toBeNull();
    const move = rec.current?.moves[0];
    expect(move?.recommended?.action).toEqual({ kind: "place", card: 3, slot: 2 });
    expect(move?.loss).toBe(4);

    mid.hands[1] = [3, 1, 1, 1];
    const end = applyToApp(
      { ...mid, turn: 0, hands: [mid.hands[0], mid.hands[0]] },
      { kind: "place", card: 3, slot: 2 },
    );
    const done = rec.onChange(mid, end, null);
    expect(done?.result?.scores).toEqual(end.scores);
    expect(done?.result?.recommended).toEqual([1, 0]);
    expect(done?.result?.totalLoss).toEqual([4, 0]);
  });
});
