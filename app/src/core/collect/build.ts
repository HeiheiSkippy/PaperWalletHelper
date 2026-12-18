import { Transaction } from 'micro-eth-signer';
import { sameAddress } from '../address';
import { CHAIN_ID } from '../chain';
import type { EvmSignature } from '../evm/sign';
import { CollectBundle, CollectWork, EvmBatchTx, collectBatchHash, qrParts } from '../qr';
import { BundleView, attachBundle, verifyBundle } from './bundle';
import type { SignedTx } from './executor';
import type { Basis } from './finality';
import { MAX_ALLOWANCE, TOKEN_GAS_LIMIT, TOPUP_GAS_LIMIT } from './limits';
import type { SetObservation } from './observe';
import {
  Amounts,
  MOVN_ADDRESS,
  Plan,
  PlannedTx,
  Skipped,
  planCollect,
  planRegister,
  planRevoke,
} from './plan';

// From one observation to a batch QR, and from the signed QR to the
// executor's input.

export class BuildMismatch extends Error {}

// What the plan says the batch must be.
export type Expected = {
  work: CollectWork;
  receiver: string | null; // R as it stands in the header (null for a revoke without top-ups)
  other: string | null; // O, revoke only
  txs: PlannedTx[];
  gasPrice: bigint;
};

// What the broadcaster sees of a batch it keeps. Every field is a copy and,
// but for the hash bytes (a typed array cannot be frozen), frozen; the batch
// and the base used to make executor input stay inside.
export type Pending = {
  readonly view: BundleView;
  readonly hash: Uint8Array;
  readonly parts: readonly string[];
  readonly base: Basis | null;
};

type Kept = { bundle: CollectBundle; base: Basis | null };

const kept = new WeakMap<Pending, Kept>();

export type Prepared =
  | Extract<Plan, { ok: false }>
  // pending is null when every wallet joins without a signature.
  | { ok: true; pending: Pending | null; skipped: Skipped };

const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase() : v.toString(16)).padStart(64, '0');

function unsigned(nonce: bigint, gasPrice: bigint, gasLimit: bigint, to: string, value: bigint, data: string): Uint8Array {
  return Transaction.prepare({ type: 'legacy', chainId: CHAIN_ID, nonce, gasPrice, gasLimit, to, value, data }).toBytes({
    includeSignature: false,
  });
}

// The wallet a planned transaction is for.
function walletOf(t: PlannedTx): string {
  return t.kind === 'topup' ? t.to : t.kind === 'collect' ? t.from : t.sender;
}

function txOf(t: PlannedTx, receiver: string | null, other: string | null, gasPrice: bigint): EvmBatchTx {
  switch (t.kind) {
    case 'topup':
      return { from: receiver as string, unsigned: unsigned(t.nonce, gasPrice, TOPUP_GAS_LIMIT, t.to, t.amount, '') };
    case 'approve':
      return {
        from: t.sender,
        unsigned: unsigned(t.nonce, gasPrice, TOKEN_GAS_LIMIT, MOVN_ADDRESS, 0n, '0x095ea7b3' + word(receiver as string) + word(MAX_ALLOWANCE)),
      };
    case 'revoke':
      return {
        from: t.sender,
        unsigned: unsigned(t.nonce, gasPrice, TOKEN_GAS_LIMIT, MOVN_ADDRESS, 0n, '0x095ea7b3' + word(other as string) + word(0n)),
      };
    case 'collect':
      return {
        from: receiver as string,
        unsigned: unsigned(t.nonce, gasPrice, TOKEN_GAS_LIMIT, MOVN_ADDRESS, 0n, '0x23b872dd' + word(t.from) + word(receiver as string) + word(t.amount)),
      };
  }
}

function amountOf(t: PlannedTx): bigint {
  return t.kind === 'topup' || t.kind === 'collect' ? t.amount : t.kind === 'approve' ? MAX_ALLOWANCE : 0n;
}

const sameOrNull = (a: string | null, b: string | null) => (a === null || b === null ? a === b : sameAddress(a, b));

// Throws unless the checked batch says exactly what the plan says: the work,
// R and O of the header, the wallet list, and every transaction.
export function checkAgainstPlan(view: BundleView, e: Expected, gasLimits: bigint[]): void {
  const wallets = e.txs.filter(t => t.kind !== 'topup').map(walletOf);
  const same =
    view.work === e.work &&
    sameOrNull(view.receiver, e.receiver) &&
    sameOrNull(view.other, e.other) &&
    view.gasPrice === e.gasPrice &&
    view.wallets.length === wallets.length &&
    view.wallets.every((w, i) => sameAddress(w, wallets[i])) &&
    view.items.length === e.txs.length &&
    view.items.every((item, i) => {
      const t = e.txs[i];
      const from = t.kind === 'topup' || t.kind === 'collect' ? e.receiver : t.sender;
      return (
        item.kind === t.kind &&
        from !== null &&
        sameAddress(item.from, from) &&
        sameAddress(item.wallet, walletOf(t)) &&
        item.nonce === t.nonce &&
        item.amount === amountOf(t) &&
        item.gasLimit === gasLimits[i]
      );
    });
  if (!same) {
    throw new BuildMismatch('the batch does not say what the plan says');
  }
}

