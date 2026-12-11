import { describe, expect, it } from "vitest";
import {
  applyAction,
  deckTotal,
  drawOutcomes,
  legalActions,
  placementPoints,
  unseenDeck,
} from "./rules";
import { type Card, DEFAULT_RULES, type GameState, JOKER } from "./types";

function boardWith(cards: Record<number, Card>): (Card | null)[] {
  const board: (Card | null)[] = new Array(13).fill(null);
  for (const [slot, card] of Object.entries(cards)) board[Number(slot)] = card;
  return board;
}

function makeState(partial: Partial<GameState> & { board: (Card | null)[] }): GameState {
  const hands: Card[][] = [partial.players?.[0].hand ?? [], partial.players?.[1].hand ?? []];
  return {
    players: [
      { hand: [], score: 0, trades: 4 },
      { hand: [], score: 0, trades: 4 },
    ],
    turn: 0,
    deck: unseenDeck(partial.board, hands).deck,
    fresh: [],
    ...partial,
  };
}

describe("placementPoints", () => {
  // 公式ルールページの例: A・5・8 に置かれた盤面
  const board = boardWith({ 0: 1, 4: 5, 7: 8 });

  it("3 のスロットは等距離で挟まれて 7 点", () => {
    expect(placementPoints(board, 2)).toBe(7);
  });

  it("2・4・6・7 のスロットは不等距離で挟まれて 4 点", () => {
    for (const slot of [1, 3, 5, 6]) expect(placementPoints(board, slot)).toBe(4);
  });

  it("9〜K のスロットは挟まれていないので 2 点", () => {
    for (const slot of [8, 9, 10, 11, 12]) expect(placementPoints(board, slot)).toBe(2);
  });

  it("盤面のジョーカーもカードとして数える", () => {
    expect(placementPoints(boardWith({ 0: JOKER, 2: 3 }), 1)).toBe(7);
  });
});

describe("drawOutcomes", () => {
  it("確率の合計が 1 になり、組み合わせごとにまとまる", () => {
    const deck = [1, 2, 0, 3];
    const outcomes = drawOutcomes(deck, 2);
    const total = outcomes.reduce((s, o) => s + o.p, 0);
    expect(total).toBeCloseTo(1);
    // {0,1} {0,3} {1,1} {1,3} {3,3}
    expect(outcomes).toHaveLength(5);
    const p11 = outcomes.find((o) => o.cards.join() === "1,1")?.p;
    expect(p11).toBeCloseTo((2 / 6) * (1 / 5));
  });

  it("山札が足りなければ引ける分だけ引く", () => {
    const outcomes = drawOutcomes([0, 1], 3);
    expect(outcomes).toEqual([{ p: 1, cards: [1], deck: [0, 0] }]);
  });
});

