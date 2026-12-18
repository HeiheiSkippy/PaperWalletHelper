import { Basis } from './finality';
import { MAX_ALLOWANCE } from './limits';
import { TxStatus } from './txState';

// What a read is about: the value's kind and whose it is.
export type Subject = {
  kind: 'nonce' | 'allowance' | 'movn' | 'wbmb' | 'bnb' | 'gate';
  address: string;
  spender?: string; // allowance only
};

// A read at the base block H carries where it came from and what it is about;
// a latest read carries neither.
export type Read<T> = { ok: true; value: T; at?: Basis; of?: Subject } | { ok: false };

export function read<T>(value: T, at?: Basis, of?: Subject): Read<T> {
  const r: { ok: true; value: T; at?: Basis; of?: Subject } = { ok: true, value };
  if (at) {
    r.at = at;
  }
  if (of) {
    r.of = of;
  }
  return r;
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// A successful read at H must say it is this kind of value for this address.
export function isAbout(r: Read<unknown>, kind: Subject['kind'], address: string, spender?: string): boolean {
  if (!r.ok) {
    return true;
  }
  const of = r.of;
  if (!of || of.kind !== kind || !sameAddress(of.address, address)) {
    return false;
  }
  if (spender === undefined) {
    return of.spender === undefined;
  }
  return of.spender !== undefined && sameAddress(of.spender, spender);
}

// The two H reads of an observation are about its own wallet and spender.
export const observationAbout = (o: WalletObservation) =>
  isAbout(o.nonceAtH, 'nonce', o.wallet) && isAbout(o.allowanceAtH, 'allowance', o.wallet, o.spender);
export const failed: Read<never> = { ok: false };

// Bases of the successful reads given; null when one of them lacks its basis.
export function basesOf(reads: Read<unknown>[]): Basis[] | null {
  const out: Basis[] = [];
  for (const r of reads) {
    if (!r.ok) {
      continue;
    }
    if (!r.at) {
      return null;
    }
    out.push(r.at);
  }
  return out;
}

// A waiting transaction found in some node's pool, already decoded.
export type PoolTx =
  | { from: 'S'; kind: 'approve-set' } // approve(R, x>0) by the 10mo wallet
  | { from: 'S'; kind: 'revoke-set' } // approve(R, 0)
  | { from: 'S'; kind: 'other' }
  | { from: 'R'; kind: 'collect' } // transferFrom(S, R, q)
  | { from: 'R'; kind: 'topup' }; // BNB to S

export type PoolRead = {
  txs: PoolTx[];
  // Every node answered the pool query with a well-formed reply.
  complete: boolean;
  // Whose pool this is and the latest block of the observation it belongs to.
  about?: { wallet: string | null; receiver: string; latest: Basis };
};

export type LatestProblem = 'missing-basis' | 'wrong-subject' | 'mixed-node' | 'mixed-height';

type LatestItem = { read: Read<unknown>; kind: Subject['kind']; address: string; spender?: string };
type PoolItem = { pool: PoolRead; wallet: string | null; receiver: string };

const sameBasis = (a: Basis, b: Basis) => a.node === b.node && a.height === b.height && a.hash.toLowerCase() === b.hash.toLowerCase();

// Latest reads and pools behind one decision: each about its own address, all
// from one latest block L on the base node, not older than H.
export function checkLatest(items: LatestItem[], pools: PoolItem[], h: Basis | null): LatestProblem | null {
  const ls: Basis[] = [];
  for (const it of items) {
    if (!it.read.ok) {
      continue;
    }
    if (!it.read.at) {
      return 'missing-basis';
    }
    if (!isAbout(it.read, it.kind, it.address, it.spender)) {
      return 'wrong-subject';
    }
    ls.push(it.read.at);
  }
  for (const p of pools) {
    const a = p.pool.about;
    if (!a) {
      return 'missing-basis';
    }
    const walletOk = p.wallet === null ? a.wallet === null : a.wallet !== null && sameAddress(a.wallet, p.wallet);
    if (!walletOk || !sameAddress(a.receiver, p.receiver)) {
      return 'wrong-subject';
    }
    ls.push(a.latest);
  }
  if (ls.length === 0) {
    return null;
  }
  const [l] = ls;
  if (ls.some(x => x.node !== l.node)) {
    return 'mixed-node';
  }
  if (ls.some(x => !sameBasis(x, l))) {
    return 'mixed-height';
  }
  if (h && l.node !== h.node) {
    return 'mixed-node';
  }
  if (h && l.height < h.height) {
    return 'mixed-height';
  }
  return null;
}

export const latestOf = (o: WalletObservation): { items: LatestItem[]; pools: PoolItem[] } => ({
  items: [
    { read: o.nonceLatest, kind: 'nonce', address: o.wallet },
    { read: o.allowanceLatest, kind: 'allowance', address: o.wallet, spender: o.spender },
  ],
  pools: [{ pool: o.pool, wallet: o.wallet, receiver: o.spender }],
});

export type WalletObservation = {
  wallet: string; // the 10mo wallet observed
  spender: string; // the spender its allowance was read against
  nonceAtH: Read<bigint>;
  nonceLatest: Read<bigint>;
  allowanceAtH: Read<bigint>;
  allowanceLatest: Read<bigint>;
  pool: PoolRead; // S's own pool txs plus R's pool txs that touch S
};

export type WalletView =
  | 'unconfirmed' // waiting to be final
  | 'revoke-waiting' // revoke not yet confirmed
  | 'approve-waiting' // registration not yet confirmed
  | 'collect-waiting' // the collection wallet's transaction for this wallet not yet confirmed
  | 'unreadable' // could not be read
  | 'approved' // approved
  | 'limited' // approved with a limit
  | 'none'; // not approved / not registered

export function viewWallet(o: WalletObservation): WalletView {
  if (o.nonceAtH.ok && o.nonceLatest.ok && o.nonceLatest.value !== o.nonceAtH.value) {
    return 'unconfirmed';
  }
  const pool = o.pool.txs;
  if (pool.some(t => t.kind === 'revoke-set')) {
    return 'revoke-waiting';
  }
  if (pool.some(t => t.kind === 'approve-set')) {
    return 'approve-waiting';
  }
  if (pool.length > 0) {
    return 'collect-waiting';
  }
  if (!o.pool.complete || !o.nonceAtH.ok || !o.nonceLatest.ok) {
    return 'unreadable';
  }
  if (!o.allowanceAtH.ok || !o.allowanceLatest.ok) {
    return 'unreadable';
  }
  const h = o.allowanceAtH.value;
  const l = o.allowanceLatest.value;
  if (h === MAX_ALLOWANCE && l === MAX_ALLOWANCE) {
    return 'approved';
  }
  if (h === 0n && l === 0n) {
    return 'none';
  }
  if (h === l && h > 0n && h < MAX_ALLOWANCE) {
    return 'limited';
  }
  // The two readings disagree although the nonce did not move.
  return 'unreadable';
}

export const collectable = (v: WalletView) => v === 'approved';

// 5.5, general case: the view, read against the set's own receiver, shows a
// settled zero allowance with nothing waiting.
export const settledWithoutAllowance = (viewAgainstSetReceiver: WalletView) =>
  viewAgainstSetReceiver === 'none';

// 5.5, leaving through a revoke run: the revoke was to the set's receiver and
// ended final-ok, and an observation of that same wallet against that same
// receiver, read at or after the block that made the revoke final, is settled at zero.
export function canLeaveAfterRevoke(a: {
  setReceiver: string;
  revoke: { sender: string; spender: string; status: TxStatus; finalBlock: bigint | null };
  after: WalletObservation | null;
}): boolean {
  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  const { revoke, after } = a;
  if (!same(revoke.spender, a.setReceiver) || revoke.status !== 'final-ok' || revoke.finalBlock === null || !after) {
    return false;
  }
  if (!same(after.wallet, revoke.sender) || !same(after.spender, a.setReceiver) || !observationAbout(after)) {
    return false;
  }
  const hb = after.nonceAtH.ok ? after.nonceAtH.at ?? null : null;
  const lt = latestOf(after);
  if (checkLatest(lt.items, lt.pools, hb) !== null) {
    return false;
  }
  const bases = basesOf([after.nonceAtH, after.allowanceAtH]);
  if (!bases || bases.length !== 2 || bases.some(b => b.height < (revoke.finalBlock as bigint))) {
    return false;
  }
  if (bases[0].node !== bases[1].node || bases[0].height !== bases[1].height || bases[0].hash !== bases[1].hash) {
    return false;
  }
  return settledWithoutAllowance(viewWallet(after));
}
