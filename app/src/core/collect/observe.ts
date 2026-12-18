// Building the observations the plan and lookup judgements take, from the
// nodes. State is read on one base node by block hash, at its finalized block
// H and at one latest block L, so values never mix blocks or nodes; pools are
// read on every node and joined.
import { WBMB } from '../chain';
import { Base, Basis } from './finality';
import { NodeLookup } from './lookup';
import { Answer, Nodes } from './nodes';
import { MOVN_ADDRESS, MovnGate, ReceiverObservation } from './plan';
import { NodePools, receiverPool, walletPool } from './poolView';
import {
  BlockHead,
  StateRead,
  blockHead,
  knownByHash,
  poolContentFrom,
  quantity,
  receipt,
  stateBool,
  stateQuantity,
  stateWord,
} from './rpcParse';
import { Read, WalletObservation, failed, read } from './walletView';

const word = (a: string) => a.slice(2).toLowerCase().padStart(64, '0');
const at = (h: BlockHead) => ({ blockHash: h.hash, requireCanonical: true });
const asEnv = (a: Answer) => (a.kind === 'unreached' ? ({ kind: 'garbled' } as const) : a);

export type BasePick = { node: number; H: BlockHead; L: BlockHead };

// The first node, in order, that gives both its finalized and latest heads.
export async function pickBase(nodes: Nodes, from = 0): Promise<BasePick | null> {
  for (let k = 0; k < nodes.count; k++) {
    const node = (from + k) % nodes.count;
    const H = blockHead(asEnv(await nodes.call(node, 'eth_getBlockByNumber', ['finalized', false])));
    const L = blockHead(asEnv(await nodes.call(node, 'eth_getBlockByNumber', ['latest', false])));
    if (H !== 'error' && L !== 'error' && L.number >= H.number) {
      return { node, H, L };
    }
  }
  return null;
}

type Reader = {
  nonce(addr: string, h: BlockHead): Promise<StateRead<bigint>>;
  bnb(addr: string, h: BlockHead): Promise<StateRead<bigint>>;
  callWord(data: string, h: BlockHead): Promise<StateRead<bigint>>;
  callBool(data: string, h: BlockHead): Promise<StateRead<boolean>>;
  wbmb(addr: string, h: BlockHead): Promise<StateRead<bigint>>;
};

function reader(nodes: Nodes, node: number): Reader {
  const call = (data: string, h: BlockHead, to = MOVN_ADDRESS) => nodes.call(node, 'eth_call', [{ to, data }, at(h)]);
  return {
    nonce: async (a, h) => stateQuantity(asEnv(await nodes.call(node, 'eth_getTransactionCount', [a, at(h)]))),
    bnb: async (a, h) => stateQuantity(asEnv(await nodes.call(node, 'eth_getBalance', [a, at(h)]))),
    callWord: async (d, h) => stateWord(asEnv(await call(d, h))),
    callBool: async (d, h) => stateBool(asEnv(await call(d, h))),
    wbmb: async (a, h) => stateWord(asEnv(await call('0x70a08231' + word(a), h, WBMB))),
  };
}

export type SetObservation = {
  base: BasePick;
  receiver: ReceiverObservation;
  receiverMovnAtH: Read<bigint>; // only shown
  gate: MovnGate;
  gasPrice: Read<bigint>;
  // wbmbAtH is only shown.
  wallets: {
    obs: WalletObservation;
    movnAtH: Read<bigint>;
    wbmbAtH: Read<bigint>;
    bnbAtH: Read<bigint>;
  }[];
};

async function readPools(nodes: Nodes, addr: string): Promise<NodePools> {
  const out: NodePools = [];
  for (let n = 0; n < nodes.count; n++) {
    const a = await nodes.call(n, 'txpool_contentFrom', [addr]);
    out.push(a.kind === 'unreached' ? 'unreached' : poolContentFrom(a, addr));
  }
  return out;
}

// One attempt at a fixed base; 'state-gone' if the node pruned H or L meanwhile.
async function readState(nodes: Nodes, base: BasePick, receiver: string, wallets: string[]) {
  const r = reader(nodes, base.node);
  const { H, L } = base;
  const all: StateRead<unknown>[] = [];
  const keep = <T>(x: StateRead<T>) => {
    all.push(x);
    return x;
  };
  const rNonceH = keep(await r.nonce(receiver, H));
  const rNonceL = keep(await r.nonce(receiver, L));
  const rBnbL = keep(await r.bnb(receiver, L));
  const paused = keep(await r.callBool('0x5c975abb', H));
  const blockedR = keep(await r.callBool('0xfe575a87' + word(receiver), H));
  // Only shown, so it goes along with the wallets and holds up no other read.
  const movn = r.callWord('0x70a08231' + word(receiver), H);
  // Wallets side by side, the reads of one wallet in turn.
  const per = await Promise.all(wallets.map(async w => ({
    w,
    nonceH: keep(await r.nonce(w, H)),
    nonceL: keep(await r.nonce(w, L)),
    allowH: keep(await r.callWord('0xdd62ed3e' + word(w) + word(receiver), H)),
    allowL: keep(await r.callWord('0xdd62ed3e' + word(w) + word(receiver), L)),
    movnH: keep(await r.callWord('0x70a08231' + word(w), H)),
    wbmbH: keep(await r.wbmb(w, H)),
    bnbH: keep(await r.bnb(w, H)),
    blocked: keep(await r.callBool('0xfe575a87' + word(w), H)),
  })));
  const rMovnH = keep(await movn);
  const gone = all.some(x => !x.ok && x.why === 'state-gone');
  return { gone, rNonceH, rNonceL, rBnbL, rMovnH, paused, blockedR, per };
}

