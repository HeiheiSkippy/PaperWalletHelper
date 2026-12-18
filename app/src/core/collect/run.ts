import { TxState } from './txState';

export type RunTx = {
  id: string;
  sender: string;
  nonce: bigint;
  dependsOn?: string; // id of the top-up this transaction needs
  state: TxState;
};

export type InFlight = { runId: number; txId: string; attempt: number };

export type RunFlags = {
  runId: number;
  foreground: boolean;
  // Set once the app left the screen; cleared only by the resume button.
  leftScreen: boolean;
  ended: boolean;
  crashed: boolean;
  // The one submission request out, kept apart from transaction states:
  // a lookup may raise a state while the request is still open.
  inFlight: InFlight | null;
  // Unsent raw transactions are still in memory.
  rawKept: boolean;
  // First-submission nonce check per sender, filled just before sending.
  nonceCheck: Map<string, NonceCheck>;
  // Senders another run still has transactions out for, outcome not settled.
  otherRuns?: ReadonlySet<string>;
};

export type NonceCheck = 'ok' | 'mismatch' | 'unread';

// What one node said of a sender's nonces; null where it gave no answer.
export type NonceAnswer = { latest: bigint | null; pending: bigint | null } | null;

const sameSenderDone = (t: TxState) =>
  t.status === 'accepted' ||
  t.status === 'included-ok' ||
  t.status === 'included-fail' ||
  t.status === 'final-ok' ||
  t.status === 'final-fail' ||
  t.status === 'superseded';

const topupDone = (t: TxState) => t.status === 'included-ok' || t.status === 'final-ok';


const isFirstOfSender = (txs: RunTx[], tx: RunTx) =>
  !txs.some(t => t.sender === tx.sender && t.nonce < tx.nonce);

// Whether every blocking condition of an unsent transaction is cleared,
// ignoring the screen state. Every earlier nonce of the sender counts, so a
// block that started further back is never cut by a later accepted one.
export function unblocked(txs: RunTx[], tx: RunTx): boolean {
  if (tx.state.status !== 'unsent') {
    return false;
  }
  for (const t of txs) {
    if (t.sender === tx.sender && t.nonce < tx.nonce && !sameSenderDone(t.state)) {
      return false;
    }
  }
  if (tx.dependsOn !== undefined) {
    const dep = txs.find(t => t.id === tx.dependsOn);
    if (!dep || !topupDone(dep.state)) {
      return false;
    }
    // A block further back on the top-up's sender still holds; only the
    // direct top-up needs a success receipt.
    if (txs.some(t => t.sender === dep.sender && t.nonce < dep.nonce && !sameSenderDone(t.state))) {
      return false;
    }
  }
  return true;
}

// Run-wide stops: 1, 4 and 5 of 6.2.
export function runStopped(txs: RunTx[], flags: RunFlags): boolean {
  if (flags.ended || flags.crashed) {
    return true;
  }
  for (const tx of txs) {
    if (tx.state.status !== 'unsent' || !isFirstOfSender(txs, tx)) {
      continue;
    }
    const check = flags.nonceCheck.get(tx.sender);
    if (check === 'mismatch' || check === 'unread') {
      return true;
    }
  }
  return false;
}

// The one transaction to submit now, or null. Never two requests at once.
// The same reasons the screen shows decide it, so the two cannot disagree.
export function nextToSend(txs: RunTx[], flags: RunFlags): RunTx | null {
  return txs.find(t => waitReason(txs, t, flags) === 'send') ?? null;
}

// The transaction whose turn it is, counting a first transaction that only
// waits for its sender's nonce check: the executor checks that one sender
// right before submitting it.
export function nextCandidate(txs: RunTx[], flags: RunFlags): RunTx | null {
  return txs.find(t => ['send', 'check'].includes(waitReason(txs, t, flags))) ?? null;
}

// Whether the same signed bytes of an unknown transaction may go once more.
// The caller knows that no node has it; here are the run's own
// conditions, the same as for a first submission.
export function canResend(txs: RunTx[], tx: RunTx, flags: RunFlags): boolean {
  if (tx.state.status !== 'unknown' || runStopped(txs, flags) || !flags.rawKept || !flags.foreground || flags.leftScreen) {
    return false;
  }
  if (flags.inFlight !== null || flags.otherRuns?.has(tx.sender) || txs.some(t => t.state.status === 'maybe')) {
    return false;
  }
  if (txs.some(t => t.sender === tx.sender && t.nonce < tx.nonce && !sameSenderDone(t.state))) {
    return false;
  }
  const dep = txs.find(t => t.id === tx.dependsOn);
  return tx.dependsOn === undefined || (dep !== undefined && topupDone(dep.state));
}

// Senders whose first transaction is about to go and still needs the 7.3 check.
export function needsNonceCheck(txs: RunTx[], flags: RunFlags): string[] {
  const out: string[] = [];
  for (const t of txs) {
    if (unblocked(txs, t) && isFirstOfSender(txs, t) && !flags.nonceCheck.has(t.sender) && !out.includes(t.sender)) {
      out.push(t.sender);
    }
  }
  return out;
}

