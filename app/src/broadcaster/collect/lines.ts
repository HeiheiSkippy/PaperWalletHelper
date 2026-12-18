// What the collect screens say of a run, a batch and a wallet, worked out
// apart from the drawing.
import { sameAddress } from '../../core/address';
import { txId } from '../../core/collect/build';
import type { BundleView } from '../../core/collect/bundle';
import type { SignedTx } from '../../core/collect/executor';
import { MAX_ALLOWANCE } from '../../core/collect/limits';
import type { SetObservation } from '../../core/collect/observe';
import { PlanStop, ReceiverCost, Skipped } from '../../core/collect/plan';
import type { CollectSet } from '../../core/collect/setStore';
import { WalletObservation, WalletView, settledWithoutAllowance, viewWallet } from '../../core/collect/walletView';
import { CollectDesk, Look, Run, isWaiting } from './desk';

export type LineState =
  | 'waiting' // not sent yet
  | 'topup' // its top-up is on its way
  | 'sending' // the submit reply is awaited
  | 'confirming' // sent, not final yet
  | 'ok'
  | 'failed'
  | 'check' // the outcome is not known
  | 'unsent' // the run ended before it was sent
  | 'not-signed'; // left out on the signer

// again: revoked, and approved again since.
export type Cause = 'topup' | 'node' | 'unknown' | 'taken' | 'again';

// What became of the top-up of a wallet, told where its own transaction does
// not show it: not signed for, or never sent.
export type Fill = 'waiting' | 'ok' | 'failed' | 'check' | 'unsent';

export type Line = { n: number; wallet: string; amount: bigint; state: LineState; cause?: Cause; hash: string | null; fill?: Fill };

// The wallets of a batch whose own transaction came back unsigned.
export const notSigned = (view: BundleView, signed: readonly SignedTx[]): string[] =>
  view.items.flatMap((item, i) => (item.kind === 'topup' || signed.some(x => x.id === txId(i)) ? [] : [item.wallet]));

type Txs = ReturnType<Run['view']>['txs'];

// By its id: the executor has no transaction for what was not signed.
const txAt = (txs: Txs, i: number) => txs.find(t => t.id === txId(i));

function fillState(status: Txs[number]['state']['status'], ended: boolean): Fill {
  switch (status) {
    case 'final-ok':
      return 'ok';
    case 'refused':
    case 'final-fail':
      return 'failed';
    case 'unsent':
      return ended ? 'unsent' : 'waiting';
    case 'unknown':
    case 'superseded':
      return 'check';
    default:
      return ended ? 'check' : 'waiting';
  }
}

export function runLines(run: Run): Line[] {
  const v = run.view();
  const ended = run.finished;
  return run.wallets.map((wallet, i): Line => {
    const own = run.items.findIndex(t => t.kind !== 'topup' && sameAddress(t.wallet, wallet));
    const top = run.items.findIndex(t => t.kind === 'topup' && sameAddress(t.wallet, wallet));
    const tx = txAt(v.txs, own);
    const fill = top < 0 ? undefined : txAt(v.txs, top);
    const base = { n: i + 1, wallet, amount: run.items[own].amount, ...(fill && { fill: fillState(fill.state.status, ended) }) };
    if (!tx) {
      return { ...base, state: 'not-signed', hash: null };
    }
    const line = { ...base, hash: tx.state.status === 'unsent' ? null : tx.hash };
    switch (tx.state.status) {
      case 'final-ok': {
        const left = run.kind === 'revoke' ? run.allowances.get(wallet.toLowerCase())?.left ?? null : 0n;
        if (left === null) {
          return ended ? { ...line, state: 'check', cause: 'unknown' } : { ...line, state: 'confirming' };
        }
        return left === 0n ? { ...line, state: 'ok' } : { ...line, state: 'failed', cause: 'again' };
      }
      case 'final-fail':
        return { ...line, state: 'failed', cause: 'unknown' };
      case 'refused':
        return { ...line, state: 'failed', cause: 'node' };
      case 'superseded':
        return ended ? { ...line, state: 'check', cause: v.settled ? 'taken' : 'unknown' } : { ...line, state: 'confirming' };
      case 'unknown':
        return { ...line, state: 'check', cause: 'unknown' };
      case 'maybe':
        return ended ? { ...line, state: 'check', cause: 'unknown' } : { ...line, state: 'sending' };
      case 'accepted':
      case 'included-ok':
      case 'included-fail':
        return ended ? { ...line, state: 'check', cause: 'unknown' } : { ...line, state: 'confirming' };
      case 'unsent':
        break;
    }
    if (!fill) {
      return { ...line, state: ended ? 'unsent' : 'waiting' };
    }
    switch (fill.state.status) {
      case 'refused':
        return { ...line, state: 'failed', cause: 'node', hash: null };
      case 'final-fail':
        return { ...line, state: 'failed', cause: 'topup', hash: fill.hash };
      case 'unsent':
        return { ...line, state: ended ? 'unsent' : 'waiting' };
      case 'included-ok':
      case 'final-ok':
        // Its approval follows at once, unless the run waits for the button.
        return { ...line, state: ended ? 'unsent' : v.leftScreen ? 'waiting' : 'topup' };
      default:
        return { ...line, state: ended ? 'unsent' : 'topup' };
    }
  });
}

