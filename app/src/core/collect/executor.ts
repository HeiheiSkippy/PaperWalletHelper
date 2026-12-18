// The executor: signed transactions of
// one or more senders go out in each sender's nonce order, one request at a
// time for the whole run, to one node; the same bytes go again only when no
// node has them; a transaction that needs a
// top-up waits for that top-up's success receipt. Every node is then asked
// about them.
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { nonceSpent } from './finality';
import { aggregate } from './lookup';
import { Nodes } from './nodes';
import { lookupTxs, nonceTakenByAnother } from './observe';
import { quantity } from './rpcParse';
import {
  NonceAnswer,
  RunFlags,
  RunTx,
  Wait,
  canResend,
  firstSubmitCheck,
  nextCandidate,
  nextToSend,
  nothingCanGo,
  release,
  resume,
  waitReason,
} from './run';
import { Inclusion, SubmitReply, TxEvent, TxState, initialTx, nextTx } from './txState';

export type SignedTx = {
  id: string;
  sender: string;
  nonce: bigint;
  raw: string;
  dependsOn?: string; // id of the top-up this transaction needs
};

export type ExecTx = RunTx & { hash: string };

export type ExecTxView = Readonly<
  Omit<ExecTx, 'state'> & {
    state: Readonly<Omit<TxState, 'inclusion'> & { inclusion?: Readonly<Inclusion> }>;
    wait: Wait;
  }
>;

// Why nothing is being submitted now (not the node connection; see reach).
export type Pause = 'nonce-mismatch' | 'nonce-unread' | 'no-node' | null;

// The newest finished observation of the nodes: a lookup or a submit reply.
export type Reach = 'ok' | 'unreachable' | null;

export type ExecView = {
  runId: number;
  txs: readonly ExecTxView[];
  foreground: boolean;
  leftScreen: boolean;
  ended: boolean;
  crashed: boolean;
  // Unsent raw transactions still in memory (false after end()).
  rawHeld: boolean;
  pause: Pause;
  // The sender whose check paused the run.
  pauseSender: string | null;
  reach: Reach;
  // Every transaction is final-*, or another one is known to have its nonce.
  // poll() still looks a superseded one up: a receipt found later wins.
  done: boolean;
  // No outcome is open among the transactions that went out.
  settled: boolean;
  // The highest block that showed one of them, or its nonce spent. What is read
  // for the next batch must not be older. Never goes down.
  seenBlock: bigint | null;
  // Nothing more can go out and no outcome is open; not told while the nodes
  // cannot be reached.
  over: boolean;
};

export type Executor = {
  view(): ExecView;
  // One round: the nonce checks that are due, then at most one submission.
  step(): Promise<void>;
  // Looks up every transaction that went out and is not settled.
  poll(): Promise<void>;
  setForeground(front: boolean): void;
  // The resume button after the screen was left.
  resume(): void;
  // Ends the run: unsent raw transactions are dropped.
  end(): void;
};

const RAW = /^0x([0-9a-f]{2})+$/i;
// A node may keep refusing in words this app does not know; it is not asked for ever.
const MAX_ATTEMPTS = 4;
const isFinal = (t: ExecTx) => t.state.status === 'final-ok' || t.state.status === 'final-fail';

// A copy, so nothing the caller does to it can change what may be submitted.
const copyTx = (t: ExecTx, wait: Wait): ExecTxView => ({
  id: t.id,
  sender: t.sender,
  nonce: t.nonce,
  hash: t.hash,
  dependsOn: t.dependsOn,
  state: { ...t.state, inclusion: t.state.inclusion ? { ...t.state.inclusion } : undefined },
  wait,
});

export class BadInput extends Error {}

// Which senders each run of this session still has a transaction out for
// with the outcome not settled (maybe, unknown or accepted). Another run must
// not submit for them: the node may not show the older one yet, and a
// different transaction with the same nonce could go out. Ending a run
// does not release its senders; only what its lookups learn does. Memory
// only: after a restart the pool lookups and the nonce check are what is left.
export class Claims {
  private by = new Map<object, string[]>();
  set(owner: object, senders: string[]) {
    if (senders.length === 0) {
      this.by.delete(owner);
    } else {
      this.by.set(owner, senders);
    }
  }
  others(owner: object): Set<string> {
    return new Set([...this.by].flatMap(([o, senders]) => (o === owner ? [] : senders)));
  }
}

export const sessionClaims = new Claims();