// 7.3 over every node that answered; at least two must answer both. Half an
// answer still counts when it shows the nonce taken.
export function firstSubmitCheck(
  tx: Pick<RunTx, 'sender' | 'nonce'>,
  answers: NonceAnswer[],
): NonceCheck {
  const got = answers.flatMap(a => (a && a.latest !== null && a.pending !== null ? [{ latest: a.latest, pending: a.pending }] : []));
  if (got.length < 2) {
    return 'unread';
  }
  if (answers.some(a => [a?.latest, a?.pending].some(n => typeof n === 'bigint' && n > tx.nonce))) {
    return 'mismatch';
  }
  // The nonce came from a finalized block, so a lower answer is a node that is
  // behind, not another transaction: not sent, but asked again.
  return got.some(a => a.latest < tx.nonce || a.pending < tx.nonce) ? 'unread' : 'ok';
}

// A finished request frees the slot only if the slot is still its own: a late
// end of an older request must not free a newer one.
export function release(flags: RunFlags, owner: InFlight): RunFlags {
  const f = flags.inFlight;
  if (!f || f.runId !== owner.runId || f.txId !== owner.txId || f.attempt !== owner.attempt) {
    return flags;
  }
  return { ...flags, inFlight: null };
}

// The resume button: checks made before leaving the screen are stale.
export function resume(flags: RunFlags): RunFlags {
  return { ...flags, leftScreen: false, nonceCheck: new Map() };
}

// Why an unsent transaction is not going out now, from the same
// conditions unblocked() and nextToSend() use. 'held' and 'topup-held' will
// not clear by waiting alone unless a lookup raises what holds them.
export type Wait =
  | 'sent' // not unsent any more
  | 'send' // next in line
  | 'queued' // an earlier nonce of the sender is still on its way
  | 'held' // an earlier nonce of the sender is unclear or refused
  | 'topup' // its top-up has no success receipt yet
  | 'topup-held' // its top-up failed, is unclear or refused, or is itself held
  | 'nonce' // the first-submission check of the sender failed
  | 'stopped' // the run ended or stopped
  | 'left-screen' // waits for the resume button
  | 'other-run' // another run of this session has a transaction of the sender out
  | 'check' // its sender's nonce is checked right before it goes
  | 'slot'; // free to go once the request that is out ends

const isHeld = (t: TxState) => t.status === 'unknown' || t.status === 'refused';
const topupLost = (t: TxState) =>
  t.status === 'unknown' ||
  t.status === 'refused' ||
  t.status === 'included-fail' ||
  t.status === 'final-fail' ||
  t.status === 'superseded';

export function waitReason(txs: RunTx[], tx: RunTx, flags: RunFlags, depth = 0): Wait {
  if (tx.state.status !== 'unsent') {
    return 'sent';
  }
  if (flags.ended || flags.crashed || !flags.rawKept) {
    return 'stopped';
  }
  const check = flags.nonceCheck.get(tx.sender);
  if (check === 'mismatch' || check === 'unread') {
    return 'nonce';
  }
  if (runStopped(txs, flags)) {
    return 'stopped';
  }
  if (flags.otherRuns?.has(tx.sender)) {
    return 'other-run';
  }
  const before = (of: RunTx) =>
    txs.filter(t => t.sender === of.sender && t.nonce < of.nonce && !sameSenderDone(t.state));
  const chainHeld = (of: RunTx): boolean =>
    before(of).some(t =>
      isHeld(t.state) || (t.state.status === 'unsent' && depth < txs.length && ['held', 'topup-held'].includes(waitReason(txs, t, flags, depth + 1))),
    );
  if (chainHeld(tx)) {
    return 'held';
  }
  if (tx.dependsOn !== undefined) {
    const dep = txs.find(t => t.id === tx.dependsOn);
    // A hold further back on the top-up's sender holds this one too, even
    // while the top-up itself shows a success receipt.
    if (!dep || topupLost(dep.state) || chainHeld(dep)) {
      return 'topup-held';
    }
  }
  if (before(tx).length > 0) {
    return 'queued';
  }
  if (tx.dependsOn !== undefined) {
    const dep = txs.find(t => t.id === tx.dependsOn)!;
    if (!topupDone(dep.state) || before(dep).length > 0) {
      return 'topup';
    }
  }
  if (!flags.foreground || flags.leftScreen) {
    return 'left-screen';
  }
  if (flags.inFlight !== null || txs.some(t => t.state.status === 'maybe')) {
    return 'slot';
  }
  if (isFirstOfSender(txs, tx) && flags.nonceCheck.get(tx.sender) !== 'ok') {
    return 'check';
  }
  return 'send';
}

// Whether what is unsent can never go, once no outcome is open any more (9-8,
// 9-9): it waits for a refused or failed transaction, or for a nonce that
// another transaction took. A nonce that was only not read is asked again.
export function nothingCanGo(txs: RunTx[], flags: RunFlags): boolean {
  if (flags.ended || flags.crashed || flags.inFlight !== null) {
    return false;
  }
  return txs.filter(t => t.state.status === 'unsent').every(t => {
    const wait = waitReason(txs, t, flags);
    return wait === 'held' || wait === 'topup-held' || wait === 'stopped' ||
      (wait === 'nonce' && flags.nonceCheck.get(t.sender) === 'mismatch');
  });
}

export function showResumeButton(txs: RunTx[], flags: RunFlags): boolean {
  if (!flags.leftScreen || flags.ended || flags.crashed || !flags.rawKept || flags.inFlight !== null) {
    return false;
  }
  return txs.some(t => unblocked(txs, t));
}
