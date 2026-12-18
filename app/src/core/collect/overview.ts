// What a group shows as collectable, from one observation.
import { SetObservation } from './observe';
import { Skipped, pickCollect } from './plan';

export type Overview =
  | { kind: 'ok'; total: bigint; from: number; left: number; skipped: Skipped }
  | { kind: 'unreadable' } // no amount may be shown, not even 0
  // H is before a block this session already saw, or before a transaction of the
  // receiver: balances there may count MOVN that has already moved. Ask again.
  | { kind: 'behind' };

// held: wallets with a transaction of this session whose outcome is not known.
export function overview(o: SetObservation | null, floor: bigint | null, held: readonly string[] = []): Overview {
  if (!o) {
    return { kind: 'unreadable' };
  }
  // Before anything else: nothing in an old reading may be shown.
  if (floor !== null && o.base.H.number < floor) {
    return { kind: 'behind' };
  }
  if (!o.gate.ok) {
    return { kind: 'unreadable' };
  }
  const { nonceAtH, nonceLatest } = o.receiver;
  const moved = nonceAtH.ok && nonceLatest.ok && nonceAtH.value !== nonceLatest.value;
  if (moved) {
    return { kind: 'behind' };
  }
  const { picks, skipped } = pickCollect(o.gate.value.blocked, o.wallets, undefined, held);
  const unread = skipped.some(s => s.why === 'unreadable' || s.why === 'balance-unreadable');
  if (picks.length === 0 && unread) {
    return { kind: 'unreadable' };
  }
  return {
    kind: 'ok',
    total: picks.reduce((sum, p) => sum + p.amount, 0n),
    from: picks.length,
    // An approved wallet with nothing in it is not one that cannot be collected from.
    left: skipped.filter(s => s.why !== 'empty').length,
    skipped,
  };
}