// Per sender, nonces one apart in input order; ids unique; a dependency
// is a transaction of another sender that depends on nothing; hashes computed here.
function prepare(txs: SignedTx[]): ExecTx[] {
  if (txs.length === 0) {
    throw new BadInput('empty');
  }
  const ids = new Set<string>();
  const last = new Map<string, bigint>();
  const out = txs.map(t => {
    const sender = t.sender.toLowerCase();
    const prev = last.get(sender);
    if (t.nonce < 0n || (prev !== undefined && t.nonce !== prev + 1n)) {
      throw new BadInput('nonce');
    }
    last.set(sender, t.nonce);
    if (ids.has(t.id)) {
      throw new BadInput('id');
    }
    ids.add(t.id);
    if (!RAW.test(t.raw)) {
      throw new BadInput('raw');
    }
    const hash = '0x' + bytesToHex(keccak_256(hexToBytes(t.raw.slice(2))));
    const tx: ExecTx = { id: t.id, sender, nonce: t.nonce, hash, state: initialTx() };
    if (t.dependsOn !== undefined) {
      tx.dependsOn = t.dependsOn;
    }
    return tx;
  });
  for (const t of out) {
    if (t.dependsOn === undefined) {
      continue;
    }
    const dep = out.find(d => d.id === t.dependsOn);
    if (!dep || dep.sender === t.sender || dep.dependsOn !== undefined) {
      throw new BadInput('depends');
    }
  }
  // Waiting runs along earlier nonces of the sender and along dependencies;
  // a loop would hold every transaction in it for ever.
  const waitsFor = (t: ExecTx) => {
    const prev = out.filter(x => x.sender === t.sender && x.nonce === t.nonce - 1n);
    const dep = out.filter(x => x.id === t.dependsOn);
    return [...prev, ...dep];
  };
  const done = new Set<string>();
  const visit = (t: ExecTx, path: Set<string>) => {
    if (path.has(t.id)) {
      throw new BadInput('cycle');
    }
    if (done.has(t.id)) {
      return;
    }
    path.add(t.id);
    waitsFor(t).forEach(x => visit(x, path));
    path.delete(t.id);
    done.add(t.id);
  };
  out.forEach(t => visit(t, new Set()));
  return out;
}

