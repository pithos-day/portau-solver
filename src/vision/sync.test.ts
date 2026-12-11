import { describe, expect, it } from "vitest";
import { type Card, JOKER } from "../game/types";
import { type AppState, initialAppState } from "../ui/appState";
import { type SeenState, syncSeen } from "./sync";

function board(cards: Record<number, Card>): (Card | null)[] {
  return Array.from({ length: 13 }, (_, i) => cards[i] ?? null);
}

function start(): AppState {
  const seen: SeenState = {
    board: board({ 6: 7 }),
    hands: [
      [1, 11, 11, 13],
      [2, 5, 12, 1],
    ],
    turn: 0,
  };
  return syncSeen(initialAppState(), seen).app;
}

describe("syncSeen", () => {
  it("対戦開始の画面を読み込む（初期の 1 枚は得点なし）", () => {
    const app = start();
    expect(app.board[6]).toBe("card");
    expect(app.hands).toEqual([
      [1, 11, 11, 13],
      [2, 5, 12, 1],
    ]);
    expect(app.scores).toEqual([0, 0]);
    expect(app.turn).toBe(0);
  });

  it("置いて引いたら、得点して手番を相手に渡す", () => {
    const { app, events } = syncSeen(start(), {
      board: board({ 6: 7, 10: 11 }),
      hands: [
        [1, 11, 13, 4],
        [2, 5, 12, 1],
      ],
      turn: 1,
    });
    expect(app.board[10]).toBe("card");
    expect(app.scores[0]).toBe(2);
    expect(app.hands[0]).toEqual([1, 11, 13, 4]);
    expect(app.turn).toBe(1);
    expect(events[0]).toContain("J を J に置きました");
  });

  it("手札だけが変わって手番が同じなら交換とみなす", () => {
    const base = start();
    base.scores[0] = 2;
    const { app } = syncSeen(base, {
      board: board({ 6: 7 }),
      hands: [
        [1, 11, 13, 9],
        [2, 5, 12, 1],
      ],
      turn: 0,
    });
    expect(app.scores[0]).toBe(1);
    expect(app.trades[0]).toBe(3);
    expect(app.discarded).toEqual([11]);
    expect(app.fresh).toEqual([9]);
  });

  it("盤面のジョーカーに対応するカードが出たら奪ったとみなす", () => {
    let app = start();
    app = syncSeen(app, {
      board: board({ 6: 7, 0: JOKER }),
      hands: [
        [1, 11, 11, 13],
        [2, 5, 12, 1],
      ],
      turn: 0,
    }).app;
    const r = syncSeen(app, {
      board: board({ 6: 7, 0: 1 }),
      hands: [
        [JOKER, 11, 11, 13],
        [2, 5, 12, 1],
      ],
      turn: 1,
    });
    expect(r.app.board[0]).toBe("card");
    expect(r.app.hands[0]).toContain(JOKER);
    expect(r.app.turn).toBe(1);
    expect(r.events[0]).toContain("ジョーカーを奪いました");
  });

  it("盤面が減ったら新しい試合として読み直す", () => {
    let app = start();
    app.board[3] = "card";
    app.scores = [10, 8];
    app = syncSeen(app, { board: board({ 2: 3 }), hands: [[4], [5]], turn: 1 }).app;
    expect(app.scores).toEqual([0, 0]);
    expect(app.board.filter((s) => s !== "empty")).toHaveLength(1);
    expect(app.turn).toBe(1);
  });
});
