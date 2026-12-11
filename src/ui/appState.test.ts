import { describe, expect, it } from "vitest";
import { JOKER } from "../game/types";
import {
  type AppState,
  type DragSource,
  type DropTarget,
  initialAppState,
  moveCard,
  toGameState,
} from "./appState";

function must(app: AppState, from: DragSource, to: DropTarget): AppState {
  const r = moveCard(app, from, to);
  if (!r.ok) throw new Error(r.error);
  return r.app;
}

function setup(): AppState {
  let app = initialAppState();
  app = must(app, { type: "deck", card: 1 }, { type: "slot", slot: 0 });
  app = must(app, { type: "deck", card: 5 }, { type: "slot", slot: 4 });
  for (const c of [3, 9, 9, 9])
    app = must(app, { type: "deck", card: c }, { type: "hand", player: 0 });
  for (const c of [2, 4, 6, JOKER])
    app = must(app, { type: "deck", card: c }, { type: "hand", player: 1 });
  return app;
}

describe("moveCard", () => {
  it("山札から盤面への初期配置は得点にならず、対応するスロットにしか置けない", () => {
    const app = setup();
    expect(app.board[0]).toBe("card");
    expect(app.scores).toEqual([0, 0]);
    expect(moveCard(app, { type: "deck", card: 7 }, { type: "slot", slot: 2 }).ok).toBe(false);
    expect(toGameState(app).state.deck[9]).toBe(1);
  });

  it("手札は 4 枚まで", () => {
    const r = moveCard(setup(), { type: "deck", card: 7 }, { type: "hand", player: 0 });
    expect(r.ok).toBe(false);
  });

  it("手札を盤面に出すと得点して手番が移る", () => {
    const app = must(setup(), { type: "hand", player: 0, card: 3 }, { type: "slot", slot: 2 });
    expect(app.scores[0]).toBe(7);
    expect(app.board[2]).toBe("card");
    expect(app.hands[0]).toEqual([9, 9, 9]);
    expect(app.turn).toBe(1);
  });

  it("手番でないプレイヤーや置けないスロットには出せない", () => {
    const app = setup();
    expect(moveCard(app, { type: "hand", player: 1, card: 2 }, { type: "slot", slot: 1 }).ok).toBe(
      false,
    );
    expect(moveCard(app, { type: "hand", player: 0, card: 9 }, { type: "slot", slot: 2 }).ok).toBe(
      false,
    );
  });

  it("交換は捨て札に入り、次に引いたカードは交換できない", () => {
    let app = setup();
    app.scores[0] = 3;
    app = must(app, { type: "hand", player: 0, card: 9 }, { type: "discard" });
    expect(app.scores[0]).toBe(2);
    expect(app.trades[0]).toBe(3);
    expect(app.discarded).toEqual([9]);
    app = must(app, { type: "deck", card: 7 }, { type: "hand", player: 0 });
    expect(app.fresh).toEqual([7]);
    expect(moveCard(app, { type: "hand", player: 0, card: 7 }, { type: "discard" }).ok).toBe(false);
    // 捨て札は山札の残りから除かれる（9 は 4 枚中 手札 2 + 捨て札 1）
    expect(toGameState(app).state.deck[9]).toBe(1);
  });

  it("得点が足りなければ交換できない", () => {
    const r = moveCard(setup(), { type: "hand", player: 0, card: 9 }, { type: "discard" });
    expect(r).toEqual({ ok: false, error: "交換には 1 点必要です" });
  });

  it("盤面や手札のカードを山札に戻して入力を直せる", () => {
    let app = setup();
    app = must(app, { type: "slot", slot: 4 }, { type: "deck" });
    expect(app.board[4]).toBe("empty");
    app = must(app, { type: "hand", player: 1, card: JOKER }, { type: "deck" });
    expect(app.hands[1]).toEqual([2, 4, 6]);
  });

  it("盤面のジョーカーに対応するカードを出すと奪える", () => {
    let app = initialAppState();
    app = must(app, { type: "deck", card: JOKER }, { type: "slot", slot: 1 });
    app = must(app, { type: "deck", card: 2 }, { type: "hand", player: 0 });
    app = must(app, { type: "hand", player: 0, card: 2 }, { type: "slot", slot: 1 });
    expect(app.board[1]).toBe("card");
    expect(app.hands[0]).toEqual([JOKER]);
    expect(app.turn).toBe(1);
  });
});
