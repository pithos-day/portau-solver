import { placementPoints, unseenDeck } from "../game/rules";
import {
  type Action,
  type Card,
  DEFAULT_RULES,
  type GameState,
  JOKER,
  type PlayerId,
  type Rules,
  SLOT_COUNT,
} from "../game/types";

export type SlotInput = "empty" | "card" | "joker";

/** 画面で入力する盤面の情報。 */
export interface AppState {
  board: SlotInput[];
  hands: [Card[], Card[]];
  /** 手番のプレイヤーがこのターンに交換で引いたカード（交換できない）。 */
  fresh: Card[];
  scores: [number, number];
  trades: [number, number];
  turn: PlayerId;
  /** 既に捨てられたと分かっているカード（山札から除く）。 */
  discarded: Card[];
  rules: Rules;
  timeLimitMs: number;
}

export function initialAppState(): AppState {
  return {
    board: new Array<SlotInput>(SLOT_COUNT).fill("empty"),
    hands: [[], []],
    fresh: [],
    scores: [0, 0],
    trades: [4, 4],
    turn: 0,
    discarded: [],
    rules: { ...DEFAULT_RULES },
    timeLimitMs: 2000,
  };
}

export function boardCards(app: AppState): (Card | null)[] {
  return app.board.map((s, slot) => (s === "empty" ? null : s === "joker" ? JOKER : slot + 1));
}

export interface Conversion {
  state: GameState;
  /** 56 枚の内訳を超えて入力されたカード。 */
  overused: Card[];
}

export function toGameState(app: AppState): Conversion {
  const board = boardCards(app);
  const { deck, overused } = unseenDeck(board, app.hands, app.discarded);
  const hand = app.hands[app.turn];
  const fresh = app.fresh.filter((c, i) => {
    const before = app.fresh.slice(0, i).filter((x) => x === c).length;
    return hand.filter((x) => x === c).length > before;
  });
  return {
    state: {
      board,
      players: [
        { hand: [...app.hands[0]], score: app.scores[0], trades: app.trades[0] },
        { hand: [...app.hands[1]], score: app.scores[1], trades: app.trades[1] },
      ],
      turn: app.turn,
      deck,
      fresh,
    },
    overused,
  };
}

function removeOne(cards: Card[], card: Card): Card[] {
  const i = cards.indexOf(card);
  return i < 0 ? cards : [...cards.slice(0, i), ...cards.slice(i + 1)];
}

function endTurn(app: AppState): void {
  app.turn = (1 - app.turn) as PlayerId;
  app.fresh = [];
}

/**
 * 推奨された行動を入力中の盤面に反映する。ドローは分からないので、
 * 引いたカードはユーザーが手札に追加する。
 */
export function applyToApp(prev: AppState, action: Action): AppState {
  const app: AppState = structuredClone(prev);
  const me = app.turn;
  switch (action.kind) {
    case "place":
      app.scores[me] += placementPoints(boardCards(app), action.slot);
      app.hands[me] = removeOne(app.hands[me], action.card);
      app.board[action.slot] = action.card === JOKER ? "joker" : "card";
      endTurn(app);
      break;
    case "steal":
      app.hands[me] = [...removeOne(app.hands[me], action.card), JOKER];
      app.board[action.slot] = "card";
      if (app.rules.stealEndsTurn) endTurn(app);
      break;
    case "trade":
      app.scores[me] -= 1;
      app.trades[me] -= 1;
      app.hands[me] = removeOne(app.hands[me], action.card);
      app.discarded = [...app.discarded, action.card];
      break;
    case "discardHand":
      app.discarded = [...app.discarded, ...app.hands[me]];
      app.hands[me] = [];
      endTurn(app);
      break;
    case "pass":
      endTurn(app);
      break;
  }
  return app;
}