export async function observeSet(
  nodes: Nodes,
  receiver: string,
  wallets: string[],
  tries = 3,
): Promise<SetObservation | null> {
  // Pools before the blocks: a transaction that gets into a block meanwhile is
  // then seen twice. The other way round it is seen nowhere, as if never sent.
  const [rPools, ownPools] = await Promise.all([
    readPools(nodes, receiver),
    Promise.all(wallets.map(w => readPools(nodes, w))),
  ]);
  let base = await pickBase(nodes);
  if (!base) {
    return null;
  }
  let s = await readState(nodes, base, receiver, wallets);
  for (let t = 1; t < tries && s.gone; t++) {
    // The node pruned the state behind H or L: choose both again and read everything again.
    const again = await pickBase(nodes, base.node);
    if (!again) {
      return null;
    }
    base = again;
    s = await readState(nodes, base, receiver, wallets);
  }
  const b = base;
  const basis: Basis = { node: b.node, height: b.H.number, hash: b.H.hash };
  const lBasis: Basis = { node: b.node, height: b.L.number, hash: b.L.hash };
  const atH = <T>(x: StateRead<T>, of: Parameters<typeof read>[2]): Read<T> => (x.ok ? read(x.value, basis, of) : failed);
  const latest = <T>(x: StateRead<T>, of: Parameters<typeof read>[2]): Read<T> => (x.ok ? read(x.value, lBasis, of) : failed);

  const rLatest = s.rNonceL.ok ? s.rNonceL.value : 0n;
  const gateOk = s.paused.ok && s.blockedR.ok && s.per.every(p => p.blocked.ok);
  const gate: MovnGate = gateOk
    ? read({
        paused: (s.paused as { value: boolean }).value,
        blocked: [
          ...((s.blockedR as { value: boolean }).value ? [receiver] : []),
          ...s.per.filter(p => (p.blocked as { value: boolean }).value).map(p => p.w),
        ],
        checked: [receiver, ...s.per.map(p => p.w)],
      }, basis, { kind: 'gate', address: MOVN_ADDRESS })
    : failed;

  const out: SetObservation['wallets'] = s.per.map((p, i) => {
    const wLatest = p.nonceL.ok ? p.nonceL.value : 0n;
    return {
      obs: {
        wallet: p.w,
        spender: receiver,
        nonceAtH: atH(p.nonceH, { kind: 'nonce', address: p.w }),
        nonceLatest: latest(p.nonceL, { kind: 'nonce', address: p.w }),
        allowanceAtH: atH(p.allowH, { kind: 'allowance', address: p.w, spender: receiver }),
        allowanceLatest: latest(p.allowL, { kind: 'allowance', address: p.w, spender: receiver }),
        pool: {
          ...walletPool(p.w, receiver, ownPools[i], rPools, { wallet: wLatest, receiver: rLatest }),
          about: { wallet: p.w, receiver, latest: lBasis },
        },
      },
      movnAtH: atH(p.movnH, { kind: 'movn', address: p.w }),
      wbmbAtH: atH(p.wbmbH, { kind: 'wbmb', address: p.w }),
      bnbAtH: atH(p.bnbH, { kind: 'bnb', address: p.w }),
    };
  });
  const gp = await nodes.call(b.node, 'eth_gasPrice', []);
  const price = gp.kind === 'result' ? quantity(gp.value) : null;
  return {
    base: b,
    receiver: {
      address: receiver,
      nonceAtH: atH(s.rNonceH, { kind: 'nonce', address: receiver }),
      nonceLatest: latest(s.rNonceL, { kind: 'nonce', address: receiver }),
      bnbLatest: latest(s.rBnbL, { kind: 'bnb', address: receiver }),
      pool: { ...receiverPool(rPools, rLatest), about: { wallet: null, receiver, latest: lBasis } },
    },
    receiverMovnAtH: atH(s.rMovnH, { kind: 'movn', address: receiver }),
    gate,
    gasPrice: price === null ? failed : read(price),
    wallets: out,
  };
}

export type TxLookup = { hash: string; sender: string; nonce: bigint; heldBlock?: bigint };

