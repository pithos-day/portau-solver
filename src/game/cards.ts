import { type Card, DEAD, JOKER } from "./types";

const RANK_LABELS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

export function cardLabel(card: Card): string {
  if (card === JOKER) return "Joker";
  if (card === DEAD) return "死に札";
  return RANK_LABELS[card - 1] ?? "?";
}

export function slotLabel(slot: number): string {
  return RANK_LABELS[slot] ?? "?";
}