export type Notice =
  | { kind: 'left-screen' }
  | { kind: 'offline' }
  | { kind: 'unread'; n: number | null } // n: the 10mo wallet, null for the receiver
  | { kind: 'unclear'; n: number } // holds the ones after it
  | null;

function walletNumber(run: Run, address: string | null): number | null {
  const i = address === null ? -1 : run.wallets.findIndex(w => sameAddress(w, address));
  return i < 0 ? null : i + 1;
}

// The one thing to say above the list while the run goes on.
export function runNotice(run: Run): Notice {
  const v = run.view();
  if (v.leftScreen && v.txs.some(t => t.state.status === 'unsent' || t.state.status === 'unknown')) {
    return { kind: 'left-screen' };
  }
  if (v.reach === 'unreachable' || v.pause === 'no-node') {
    return { kind: 'offline' };
  }
  if (v.pause === 'nonce-unread') {
    return { kind: 'unread', n: walletNumber(run, v.pauseSender) };
  }
  const held = v.txs.some(t => t.wait === 'held' || t.wait === 'topup-held');
  const at = run.items.findIndex((_, i) => txAt(v.txs, i)?.state.status === 'unknown');
  return held && at >= 0 ? { kind: 'unclear', n: walletNumber(run, run.items[at].wallet) ?? 0 } : null;
}

// An earlier transaction may have revoked it, or it could not be read.
export const unsure = (why: Skipped[number]['why']) => why !== 'needs-bnb' && why !== 'limited' && why !== 'approved';

export type Summary = {
  ok: number;
  failed: number;
  check: number;
  unsent: number;
  notSigned: number;
  // Of a revoke, wallets left out before signing: those that keep their
  // approval, and those of which that is not known.
  leftOut: number;
  unsure: number;
  complete: boolean;
  // Another transaction had taken the next nonce of the receiver (null) or of
  // a 10mo wallet (its number); undefined when that did not end the run.
  taken?: number | null;
  // The wallets a new batch may take up again.
  again: string[];
};

export function runSummary(run: Run): Summary {
  const lines = runLines(run);
  const count = (s: LineState) => lines.filter(l => l.state === s).length;
  const v = run.view();
  const out: Summary = {
    ok: count('ok'),
    failed: count('failed'),
    check: count('check'),
    unsent: count('unsent'),
    notSigned: count('not-signed'),
    leftOut: run.skipped.filter(s => !unsure(s.why)).length,
    unsure: run.skipped.filter(s => unsure(s.why)).length,
    complete: lines.every(l => l.state === 'ok') && run.skipped.length === 0,
    again: lines.filter(l => l.state === 'failed' || l.state === 'unsent').map(l => l.wallet),
  };
  return v.pause === 'nonce-mismatch' ? { ...out, taken: walletNumber(run, v.pauseSender) } : out;
}

// What to offer once a revoke is complete, judged on a reading of its
// group made after it. null: nothing, or not read yet.
export function revokeOffer(run: Run, set: CollectSet | null, look: Look | null, floor: bigint | null): 'group' | 'wallet' | null {
  const has = (w: string) => set!.wallets.some(x => sameAddress(x, w));
  if (run.kind !== 'revoke' || !set || set.id !== run.setId || !run.wallets.every(has) || !runSummary(run).complete) {
    return null;
  }
  if (!look || look.state === 'loading') {
    return null;
  }
  const { obs } = look;
  const fresh = obs !== null && (floor === null || obs.base.H.number >= floor);
  if (fresh && set.wallets.every(w => obs.wallets.some(x => sameAddress(x.obs.wallet, w) && settledWithoutAllowance(viewWallet(x.obs))))) {
    return 'group';
  }
  return run.wallets.length === 1 ? 'wallet' : null;
}

// The revoke of this wallet and address this session sent and does not know the
// outcome of; its hash once it went out.
function openRevoke(runs: readonly Run[], wallet: string, spender: string): { hash: string | null } | null {
  for (const run of [...runs].reverse()) {
    const line = sameAddress(run.receiver, spender) ? runLines(run).find(l => sameAddress(l.wallet, wallet)) : undefined;
    if (line && (['waiting', 'topup', 'sending', 'confirming'].includes(line.state) || (line.state === 'check' && line.cause !== 'taken'))) {
      return { hash: line.hash };
    }
  }
  return null;
}

// names: the groups of that collection wallet; none for another address.
export type Given = { spender: string; names: string[]; status: WalletStatus; canRevoke: boolean; hash: string | null };