// Every node is asked about every hash; finality is judged against the base
// node's finalized chain only, with the canonical hashes it gives for the
// heights that matter and the sender's nonce at its H.
export async function lookupTxs(
  nodes: Nodes,
  txs: TxLookup[],
  tries = 3,
): Promise<{ baseFor: (sender: string) => Base | null; lookups: Map<string, NodeLookup[]> }> {
  const lookups = new Map<string, NodeLookup[]>();
  const heights = new Set<bigint>();
  // Transactions side by side: the sooner the receipts are in, the less the
  // chain moves before the nonces below are read.
  await Promise.all(txs.map(async t => {
    const per: NodeLookup[] = [];
    for (let n = 0; n < nodes.count; n++) {
      if (!(await nodes.ready(n))) {
        per.push({ reached: false });
        continue;
      }
      const k = await nodes.call(n, 'eth_getTransactionByHash', [t.hash]);
      const rc = await nodes.call(n, 'eth_getTransactionReceipt', [t.hash]);
      if (k.kind === 'unreached' && rc.kind === 'unreached') {
        per.push({ reached: false });
        continue;
      }
      const known = knownByHash(asEnv(k), t.hash);
      const got = receipt(asEnv(rc), t.hash);
      // In a block for one answer and without a receipt for the other: not "none".
      const r = got === null && known !== 'error' && known.seen && !known.pending ? 'error' : got;
      if (r !== null && r !== 'error') {
        heights.add(r.block);
      }
      per.push({ reached: true, inPool: known === 'error' ? 'error' : known.pending, receipt: r });
    }
    lookups.set(t.hash, per);
    if (t.heldBlock !== undefined) {
      heights.add(t.heldBlock);
    }
  }));
  let base: BasePick | null = null;
  const canonical = new Map<bigint, string>();
  const nonces = new Map<string, bigint | null>();
  for (let t = 0; t < tries; t++) {
    // A pruned H means everything that depends on it is chosen and read again.
    base = await pickBase(nodes, base?.node ?? 0);
    if (!base) {
      return { baseFor: () => null, lookups };
    }
    canonical.clear();
    nonces.clear();
    for (const h of heights) {
      if (h > base.H.number) {
        continue;
      }
      const head = blockHead(asEnv(await nodes.call(base.node, 'eth_getBlockByNumber', ['0x' + h.toString(16), false])));
      if (head !== 'error' && head.number === h) {
        canonical.set(h, head.hash);
      }
    }
    const r = reader(nodes, base.node);
    let gone = false;
    for (const sender of new Set(txs.map(x => x.sender.toLowerCase()))) {
      const n = await r.nonce(sender, base.H);
      gone = gone || (!n.ok && n.why === 'state-gone');
      nonces.set(sender, n.ok ? n.value : null);
    }
    if (!gone) {
      break;
    }
  }
  if (!base) {
    return { baseFor: () => null, lookups };
  }
  const b = base;
  return {
    lookups,
    baseFor: sender => ({
      node: b.node,
      finalized: b.H.number,
      finalizedHash: b.H.hash,
      hashAt: h => (h === b.H.number ? b.H.hash : canonical.get(h) ?? null),
      senderNonceAtH: nonces.get(sender.toLowerCase()) ?? null,
    }),
  };
}

// Whether another transaction took the nonce for good. One node must show the
// nonce spent in its own finalized chain and only then be asked for the
// receipt: a receipt asked for earlier, or from a node that is behind, may be
// missing for a transaction that did go through.
export async function nonceTakenByAnother(nodes: Nodes, tx: TxLookup): Promise<boolean> {
  for (let n = 0; n < nodes.count; n++) {
    const H = blockHead(asEnv(await nodes.call(n, 'eth_getBlockByNumber', ['finalized', false])));
    if (H === 'error') {
      continue;
    }
    const spent = await reader(nodes, n).nonce(tx.sender, H);
    if (!spent.ok || spent.value <= tx.nonce) {
      continue;
    }
    if (receipt(asEnv(await nodes.call(n, 'eth_getTransactionReceipt', [tx.hash])), tx.hash) === null) {
      return true;
    }
  }
  return false;
}

export type AllowanceLookup = { base: BasePick; items: { spender: string; allowance: Read<bigint> }[] };

// 5.4: one wallet's MOVN allowance to each spender, at one node's finalized H.
// A failed read stays a failure, never zero.
export async function lookupAllowances(nodes: Nodes, wallet: string, spenders: string[]): Promise<AllowanceLookup | null> {
  const base = await pickBase(nodes);
  if (!base) {
    return null;
  }
  const r = reader(nodes, base.node);
  const basis: Basis = { node: base.node, height: base.H.number, hash: base.H.hash };
  const items = [];
  for (const spender of spenders) {
    const x = await r.callWord('0xdd62ed3e' + word(wallet) + word(spender), base.H);
    items.push({ spender, allowance: x.ok ? read(x.value, basis, { kind: 'allowance' as const, address: wallet, spender }) : failed });
  }
  return { base, items };
}
