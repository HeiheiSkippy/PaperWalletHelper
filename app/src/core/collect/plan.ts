import { BasisProblem, checkBasis } from './finality';
import {
  MAX_GAS_PRICE,
  SET_SIZE,
  TOKEN_GAS_LIMIT,
  TOPUP_FILL,
  TOPUP_GAS_LIMIT,
} from './limits';
import { Basis } from './finality';
import {
  LatestProblem,
  PoolRead,
  Read,
  WalletObservation,
  WalletView,
  basesOf,
  checkLatest,
  isAbout,
  latestOf,
  observationAbout,
  viewWallet,
} from './walletView';

export const MOVN_ADDRESS = '0x200b63AA750c901892d4DCf82439860F9C270274';

export type ReceiverObservation = {
  address: string;
  nonceAtH: Read<bigint>;
  nonceLatest: Read<bigint>;
  bnbLatest: Read<bigint>;
  pool: PoolRead; // R's own waiting transactions
};

// MOVN's pause and blacklist, read at H, with the addresses whose
// blacklist entry was actually read.
export type MovnGate = Read<{ paused: boolean; blocked: string[]; checked: string[] }>;

export type PlanStop =
  | 'gas-price' // node gas price above what the signer accepts
  | 'receiver-unconfirmed'
  | 'receiver-waiting'
  | 'receiver-blocked'
  | 'receiver-bnb' // less BNB than R may have to pay
  | 'over-balance' // an amount asked for is above the wallet's balance
  | 'movn-paused'
  | 'unreadable'
  | 'nothing'
  | 'missing-basis'
  | 'wrong-subject'
  | 'gate-incomplete'
  | BasisProblem
  | LatestProblem;

export type Skip =
  | WalletView
  | 'empty'
  | 'zeroed' // the user set its amount to 0
  | 'over-balance'
  | 'balance-unreadable'
  | 'in-other-set'
  | 'full'
  | 'already'
  | 'needs-bnb'
  | 'busy' // a transaction of this session is out for it (the session adds this)
  | 'blocked';

export type Skipped = { address: string; why: Skip }[];

export type PlannedTx =
  | { kind: 'topup'; sender: 'R'; to: string; amount: bigint; nonce: bigint }
  | { kind: 'approve'; sender: string; nonce: bigint; dependsOnTopup: boolean }
  | { kind: 'revoke'; sender: string; nonce: bigint; dependsOnTopup: boolean }
  | { kind: 'collect'; sender: 'R'; from: string; amount: bigint; nonce: bigint };

// What R may have to pay at most, and what it has.
export type ReceiverCost = { topups: bigint; fee: bigint; have: bigint };

// A stop keeps what was skipped and why, so the screen can still say which
// wallet needs BNB or could not be read. short comes with 'receiver-bnb' only:
// what the screen shows of a batch that is not made.
export type Plan =
  | { ok: false; stop: PlanStop; skipped: Skipped; short?: { cost: ReceiverCost; txs: PlannedTx[] } }
  | { ok: true; txs: PlannedTx[]; skipped: Skipped; gasPrice?: bigint };

const stop = (s: PlanStop, skipped: Skipped = []): Plan => ({ ok: false, stop: s, skipped });

// Every read at H behind a plan must come from one node, one block, not older
// than what this session already saw. The bases travel with the values.
function basisStop(reads: Read<unknown>[], floor: bigint | null): PlanStop | null {
  const bases = basesOf(reads);
  if (bases === null) {
    return 'missing-basis';
  }
  return checkBasis(bases, floor);
}

const atH = (o: WalletObservation): Read<unknown>[] => [o.nonceAtH, o.allowanceAtH];

// Every read at H must be about the address it stands for: a value read for
// another wallet, or another kind of value, must not slip into a plan.
const subjectsOk = (checks: boolean[]) => checks.every(Boolean);

// The latest side of every observation behind a plan, against the plan's H.
function latestStop(
  reads: Read<unknown>[],
  observations: WalletObservation[],
  receiver: ReceiverObservation | null,
): PlanStop | null {
  const bases = basesOf(reads);
  const h: Basis | null = bases && bases.length > 0 ? bases[0] : null;
  const items = observations.flatMap(o => latestOf(o).items);
  const pools = observations.flatMap(o => latestOf(o).pools);
  if (receiver) {
    items.push({ read: receiver.nonceLatest, kind: 'nonce', address: receiver.address });
    items.push({ read: receiver.bnbLatest, kind: 'bnb', address: receiver.address });
    pools.push({ pool: receiver.pool, wallet: null, receiver: receiver.address });
  }
  return checkLatest(items, pools, h);
}