// What the history shows. unread: collection wallets of which it is not
// known whether they are approved.
export function historyLines(desk: CollectDesk): { given: Given[]; unread: number; isReceiver: boolean } {
  const h = desk.history;
  const out = { given: [] as Given[], unread: 0, isReceiver: h !== null && desk.isReceiver(h.wallet) };
  for (const { spender, names, obs } of h?.reads ?? []) {
    const line = { spender, names, canRevoke: false, hash: null };
    const sent = openRevoke(desk.revokes, h!.wallet, spender);
    if (sent) {
      out.given.push({ ...line, status: 'revoke-waiting', hash: sent.hash });
      continue;
    }
    const o = obs?.wallets[0].obs;
    if (!o) {
      out.unread++;
      continue;
    }
    const about = o.pool.txs.find(x => x.kind === 'revoke-set' || x.kind === 'approve-set');
    const some = [o.allowanceAtH, o.allowanceLatest].some(a => a.ok && a.value > 0n);
    if (about || some) {
      const view = waitingStatus(o);
      const held = desk.busy([h!.wallet]);
      const approved = view === 'approved' || view === 'limited';
      out.given.push({ ...line, status: approved ? (held ? 'other-waiting' : 'approved') : view, canRevoke: approved && !held });
    } else if (!o.allowanceAtH.ok || !o.allowanceLatest.ok || !o.nonceAtH.ok || !o.nonceLatest.ok || !o.pool.complete) {
      out.unread++;
    }
  }
  return out;
}

// The text for a stop of the plan; null when it is shown where it belongs.
export function stopText(stop: PlanStop): string | null {
  switch (stop) {
    case 'gas-price':
      return 'mc.stop.gas';
    case 'receiver-unconfirmed':
    case 'receiver-waiting':
      return 'mc.stop.busy';
    case 'receiver-blocked':
      return 'mc.stop.blocked';
    case 'movn-paused':
      return 'mc.stop.paused';
    case 'unreadable':
      return 'mc.offline';
    case 'nothing':
      return 'mc.stop.nothing';
    case 'receiver-bnb': // with its amounts
    case 'over-balance': // at the amount
      return null;
    default:
      return 'mc.stop.stale';
  }
}

// other-waiting: something is waiting, but no collection of this wallet.
export type WalletStatus = WalletView | 'blocked' | 'other-waiting';

export function waitingStatus(o: WalletObservation): WalletView | 'other-waiting' {
  const view = viewWallet(o);
  return view === 'collect-waiting' && !o.pool.txs.some(x => x.kind === 'collect') ? 'other-waiting' : view;
}

// A 10mo wallet of a group. approval: what stands at the finalized
// block, null where only the work can be told; only 'approved' is joined to the
// collection wallet. work: the transaction still on its way.
export type GroupLine = {
  approval: 'approved' | 'none' | 'limited' | 'blocked' | 'unreadable' | null;
  work: WalletStatus | null;
  movn: bigint | null;
  wbmb: bigint | null;
  bnb: bigint | null;
};

export function groupLine(desk: CollectDesk, receiver: string, obs: SetObservation | null, wallet: string): GroupLine {
  const w = obs?.wallets.find(x => sameAddress(x.obs.wallet, wallet));
  const view = w ? waitingStatus(w.obs) : 'unreadable';
  const waits = view === 'other-waiting' || isWaiting(view);
  const { run } = desk;
  const approving = run?.kind === 'register' && sameAddress(run.receiver, receiver) && run.wallets.some(x => sameAddress(x, wallet));
  const work: WalletStatus | null = openRevoke(desk.revokes, wallet, receiver)
    ? 'revoke-waiting'
    : waits
      ? view
      : desk.busy([wallet])
        ? approving
          ? 'approve-waiting'
          : 'other-waiting'
        : null;
  const out = {
    work,
    movn: w?.movnAtH.ok ? w.movnAtH.value : null,
    wbmb: w?.wbmbAtH.ok ? w.wbmbAtH.value : null,
    bnb: w?.bnbAtH.ok ? w.bnbAtH.value : null,
  };
  if (obs?.gate.ok && obs.gate.value.blocked.some(b => sameAddress(b, wallet))) {
    return { ...out, approval: 'blocked' };
  }
  const atH = w?.obs.allowanceAtH;
  const approved = waits ? atH?.ok === true && atH.value === MAX_ALLOWANCE : view === 'approved';
  if (approved && out.movn !== null) {
    return { ...out, approval: 'approved' };
  }
  return { ...out, approval: work !== null ? null : approved || waits ? 'unreadable' : (view as 'none' | 'limited' | 'unreadable') };
}

// The one state to name a wallet by.
export const lineStatus = (l: GroupLine): WalletStatus => (l.approval === 'blocked' ? 'blocked' : l.work ?? l.approval ?? 'unreadable');

// The BNB to ask for when a registration is short of it.
const ADVISED_PER_WALLET = 10n ** 14n; // 0.0001 BNB
export function askBnb(cost: ReceiverCost, wallets: number): { key: 'mc.reg.advised' | 'mc.reg.gasHigh'; amount: bigint } {
  const need = cost.topups + cost.fee;
  const advised = ADVISED_PER_WALLET * BigInt(wallets);
  return need > advised ? { key: 'mc.reg.gasHigh', amount: need } : { key: 'mc.reg.advised', amount: advised };
}
