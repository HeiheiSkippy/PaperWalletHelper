// Turning waiting transactions from the nodes' pools into what the wallet
// view needs.
import { MOVN_ADDRESS } from './plan';
import { PoolEntry } from './rpcParse';
import { PoolRead, PoolTx } from './walletView';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const word = (input: string, i: number) => input.slice(10 + 64 * i, 10 + 64 * (i + 1));
const wordAddress = (w: string) => (w.length === 64 && /^0{24}/.test(w) ? '0x' + w.slice(24) : null);

// Which 10mo wallet a waiting transaction touches, and how; wallet null for a
// transaction of the receiver that touches no 10mo wallet.
export function classify(e: PoolEntry, receiver: string): { wallet: string | null; tx: PoolTx } {
  const input = e.input.toLowerCase();
  const toMovn = e.to !== null && same(e.to, MOVN_ADDRESS);
  const foreignChain = e.chainId !== null && e.chainId !== 56n;
  if (same(e.from, receiver)) {
    if (!foreignChain && toMovn && input.length === 2 + 8 + 64 * 3 && input.startsWith('0x23b872dd')) {
      const from = wordAddress(word(input, 0));
      const to = wordAddress(word(input, 1));
      if (from && to && same(to, receiver)) {
        return { wallet: from, tx: { from: 'R', kind: 'collect' } };
      }
    }
    if (!foreignChain && e.to !== null && !toMovn && input === '0x' && e.value > 0n) {
      return { wallet: e.to, tx: { from: 'R', kind: 'topup' } };
    }
    return { wallet: null, tx: { from: 'R', kind: 'collect' } };
  }
  if (!foreignChain && toMovn && input.length === 2 + 8 + 64 * 2 && input.startsWith('0x095ea7b3')) {
    const spender = wordAddress(word(input, 0));
    if (spender && same(spender, receiver)) {
      const amount = BigInt('0x' + word(input, 1));
      return { wallet: e.from, tx: { from: 'S', kind: amount === 0n ? 'revoke-set' : 'approve-set' } };
    }
  }
  return { wallet: e.from, tx: { from: 'S', kind: 'other' } };
}

// A lagging node may still list a transaction whose nonce the base node has
// already seen spent; such an entry is not waiting any more.
export const dropSpent = (entries: PoolEntry[], latestNonce: bigint) => entries.filter(e => e.nonce >= latestNonce);

export type NodePools = (PoolEntry[] | 'error' | 'unreached')[];

// One wallet's pool view: the union over every node that answered; complete
// only if every node answered both its own and the receiver's pool query.
export function walletPool(
  wallet: string,
  receiver: string,
  ownPools: NodePools,
  receiverPools: NodePools,
  latest: { wallet: bigint; receiver: bigint },
): PoolRead {
  const txs = new Map<string, PoolTx>();
  let complete = true;
  for (const [pools, spentBelow] of [[ownPools, latest.wallet], [receiverPools, latest.receiver]] as const) {
    for (const p of pools) {
      if (p === 'error' || p === 'unreached') {
        complete = false;
        continue;
      }
      for (const e of dropSpent(p, spentBelow)) {
        const c = classify(e, receiver);
        if (c.wallet !== null && same(c.wallet, wallet)) {
          txs.set(e.hash.toLowerCase(), c.tx);
        }
      }
    }
  }
  return { txs: [...txs.values()], complete };
}

// The receiver's own waiting transactions, any kind.
export function receiverPool(receiverPools: NodePools, latestNonce: bigint): PoolRead {
  const hashes = new Set<string>();
  let complete = true;
  for (const p of receiverPools) {
    if (p === 'error' || p === 'unreached') {
      complete = false;
      continue;
    }
    for (const e of dropSpent(p, latestNonce)) {
      hashes.add(e.hash.toLowerCase());
    }
  }
  return { txs: [...hashes].map((): PoolTx => ({ from: 'R', kind: 'collect' })), complete };
}