export function createExecutor(runId: number, input: SignedTx[], nodes: Nodes, claims: Claims = sessionClaims): Executor {
  let txs = prepare(input);
  // Superseded transactions whose nonce another transaction is known to have
  // taken. The superseded state alone may only mean that its receipt was asked
  // for too early or from a node that is behind.
  const notFound = new Set<string>();
  // Unknown transactions that every node said, in the last lookup, it does not have.
  const absent = new Set<string>();
  let seenBlock: bigint | null = null;
  const noteBlock = (b: bigint) => {
    seenBlock = seenBlock === null || b > seenBlock ? b : seenBlock;
  };
  const settled = (t: ExecTx) => isFinal(t) || (t.state.status === 'superseded' && notFound.has(t.id));
  const outcomesSettled = () => txs.every(t => ['unsent', 'refused'].includes(t.state.status) || settled(t));
  const me = {};
  const raws = new Map(input.map(t => [t.id, t.raw.toLowerCase()]));
  let flags: RunFlags = {
    runId,
    foreground: true,
    leftScreen: false,
    ended: false,
    crashed: false,
    inFlight: null,
    rawKept: true,
    nonceCheck: new Map(),
  };
  let pause: Pause = null;
  let pauseSender: string | null = null;
  // Observations are numbered when they start; an older one never overwrites a newer one.
  let seen = 0;
  let reach: { seq: number; value: Reach } = { seq: 0, value: null };
  const noteReach = (seq: number, value: Reach) => {
    if (seq > reach.seq) {
      reach = { seq, value };
    }
  };
  let stepping = false;
  let polling = false;
  // Bumped by end() and resume(): an await that started before belongs to an old phase.
  let phase = 0;

  const claim = () => {
    const open = (t: ExecTx) => ['maybe', 'unknown', 'accepted'].includes(t.state.status);
    claims.set(me, txs.filter(open).map(t => t.sender));
  };
  const apply = (id: string, e: TxEvent) => {
    txs = txs.map(t => (t.id === id ? { ...t, state: nextTx(t.state, e) } : t));
    claim();
  };
  // The flags with what other runs hold right now.
  const now = (): RunFlags => ({ ...flags, otherRuns: claims.others(me) });
  // An 'ok' check is only for the submission it was made for.
  const dropUnusedChecks = () => {
    const kept = new Map(flags.nonceCheck);
    for (const [sender, check] of kept) {
      const first = txs.filter(t => t.sender === sender).reduce((a, b) => (b.nonce < a.nonce ? b : a));
      if (check === 'ok' && first.state.status === 'unsent') {
        kept.delete(sender);
      }
    }
    flags = { ...flags, nonceCheck: kept };
  };
  // Stops the run (6.2 5), unless it was ended or has nothing left to send:
  // then only lookups are left, and those are made again.
  const crash = () => {
    if (!flags.ended && txs.some(t => t.state.status === 'unsent')) {
      flags = { ...flags, crashed: true };
    }
  };
  const find = (id: string) => txs.find(t => t.id === id)!;

  async function readNonces(sender: string): Promise<NonceAnswer[]> {
    const out: NonceAnswer[] = [];
    for (let n = 0; n < nodes.count; n++) {
      const l = await nodes.call(n, 'eth_getTransactionCount', [sender, 'latest']);
      const p = await nodes.call(n, 'eth_getTransactionCount', [sender, 'pending']);
      out.push({
        latest: l.kind === 'result' ? quantity(l.value) : null,
        pending: p.kind === 'result' ? quantity(p.value) : null,
      });
    }
    return out;
  }

  async function pickNode(): Promise<number | null> {
    for (let n = 0; n < nodes.count; n++) {
      if (await nodes.ready(n)) {
        return n;
      }
    }
    return null;
  }

  async function stepOnce() {
    const myPhase = phase;
    const current = () => myPhase === phase && !flags.ended && !flags.crashed;
    const candidate = nextCandidate(txs, now());
    if (!candidate) {
      await resendOnce();
      return;
    }
    // Only the sender of the one transaction about to go is checked, and
    // the check is used for that submission only.
    if (waitReason(txs, candidate, now()) === 'check') {
      const answers = await readNonces(candidate.sender);
      if (!current()) {
        return;
      }
      const check = firstSubmitCheck(candidate, answers);
      flags = { ...flags, nonceCheck: new Map(flags.nonceCheck).set(candidate.sender, check) };
      if (check !== 'ok') {
        pauseSender = candidate.sender;
        pause = check === 'mismatch' ? 'nonce-mismatch' : 'nonce-unread';
        return;
      }
    }
    const tx = nextToSend(txs, now());
    if (!tx || tx.id !== candidate.id) {
      return;
    }
    const node = await pickNode();
    // Everything is checked again after the wait.
    if (!current() || nextToSend(txs, now())?.id !== tx.id) {
      return;
    }
    if (node === null) {
      pauseSender = null;
      pause = 'no-node';
      return;
    }
    pause = null;
    pauseSender = null;
    await submit(find(tx.id), node);
  }

  // A request lost on the way would hold every later nonce for good. The bytes
  // are the same, so wherever the first one may still turn up, only one counts.
  async function resendOnce() {
    const myPhase = phase;
    const due = (t: ExecTx) => absent.has(t.id) && t.state.attempt < MAX_ATTEMPTS && canResend(txs, t, now());
    // One whose nonce does not allow it must not hold another wallet's.
    for (const { id } of txs.filter(due)) {
      const tx = find(id);
      const check = firstSubmitCheck(tx, await readNonces(tx.sender));
      const node = check === 'ok' ? await pickNode() : null;
      if (myPhase !== phase || flags.crashed) {
        return;
      }
      if (node !== null && due(find(id))) {
        await submit(find(id), node);
        return;
      }
    }
  }

  async function submit(tx: ExecTx, node: number) {
    const raw = raws.get(tx.id);
    if (raw === undefined) {
      return;
    }
    absent.delete(tx.id);
    // The sender is claimed before the request leaves, so no other run can
    // slip in between.
    apply(tx.id, { kind: 'submitting' });
    const attempt = find(tx.id).state.attempt;
    const owner = { runId, txId: tx.id, attempt };
    flags = { ...flags, inFlight: owner };
    const seq = ++seen;
    try {
      let reply: SubmitReply = 'unclear';
      try {
        reply = await nodes.submit(node, raw, find(tx.id).hash);
      } finally {
        // An error may come after the request left: the outcome is then unknown.
        apply(tx.id, { kind: 'reply', attempt, reply });
      }
      if (reply !== 'unclear') {
        noteReach(seq, 'ok');
      }
    } finally {
      flags = release(flags, owner);
    }
  }

  return {
    view: () => ({
      runId,
      txs: txs.map(t => copyTx(t, waitReason(txs, t, now()))),
      foreground: flags.foreground,
      leftScreen: flags.leftScreen,
      ended: flags.ended,
      crashed: flags.crashed,
      rawHeld: raws.size > 0,
      pause,
      pauseSender,
      reach: reach.value,
      done: txs.every(settled),
      settled: outcomesSettled(),
      seenBlock,
      over: reach.value !== 'unreachable' && outcomesSettled() && nothingCanGo(txs, now()),
    }),

    async step() {
      if (stepping || flags.ended || flags.crashed) {
        return;
      }
      stepping = true;
      // A nonce that could not be read is read again; one that differed stays.
      flags = { ...flags, nonceCheck: new Map([...flags.nonceCheck].filter(([, c]) => c !== 'unread')) };
      try {
        await stepOnce();
      } catch {
        crash();
      } finally {
        dropUnusedChecks();
        stepping = false;
      }
    },

    async poll() {
      if (polling) {
        return;
      }
      // A transaction whose submit reply is still awaited is left to that
      // reply: it ends within the node timeout and holds every later one.
      const out = txs.filter(t => t.state.status !== 'unsent' && t.state.status !== 'maybe' && !isFinal(t));
      const asked = flags.inFlight;
      const myPhase = phase;
      if (out.length === 0) {
        return;
      }
      polling = true;
      const seq = ++seen;
      try {
        const { baseFor, lookups } = await lookupTxs(
          nodes,
          out.map(t => ({ hash: t.hash, sender: t.sender, nonce: t.nonce, heldBlock: t.state.inclusion?.block })),
        );
        let reached = false;
        for (const t of out) {
          // The state now, not when the lookup started: a reply may have come meanwhile.
          const latest = find(t.id);
          const base = baseFor(t.sender);
          const r = aggregate(latest.state, latest.nonce, lookups.get(t.hash) ?? [], base);
          reached = reached || !r.unreachable;
          for (const e of r.events) {
            apply(t.id, e);
            if (e.kind === 'receipt') {
              noteBlock(e.inclusion.block);
            }
          }
          if (base && nonceSpent(base, t.nonce)) {
            noteBlock(base.finalized);
          }
          // Only what was asked after the last submission ended says anything of it.
          const nowhere = (lookups.get(t.hash) ?? []).every(n => n.reached && n.inPool === false && n.receipt === null);
          const { status, attempt } = find(t.id).state;
          if (nowhere && status === 'unknown' && attempt === t.state.attempt && asked === null && flags.inFlight === null && myPhase === phase) {
            absent.add(t.id);
          } else {
            absent.delete(t.id);
          }
        }
        noteReach(seq, reached ? 'ok' : 'unreachable');
        const unproved = out.filter(t => find(t.id).state.status === 'superseded' && !notFound.has(t.id));
        await Promise.all(unproved.map(async t => {
          if (await nonceTakenByAnother(nodes, t)) {
            notFound.add(t.id);
          }
        }));
      } catch {
        crash();
      } finally {
        polling = false;
      }
    },

    setForeground(front) {
      flags = front ? { ...flags, foreground: true } : { ...flags, foreground: false, leftScreen: true };
    },

    resume() {
      if (flags.ended || flags.crashed || !flags.foreground) {
        return;
      }
      phase++;
      absent.clear();
      pause = null;
      pauseSender = null;
      flags = resume(flags);
    },

    end() {
      phase++;
      raws.clear();
      flags = { ...flags, ended: true, rawKept: false };
    },
  };
}