function gasCheck(gasPrice: Read<bigint>): PlanStop | bigint {
  if (!gasPrice.ok || gasPrice.value <= 0n) {
    return 'unreadable';
  }
  return gasPrice.value > MAX_GAS_PRICE ? 'gas-price' : gasPrice.value;
}

// The receiver's nonce must be settled and nothing of its own may be waiting.
function receiverNonce(r: ReceiverObservation): bigint | PlanStop {
  if (!r.nonceAtH.ok || !r.nonceLatest.ok) {
    return 'unreadable';
  }
  if (r.nonceLatest.value !== r.nonceAtH.value) {
    return 'receiver-unconfirmed';
  }
  if (r.pool.txs.length > 0) {
    return 'receiver-waiting';
  }
  if (!r.pool.complete) {
    return 'unreadable';
  }
  return r.nonceAtH.value;
}

// R must hold the most that its own transactions in the plan can cost; only
// for plans that send from R.
function receiverBnbStop(r: ReceiverObservation, txs: PlannedTx[], price: bigint, skipped: Skipped): Plan | null {
  const topups = txs.reduce((sum, t) => sum + (t.kind === 'topup' ? t.amount : 0n), 0n);
  const gas = txs.reduce((sum, t) => sum + (t.kind === 'topup' ? TOPUP_GAS_LIMIT : t.kind === 'collect' ? TOKEN_GAS_LIMIT : 0n), 0n);
  if (!r.bnbLatest.ok) {
    return stop('unreadable', skipped);
  }
  const cost = { topups, fee: gas * price, have: r.bnbLatest.value };
  return cost.have < cost.topups + cost.fee ? { ok: false, stop: 'receiver-bnb', skipped, short: { cost, txs } } : null;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type CollectWallet = { obs: WalletObservation; movnAtH: Read<bigint> };

// Amounts the user changed, by lower-case address; the rest go in full.
export type Amounts = ReadonlyMap<string, bigint>;

// Which wallets a collect takes and how much. The group total on screen uses
// the same choice, so the two cannot disagree.
export function pickCollect(
  blocked: string[],
  wallets: CollectWallet[],
  amounts: Amounts = new Map(),
  // Wallets with a transaction of this session whose outcome is not known.
  held: readonly string[] = [],
): { picks: { address: string; amount: bigint }[]; skipped: Skipped } {
  const picks: { address: string; amount: bigint }[] = [];
  const skipped: Skipped = [];
  // A key that matches no wallet would leave that wallet's full balance in.
  for (const [address, amount] of amounts) {
    if (amount < 0n || !wallets.some(w => w.obs.wallet.toLowerCase() === address)) {
      throw new Error('an amount that fits no wallet');
    }
  }
  for (const w of wallets) {
    const address = w.obs.wallet;
    const view = viewWallet(w.obs);
    const asked = amounts.get(address.toLowerCase());
    if (blocked.some(x => same(x, address))) {
      skipped.push({ address, why: 'blocked' });
    } else if (held.some(x => same(x, address))) {
      skipped.push({ address, why: 'busy' });
    } else if (view !== 'approved') {
      skipped.push({ address, why: view });
    } else if (!w.movnAtH.ok) {
      skipped.push({ address, why: 'balance-unreadable' });
    } else if (w.movnAtH.value <= 0n) {
      skipped.push({ address, why: 'empty' });
    } else if (asked === 0n) {
      skipped.push({ address, why: 'zeroed' });
    } else if (asked !== undefined && asked > w.movnAtH.value) {
      skipped.push({ address, why: 'over-balance' });
    } else {
      picks.push({ address, amount: asked ?? w.movnAtH.value });
    }
  }
  return { picks, skipped };
}

export function planCollect(
  floor: bigint | null,
  receiverAddress: string,
  receiver: ReceiverObservation,
  gate: MovnGate,
  gasPrice: Read<bigint>,
  wallets: CollectWallet[],
  amounts?: Amounts,
  held?: readonly string[],
): Plan {
  if (wallets.length > SET_SIZE) {
    throw new Error('a set holds at most ten wallets');
  }
  if (wallets.some(w => !same(w.obs.spender, receiverAddress)) || !same(receiver.address, receiverAddress)) {
    throw new Error('allowances must be read against this receiver');
  }
  const b = basisStop([receiver.nonceAtH, gate, ...wallets.flatMap(w => [...atH(w.obs), w.movnAtH])], floor);
  if (b) {
    return stop(b);
  }
  if (!subjectsOk([
    isAbout(receiver.nonceAtH, 'nonce', receiverAddress),
    isAbout(gate, 'gate', MOVN_ADDRESS),
    ...wallets.flatMap(w => [observationAbout(w.obs), isAbout(w.movnAtH, 'movn', w.obs.wallet)]),
  ])) {
    return stop('wrong-subject');
  }
  const lt = latestStop([receiver.nonceAtH, ...wallets.flatMap(w => atH(w.obs))], wallets.map(w => w.obs), receiver);
  if (lt) {
    return stop(lt);
  }
  if (!gate.ok) {
    return stop('unreadable');
  }
  // Every address in the plan must have had its blacklist entry read.
  const checked = gate.value.checked;
  if (![receiverAddress, ...wallets.map(w => w.obs.wallet)].every(a => checked.some(c => same(c, a)))) {
    return stop('gate-incomplete');
  }
  if (gate.value.paused) {
    return stop('movn-paused');
  }
  if (gate.value.blocked.some(x => same(x, receiverAddress))) {
    return stop('receiver-blocked');
  }
  const price = gasCheck(gasPrice);
  if (typeof price !== 'bigint') {
    return stop(price);
  }
  const start = receiverNonce(receiver);
  if (typeof start !== 'bigint') {
    return stop(start);
  }
  const { picks, skipped } = pickCollect(gate.value.blocked, wallets, amounts, held);
  if (skipped.some(s => s.why === 'over-balance')) {
    return stop('over-balance', skipped);
  }
  if (picks.length === 0) {
    return stop('nothing', skipped);
  }
  const txs: PlannedTx[] = picks.map((p, i) => ({ kind: 'collect', sender: 'R', from: p.address, amount: p.amount, nonce: start + BigInt(i) }));
  return receiverBnbStop(receiver, txs, price, skipped) ?? { ok: true, txs, skipped, gasPrice: price };
}

export type ApproveWallet = { obs: WalletObservation; inOtherSet: boolean; bnbAtH: Read<bigint> };

function topupFor(bnb: bigint, gasPrice: bigint): bigint {
  const call = TOKEN_GAS_LIMIT * gasPrice;
  const fill = call > TOPUP_FILL ? call : TOPUP_FILL;
  return bnb < call ? fill - bnb : 0n;
}

type Pick = { address: string; nonce: bigint; fill: bigint };

// Shared tail of registration and revoke: top-ups from R first, then the wallets' own calls.
function assemble(
  kind: 'approve' | 'revoke',
  picks: Pick[],
  receiver: ReceiverObservation | null,
  skipped: Skipped,
  price: bigint,
  basis: { reads: Read<unknown>[]; floor: bigint | null },
): Plan {
  const needTopup = picks.some(p => p.fill > 0n);
  let start = 0n;
  if (needTopup) {
    if (!receiver) {
      throw new Error('top-ups need the receiver');
    }
    // Only a plan with a top-up sends from R, so only then R's reads join the
    // basis and R's nonce must be settled.
    const b = basisStop([receiver.nonceAtH, ...basis.reads], basis.floor);
    if (b) {
      return stop(b, skipped);
    }
    if (!isAbout(receiver.nonceAtH, 'nonce', receiver.address)) {
      return stop('wrong-subject', skipped);
    }
    const lt = latestStop([receiver.nonceAtH, ...basis.reads], [], receiver);
    if (lt) {
      return stop(lt, skipped);
    }
    const n = receiverNonce(receiver);
    if (typeof n !== 'bigint') {
      return stop(n, skipped);
    }
    start = n;
  }
  const topups: PlannedTx[] = [];
  const main: PlannedTx[] = [];
  for (const p of picks) {
    if (p.fill > 0n) {
      topups.push({ kind: 'topup', sender: 'R', to: p.address, amount: p.fill, nonce: start + BigInt(topups.length) });
    }
    main.push({ kind, sender: p.address, nonce: p.nonce, dependsOnTopup: p.fill > 0n });
  }
  const txs = [...topups, ...main];
  const short = receiver && needTopup ? receiverBnbStop(receiver, txs, price, skipped) : null;
  return short ?? { ok: true, txs, skipped, gasPrice: price };
}

export function planRegister(
  floor: bigint | null,
  receiverAddress: string,
  receiver: ReceiverObservation,
  gasPrice: Read<bigint>,
  freeSlots: number,
  wallets: ApproveWallet[],
): Plan {
  if (wallets.some(w => !same(w.obs.spender, receiverAddress)) || !same(receiver.address, receiverAddress)) {
    throw new Error('allowances must be read against this receiver');
  }
  const skipped: Skipped = [];
  const candidates: ApproveWallet[] = [];
  let slots = freeSlots;
  for (const w of wallets) {
    const address = w.obs.wallet;
    const view = viewWallet(w.obs);
    if (w.inOtherSet) {
      skipped.push({ address, why: 'in-other-set' });
    } else if (view === 'approved') {
      // Already unlimited: joins the set without a signature.
      skipped.push({ address, why: slots > 0 ? 'already' : 'full' });
      slots--;
    } else if (view !== 'none' && view !== 'limited') {
      skipped.push({ address, why: view });
    } else if (!w.obs.nonceAtH.ok || !w.bnbAtH.ok) {
      skipped.push({ address, why: 'unreadable' });
    } else if (slots <= 0) {
      skipped.push({ address, why: 'full' });
    } else {
      slots--;
      candidates.push(w);
    }
  }
  const reads = wallets.flatMap(w => [...atH(w.obs), w.bnbAtH]);
  const b = basisStop(reads, floor);
  if (b) {
    return stop(b, skipped);
  }
  if (!subjectsOk(wallets.flatMap(w => [observationAbout(w.obs), isAbout(w.bnbAtH, 'bnb', w.obs.wallet)]))) {
    return stop('wrong-subject', skipped);
  }
  const lt = latestStop(reads, wallets.map(w => w.obs), null);
  if (lt) {
    return stop(lt, skipped);
  }
  if (candidates.length === 0) {
    // Joining without a signature needs neither a gas price nor the receiver.
    return skipped.some(s => s.why === 'already') ? { ok: true, txs: [], skipped } : stop('nothing', skipped);
  }
  const price = gasCheck(gasPrice);
  if (typeof price !== 'bigint') {
    return stop(price, skipped);
  }
  const picks = candidates.map(w => ({
    address: w.obs.wallet,
    nonce: (w.obs.nonceAtH as { value: bigint }).value,
    fill: topupFor((w.bnbAtH as { value: bigint }).value, price),
  }));
  return assemble('approve', picks, receiver, skipped, price, { reads, floor });
}

export type RevokeWallet = { obs: WalletObservation; bnbAtH: Read<bigint> };

// receiver is null when the receiver wallet is lost: no top-ups then.
export function planRevoke(
  floor: bigint | null,
  receiver: ReceiverObservation | null,
  gasPrice: Read<bigint>,
  wallets: RevokeWallet[],
): Plan {
  const reads = wallets.flatMap(w => [...atH(w.obs), w.bnbAtH]);
  const b = basisStop(reads, floor);
  if (b) {
    return stop(b);
  }
  if (!subjectsOk(wallets.flatMap(w => [observationAbout(w.obs), isAbout(w.bnbAtH, 'bnb', w.obs.wallet)]))) {
    return stop('wrong-subject');
  }
  const lt = latestStop(reads, wallets.map(w => w.obs), null);
  if (lt) {
    return stop(lt);
  }
  const price = gasCheck(gasPrice);
  if (typeof price !== 'bigint') {
    return stop(price);
  }
  const skipped: Skipped = [];
  const picks: Pick[] = [];
  for (const w of wallets) {
    const address = w.obs.wallet;
    const view = viewWallet(w.obs);
    if (view === 'none') {
      skipped.push({ address, why: 'none' });
    } else if (view !== 'approved' && view !== 'limited') {
      skipped.push({ address, why: view });
    } else if (!w.obs.nonceAtH.ok || !w.bnbAtH.ok) {
      skipped.push({ address, why: 'unreadable' });
    } else {
      const fill = topupFor(w.bnbAtH.value, price);
      if (fill > 0n && receiver === null) {
        skipped.push({ address, why: 'needs-bnb' });
      } else {
        picks.push({ address, nonce: w.obs.nonceAtH.value, fill });
      }
    }
  }
  return picks.length === 0 ? stop('nothing', skipped) : assemble('revoke', picks, receiver, skipped, price, { reads, floor });
}