describe("legalActions", () => {
  it("対応するスロットとジョーカーの置き場所、交換を列挙する", () => {
    const state = makeState({
      board: boardWith({ 0: 1, 4: 5 }),
      players: [
        { hand: [2, 5, JOKER, 2], score: 3, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    const actions = legalActions(state, DEFAULT_RULES);
    const places = actions.filter((a) => a.kind === "place");
    // 2 は 1 通り、5 は埋まっていて置けない、ジョーカーは空き 11 スロット
    expect(places).toHaveLength(1 + 11);
    expect(
      actions.filter((a) => a.kind === "trade").map((a) => a.kind === "trade" && a.card),
    ).toEqual([JOKER, 2, 5]);
    expect(actions.some((a) => a.kind === "pass" || a.kind === "discardHand")).toBe(false);
  });

  it("得点が 0 なら交換できない（設定で許可できる）", () => {
    const state = makeState({
      board: boardWith({ 0: 1 }),
      players: [
        { hand: [2], score: 0, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    expect(legalActions(state, DEFAULT_RULES).some((a) => a.kind === "trade")).toBe(false);
    expect(
      legalActions(state, { ...DEFAULT_RULES, allowTradeWithoutPoints: true }).some(
        (a) => a.kind === "trade",
      ),
    ).toBe(true);
  });

  it("このターンに引いたカードは交換できない", () => {
    const state = makeState({
      board: boardWith({ 0: 1 }),
      players: [
        { hand: [2, 3], score: 5, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
      fresh: [3],
    });
    const trades = legalActions(state, DEFAULT_RULES).filter((a) => a.kind === "trade");
    expect(trades).toEqual([{ kind: "trade", card: 2 }]);
  });

  it("置けるカードがなければ手札を捨てるかパスでき、ジョーカーを奪える", () => {
    const state = makeState({
      board: boardWith({ 0: 1, 1: JOKER }),
      players: [
        { hand: [1, 2], score: 0, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    const kinds = legalActions(state, DEFAULT_RULES).map((a) => a.kind);
    expect(kinds).toEqual(["steal", "discardHand"]);
    const withPass = legalActions(state, { ...DEFAULT_RULES, allowPassWithoutDiscard: true });
    expect(withPass.map((a) => a.kind)).toEqual(["steal", "discardHand", "pass"]);
  });
});

describe("applyAction", () => {
  it("置いて得点し、手札を 4 枚まで引き直して手番を渡す", () => {
    const state = makeState({
      board: boardWith({ 0: 1, 4: 5 }),
      players: [
        { hand: [3, 9, 9, 9], score: 0, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    const outcomes = applyAction(state, { kind: "place", card: 3, slot: 2 }, DEFAULT_RULES);
    expect(outcomes.reduce((s, o) => s + o.p, 0)).toBeCloseTo(1);
    for (const o of outcomes) {
      expect(o.state.players[0].score).toBe(7);
      expect(o.state.players[0].hand).toHaveLength(4);
      expect(o.state.turn).toBe(1);
      expect(deckTotal(o.state.deck)).toBe(deckTotal(state.deck) - 1);
    }
  });

  it("交換は 1 点と交換回数を消費し、引いたカードを fresh にする", () => {
    const state = makeState({
      board: boardWith({ 0: 1 }),
      players: [
        { hand: [1, 2], score: 2, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    const [o] = applyAction(state, { kind: "trade", card: 1 }, DEFAULT_RULES);
    expect(o?.state.players[0].score).toBe(1);
    expect(o?.state.players[0].trades).toBe(3);
    expect(o?.state.turn).toBe(0);
    expect(o?.state.fresh).toEqual(o?.drawn);
  });

  it("ジョーカーを奪うと得点なしで手札に入り、既定ではターンが終わる", () => {
    const state = makeState({
      board: boardWith({ 0: 1, 1: JOKER }),
      players: [
        { hand: [2, 7, 7, 7], score: 0, trades: 4 },
        { hand: [], score: 0, trades: 4 },
      ],
    });
    const outcomes = applyAction(state, { kind: "steal", card: 2, slot: 1 }, DEFAULT_RULES);
    expect(outcomes).toHaveLength(1);
    const next = outcomes[0]?.state;
    expect(next?.board[1]).toBe(2);
    expect(next?.players[0].hand).toContain(JOKER);
    expect(next?.players[0].score).toBe(0);
    expect(next?.turn).toBe(1);

    const cont = applyAction(
      state,
      { kind: "steal", card: 2, slot: 1 },
      {
        ...DEFAULT_RULES,
        stealEndsTurn: false,
      },
    );
    expect(cont[0]?.state.turn).toBe(0);
  });
});

describe("unseenDeck", () => {
  it("56 枚から見えているカードを引く", () => {
    const { deck, overused } = unseenDeck(boardWith({ 0: 1, 3: JOKER }), [
      [1, 2],
      [1, 1],
    ]);
    expect(deckTotal(deck)).toBe(56 - 6);
    expect(deck[1]).toBe(0);
    expect(deck[JOKER]).toBe(3);
    expect(overused).toEqual([]);
    expect(unseenDeck(boardWith({}), [[1, 1, 1, 1, 1]]).overused).toEqual([1]);
  });
});
