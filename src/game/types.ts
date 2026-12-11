/**
 * カードのコード。
 * - 0: ジョーカー
 * - 1〜13: A〜K（スロット番号 = コード - 1）
 * - 14: 死に札。対応するスロットがジョーカー以外のカードで埋まり、置くことも奪うこともできないランク。
 *   ソルバーが内部で状態をまとめるためだけに使う。
 */
export type Card = number;

export const JOKER: Card = 0;
export const DEAD: Card = 14;
export const CARD_KINDS = 15;
export const SLOT_COUNT = 13;
export const COPIES_PER_RANK = 4;
export const JOKER_COUNT = 4;

/** プレイヤー番号。0 = 自分、1 = 相手。 */
export type PlayerId = 0 | 1;

interface PlayerState {
  hand: Card[];
  score: number;
  /** 残りの「カード1枚の交換」回数（初期値 4）。 */
  trades: number;
}

export interface GameState {
  /** スロット 0〜12（A〜K）。null は空き、値は置かれたカード（0 ならジョーカー）。 */
  board: (Card | null)[];
  players: [PlayerState, PlayerState];
  turn: PlayerId;
  /** 山札に残っているカードの枚数（カードのコードごと、長さ CARD_KINDS）。 */
  deck: number[];
  /** 手番のプレイヤーがこのターンに交換で引いたカード（同じターン中は交換できない）。 */
  fresh: Card[];
}

export interface Rules {
  /** 手札の枚数。カードを置いたあとこの枚数まで引き直す。 */
  handSize: number;
  /** ジョーカーを奪うとターンが終わる（false なら続けてカードを置ける）。 */
  stealEndsTurn: boolean;
  /** 得点が 0 でも交換できる（得点がマイナスになりうる）。 */
  allowTradeWithoutPoints: boolean;
  /** 置けるカードがないとき、手札を捨てずにパスできる（山札が尽きたらいつでもパスできる）。 */
  allowPassWithoutDiscard: boolean;
}

export const DEFAULT_RULES: Rules = {
  handSize: 4,
  stealEndsTurn: true,
  allowTradeWithoutPoints: false,
  allowPassWithoutDiscard: false,
};

export type Action =
  | { kind: "place"; card: Card; slot: number }
  | { kind: "steal"; card: Card; slot: number }
  | { kind: "trade"; card: Card }
  | { kind: "discardHand" }
  | { kind: "pass" };

export interface Outcome {
  p: number;
  state: GameState;
  /** この遷移で手番のプレイヤーが引いたカード。 */
  drawn: Card[];
}
