import { Base, Receipt, judgeReceipt, nonceSpent } from './finality';
import { TxEvent, TxState, nextTx } from './txState';

// One node's answer for one transaction hash. 'error' is any failed or malformed reply.
export type NodeLookup =
  | { reached: false }
  | { reached: true; inPool: boolean | 'error'; receipt: Receipt | null | 'error' };

export type LookupResult = { events: TxEvent[]; unreachable: boolean };

const isIncluded = (s: TxState) => s.status === 'included-ok' || s.status === 'included-fail';

// 7.5: every node is asked; one positive answer counts, "none" needs every node.
export function aggregate(
  state: TxState,
  txNonce: bigint,
  nodes: NodeLookup[],
  base: Base | null,
): LookupResult {
  const events: TxEvent[] = [];
  let current = state;
  const push = (e: TxEvent) => {
    events.push(e);
    current = nextTx(current, e);
  };
  // Inclusion we already hold is void as soon as the base chain has another
  // block at that height, whatever the nodes answer for the hash.
  if (base && isIncluded(state) && state.inclusion && judgeReceipt(base, state.inclusion) === 'conflict') {
    push({ kind: 'receipt-gone' });
  }
  const reached = nodes.filter((n): n is Extract<NodeLookup, { reached: true }> => n.reached);
  if (reached.length === 0) {
    // The hash could not be asked, but a nonce spent in the base finalized
    // chain is its own proof; a receipt found later still wins.
    if (base && nonceSpent(base, txNonce)) {
      push({ kind: 'nonce-final' });
    }
    return { events, unreachable: true };
  }
  let best: { receipt: Receipt; final: boolean } | null = null;
  let unclear = false;
  for (const n of reached) {
    if (n.receipt === 'error') {
      unclear = true;
      continue;
    }
    if (n.receipt === null) {
      continue;
    }
    const verdict = base ? judgeReceipt(base, n.receipt) : 'unchecked';
    if (verdict === 'conflict') {
      continue;
    }
    const final = verdict === 'final';
    if (!best || (final && !best.final)) {
      best = { receipt: n.receipt, final };
    }
  }
  if (best) {
    const { ok, block, blockHash } = best.receipt;
    push({ kind: 'receipt', ok, inclusion: { block, blockHash } });
    if (best.final) {
      push({ kind: 'finalized' });
      return { events, unreachable: false };
    }
  }
  if (reached.some(n => n.inPool === true)) {
    push({ kind: 'seen-in-pool' });
  }
  const everyNodeSaysNone = reached.length === nodes.length && !unclear;
  if (isIncluded(current) && !best && everyNodeSaysNone) {
    push({ kind: 'receipt-gone' });
  }
  if (base && nonceSpent(base, txNonce)) {
    push({ kind: 'nonce-final' });
  }
  return { events, unreachable: false };
}