// receiver is R; other is the spender a revoke sets to zero; base is the H the
// plan was read at.
export function buildPending(
  work: CollectWork,
  receiver: string | null,
  other: string | null,
  txs: PlannedTx[],
  gasPrice: bigint,
  base: Basis | null = null,
): Pending {
  const topups = txs.some(t => t.kind === 'topup');
  const headerReceiver = work === 'revoke' && !topups ? null : receiver;
  const header = {
    work,
    receiver: headerReceiver,
    other: work === 'revoke' ? other : null,
    wallets: txs.filter(t => t.kind !== 'topup').map(walletOf),
  };
  const bundle: CollectBundle = { header, txs: txs.map(t => txOf(t, receiver, other, gasPrice)) };
  const view = verifyBundle(bundle);
  const limits = txs.map(t => (t.kind === 'topup' ? TOPUP_GAS_LIMIT : TOKEN_GAS_LIMIT));
  checkAgainstPlan(view, { work, receiver: headerReceiver, other: header.other, txs, gasPrice }, limits);
  const hash = collectBatchHash(bundle);
  const shown = verifyBundle(bundle);
  const pending: Pending = Object.freeze({
    view: Object.freeze({
      ...shown,
      wallets: Object.freeze([...shown.wallets]),
      items: Object.freeze(shown.items.map(item => Object.freeze({ ...item }))),
    }) as BundleView,
    hash: Uint8Array.from(hash),
    parts: Object.freeze(qrParts({ kind: 'collect-batch', bundle })),
    base: base ? Object.freeze({ ...base }) : null,
  });
  kept.set(pending, { bundle, base: base ? { ...base } : null });
  return pending;
}

function baseOf(o: SetObservation): Basis {
  return { node: o.base.node, height: o.base.H.number, hash: o.base.H.hash };
}

function fromPlan(work: CollectWork, receiver: string | null, other: string | null, plan: Plan, base: Basis): Prepared {
  if (!plan.ok) {
    return plan;
  }
  if (plan.txs.length === 0) {
    return { ok: true, pending: null, skipped: plan.skipped };
  }
  if (plan.gasPrice === undefined) {
    throw new BuildMismatch('a plan with transactions has no gas price');
  }
  return { ok: true, pending: buildPending(work, receiver, other, plan.txs, plan.gasPrice, base), skipped: plan.skipped };
}

export function prepareCollect(o: SetObservation, floor: bigint | null, amounts?: Amounts, held?: readonly string[]): Prepared {
  const r = o.receiver.address;
  const plan = planCollect(floor, r, o.receiver, o.gate, o.gasPrice, o.wallets.map(w => ({ obs: w.obs, movnAtH: w.movnAtH })), amounts, held);
  return fromPlan('collect', r, null, plan, baseOf(o));
}

export function prepareRegister(
  o: SetObservation,
  floor: bigint | null,
  freeSlots: number,
  inOtherSet: (wallet: string) => boolean,
): Prepared {
  const r = o.receiver.address;
  const wallets = o.wallets.map(w => ({ obs: w.obs, inOtherSet: inOtherSet(w.obs.wallet), bnbAtH: w.bnbAtH }));
  return fromPlan('register', r, null, planRegister(floor, r, o.receiver, o.gasPrice, freeSlots, wallets), baseOf(o));
}

// A revoke of the spender the observation was read against.
// setReceiver: the receiver of the set being revoked, which tops up wallets
// short of BNB; it must be that spender. null for a lost receiver or any other
// spender: nothing is topped up and such wallets are left out as needs-bnb.
export function prepareRevoke(o: SetObservation, floor: bigint | null, mode: { setReceiver: string | null }): Prepared {
  const spender = o.receiver.address;
  const funded = mode.setReceiver !== null;
  if ((funded && !sameAddress(mode.setReceiver as string, spender)) || !o.wallets.every(w => sameAddress(w.obs.spender, spender))) {
    return { ok: false, stop: 'wrong-subject', skipped: [] };
  }
  const wallets = o.wallets.map(w => ({ obs: w.obs, bnbAtH: w.bnbAtH }));
  const plan = planRevoke(floor, funded ? o.receiver : null, o.gasPrice, wallets);
  return fromPlan('revoke', funded ? spender : null, spender, plan, baseOf(o));
}

// The id of the batch's i-th transaction in the executor, counted over the
// whole batch even when some were left unsigned.
export const txId = (i: number) => `tx-${i}`;

// Only signatures that attach to the kept batch become executor input. A
// transaction left unsigned is not in it; the ids still count the whole batch.
export function executorInput(pending: Pending, signed: { batchHash: Uint8Array; signatures: (EvmSignature | null)[] }): SignedTx[] {
  const k = kept.get(pending);
  if (!k) {
    throw new BuildMismatch('not a batch this app built');
  }
  const { view, finals } = attachBundle(k.bundle, signed);
  return view.items.flatMap((item, i) => {
    const final = finals[i];
    if (final === null) {
      return [];
    }
    const tx: SignedTx = { id: txId(i), sender: item.from, nonce: item.nonce, raw: final.raw };
    if (item.kind === 'approve' || item.kind === 'revoke') {
      const top = view.items.findIndex(t => t.kind === 'topup' && sameAddress(t.wallet, item.wallet));
      if (top >= 0) {
        tx.dependsOn = txId(top);
      }
    }
    return [tx];
  });
}

// The H the kept batch was read at, as kept inside (for the session floor).
export function pendingBase(pending: Pending): Basis | null {
  const k = kept.get(pending);
  if (!k) {
    throw new BuildMismatch('not a batch this app built');
  }
  return k.base ? { ...k.base } : null;
}
