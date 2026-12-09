import type { SubmitOutcome } from '../rpc';

// What the app knows about each transaction of a send, and nothing more:
// whether it was submitted, what the node answered, and what the receipt says.
export type TxState = 'unsubmitted' | 'accepted' | 'unknown' | 'rejected' | 'ok' | 'failed';

export type RunTx = { hash: string; state: TxState; wasUnknown: boolean; message?: string };

export function startRun(hashes: string[]): RunTx[] {
  return hashes.map(hash => ({ hash, state: 'unsubmitted', wasUnknown: false }));
}

const SETTLED: TxState[] = ['ok', 'failed'];
const THROUGH: TxState[] = ['accepted', 'ok', 'failed'];

// Once a submission went unanswered, a later refusal cannot show that the
// transaction never left: an earlier node may still have it.
export function afterSubmit(tx: RunTx, outcome: SubmitOutcome): RunTx {
  if (SETTLED.includes(tx.state)) {
    return tx;
  }
  if (outcome.kind === 'accepted') {
    return { ...tx, state: 'accepted', message: undefined };
  }
  if (outcome.kind === 'unknown' || tx.wasUnknown) {
    return { ...tx, state: 'unknown', wasUnknown: true, message: outcome.message };
  }
  return { ...tx, state: 'rejected', message: outcome.message };
}

// Only a receipt moves a transaction to a final state.
export function afterReceipt(tx: RunTx, receipt: { ok: boolean } | null): RunTx {
  if (receipt === null || SETTLED.includes(tx.state)) {
    return tx;
  }
  return { ...tx, state: receipt.ok ? 'ok' : 'failed', message: undefined };
}

// Transactions go out in nonce order: the next one is the first that the node
// has not taken. null when every transaction is through.
export function nextToSubmit(run: RunTx[]): number | null {
  const i = run.findIndex(tx => !THROUGH.includes(tx.state));
  return i < 0 ? null : i;
}

// The pending nonce is checked only before the very first submission; a
// resend of the same transaction must not be blocked by its own effect.
export function needsNonceCheck(run: RunTx[]): boolean {
  return run.every(tx => tx.state === 'unsubmitted' && !tx.wasUnknown);
}

export function watched(run: RunTx[]): number[] {
  return run.flatMap((tx, i) => (tx.state === 'accepted' || tx.state === 'unknown' ? [i] : []));
}

export function settled(run: RunTx[]): boolean {
  return run.every(tx => SETTLED.includes(tx.state));
}
