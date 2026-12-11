import type { GameState, Rules } from "../game/types";
import { type SolveResult, solve } from "./solver";

export interface SolveRequest {
  id: number;
  state: GameState;
  rules: Rules;
  timeLimitMs: number;
}

export type SolveResponse =
  | { id: number; ok: true; result: SolveResult }
  | { id: number; ok: false; error: string };

self.onmessage = (event: MessageEvent<SolveRequest>) => {
  const { id, state, rules, timeLimitMs } = event.data;
  let response: SolveResponse;
  try {
    response = { id, ok: true, result: solve(state, rules, { timeLimitMs }) };
  } catch (e) {
    response = { id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(response);
};