export type DriveEnd = 'done' | 'over' | 'ended' | 'crashed' | 'left-screen' | 'rounds';

const attempts = (v: ExecView) => v.txs.reduce((n, t) => n + t.state.attempt, 0);

// 6.2 automatic resume: while the screen stays in front, every round sends
// what the conditions allow now, one request at a time, then looks up. A
// held run keeps looking up, since a lookup may clear what holds it. A run
// with nothing left to send or to learn is ended here ('over').
export async function drive(
  ex: Executor,
  sleep: (ms: number) => Promise<void>,
  intervalMs = 4000,
  maxRounds = Number.POSITIVE_INFINITY,
): Promise<DriveEnd> {
  const finish = (end: DriveEnd | null) => {
    if (end === 'over') {
      ex.end();
    }
    return end;
  };
  for (let round = 0; round < maxRounds; round++) {
    const stop = (): DriveEnd | null => {
      const v = ex.view();
      return v.crashed ? 'crashed' : v.ended ? 'ended' : v.leftScreen || !v.foreground ? 'left-screen' : v.done ? 'done' : v.over ? 'over' : null;
    };
    const before = finish(stop());
    if (before) {
      return before;
    }
    for (;;) {
      const sent = attempts(ex.view());
      await ex.step();
      if (attempts(ex.view()) === sent || stop()) {
        break;
      }
    }
    const stepped = stop();
    if (stepped && stepped !== 'done' && stepped !== 'over') {
      return stepped;
    }
    await ex.poll();
    const after = finish(stop());
    if (after) {
      return after;
    }
    // A rejected sleep is passed on to the caller as a rejection.
    await sleep(intervalMs);
    const slept = finish(stop());
    if (slept) {
      return slept;
    }
  }
  return 'rounds';
}

// After a run ended: looks up what went out until every outcome is settled,
// and so frees its senders for a new run. Never submits.
export async function follow(
  ex: Executor,
  sleep: (ms: number) => Promise<void>,
  intervalMs = 4000,
  maxRounds = Number.POSITIVE_INFINITY,
): Promise<'settled' | 'rounds'> {
  for (let round = 0; round < maxRounds; round++) {
    await ex.poll();
    if (ex.view().settled) {
      return 'settled';
    }
    await sleep(intervalMs);
  }
  return 'rounds';
}
