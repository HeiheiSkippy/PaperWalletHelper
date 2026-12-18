// The session behind the MOVN collect screens: the group
// list while it is unlocked, what was read of each group, the one batch being
// prepared and the one run being sent. Screens only show it and pass taps on.
import { sameAddress } from '../../core/address';
import { Pending, Prepared, executorInput, pendingBase, prepareCollect, prepareRegister, prepareRevoke, txId } from '../../core/collect/build';
import { BundleError, BundleItem } from '../../core/collect/bundle';
import { Claims, ExecView, Executor, SignedTx, createExecutor, drive, follow, sessionClaims } from '../../core/collect/executor';
import { SET_SIZE } from '../../core/collect/limits';
import { Nodes } from '../../core/collect/nodes';
import { SetObservation, lookupAllowances, observeSet } from '../../core/collect/observe';
import { Overview, overview } from '../../core/collect/overview';
import { Amounts, Skipped } from '../../core/collect/plan';
import { CollectSet, EntryProblem, nextGroupName, receiverEntry, renameSet, setOfWallet, walletEntry } from '../../core/collect/setStore';
import { WalletView, settledWithoutAllowance, viewWallet } from '../../core/collect/walletView';
import type { QrPayload } from '../../core/qr';
import type { Spec } from '../../specs/NativeCollectStore';
import { Opened, createStore, openSets, saveSets } from '../collectSets';

export const INTERVAL_MS = 4000;
// A node that answers some requests and not others could hold one reading for
// minutes; past this it counts as not reached.
export const READ_MS = 30_000;

export type Access = 'locked' | 'open' | Exclude<Opened['kind'], 'ok'>;

export type Look = { state: 'loading' | 'ok' | 'failed'; obs: SetObservation | null };

// What one wallet approved: a reading against each
// collection wallet of the list, and each other address revoked in this
// session. obs is null where it could not be read.
export type History = {
  wallet: string;
  state: 'loading' | 'ok' | 'failed';
  reads: { spender: string; names: string[]; obs: SetObservation | null }[];
};

// setId is null for a group that does not exist yet. taken: the wallets of an
// existing group that are not in this registration.
export type Draft = { setId: string | null; receiver: string; wallets: string[]; taken: number };

export type Kind = 'register' | 'collect' | 'revoke';

// Whether wallets short of BNB are topped up for a revoke: not possible, by
// the collection wallet, or not because the user said that wallet is lost.
export type Topups = 'none' | 'receiver' | 'lost';

export type Work = {
  kind: Kind;
  // Of a revoke: the group these approvals belong to, if any.
  setId: string | null;
  // Of a revoke: the approved address, a collection wallet or any other.
  receiver: string;
  // Whether that is a collection wallet of this app, and whether the wallet
  // that gave the approval is one.
  toReceiver: boolean;
  fromReceiver: boolean;
  wallets: string[];
  taken: number;
  amounts: Amounts;
  topups: Topups;
  // Of a collect: the wallets left out for a transaction with no known outcome,
  // as it stood when obs was read.
  held: readonly string[];
  state: 'loading' | 'ok' | 'failed';
  obs: SetObservation | null;
  prepared: Prepared | null;
  // The batch on the QR screen; nothing read later may change it.
  pending: Pending | null;
  signed: SignedTx[] | null;
};

export type Run = {
  kind: Kind;
  setId: string | null;
  // Of a registration: the group was made by it.
  newGroup: boolean;
  receiver: string;
  toReceiver: boolean;
  fromReceiver: boolean;
  gasPrice: bigint;
  items: readonly BundleItem[];
  wallets: readonly string[];
  // Of a revoke: wallets left out before signing that still have an approval
  // or may have one.
  skipped: Skipped;
  // Of a revoke: what each wallet (lower case) still allows, read after its
  // revoke was final, and at which block; left is null once the run
  // ended without reading all of them again.
  allowances: ReadonlyMap<string, { left: bigint | null; at: bigint }>;
  // The last such reading failed for some wallet.
  unread: boolean;
  byUser: boolean;
  finished: boolean;
  view(): ExecView;
};

export type Persisted = 'saved' | 'cancelled' | 'failed' | 'conflict';

// Why a wallet or a group is not taken off.
export type Stays = 'approved' | 'waiting' | 'unread';

type Deps = {
  nodes: Nodes;
  store: () => Spec;
  sleep?: (ms: number) => Promise<void>;
  claims?: Claims;
  random?: () => number;
  readMs?: number;
};

const WAITING: readonly WalletView[] = ['unconfirmed', 'revoke-waiting', 'approve-waiting', 'collect-waiting'];
export const isWaiting = (v: WalletView) => WAITING.includes(v);

export class CollectDesk {
  access: Access = 'locked';
  sets: CollectSet[] | null = null;
  work: Work | null = null;
  run: Run | null = null;
  history: History | null = null;
  // Every revoke sent in this session, newest last.
  revokes: readonly Run[] = [];

  private looks = new Map<string, Look>();
  private lookSeq = new Map<string, number>();
  private floors = new Map<string, bigint>();
  private listeners = new Set<() => void>();
  private gen = 0;
  // The readings under way: one made by itself waits for them.
  private reading = new Set<string>();
  private refreshing = 0;
  private proving = new Set<Run>();
  private historySeq = 0;
  private historyReading = 0; // the one still going on
  private runs = 0;
  private starting = false;
  private front = true;
  private ex: Executor | null = null;
  private readonly me = {};
  private readonly nodes: Nodes;
  private readonly store: () => Spec;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly claims: Claims;
  private readonly random: () => number;
  private readonly readMs: number;

  constructor(deps: Deps) {
    this.nodes = deps.nodes;
    this.store = deps.store;
    this.sleep = deps.sleep ?? (ms => new Promise(done => setTimeout(done, ms)));
    this.claims = deps.claims ?? sessionClaims;
    this.random = deps.random ?? Math.random;
    this.readMs = deps.readMs ?? READ_MS;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private changed() {
    this.listeners.forEach(l => l());
  }

  // ---- the group list

  private dropSets(access: Access) {
    this.sets = null;
    this.access = access;
    this.looks.clear();
    if (this.history) {
      this.historySeq++;
      this.history = { wallet: this.history.wallet, state: 'loading', reads: [] };
    }
    // Numbers go on counting, so a look from before the drop stays stale.
  }

  private adopt(opened: Opened): boolean {
    if (opened.kind === 'ok' && this.front) {
      this.sets = opened.sets;
      this.access = 'open';
    } else {
      this.dropSets(opened.kind === 'ok' ? 'locked' : opened.kind);
    }
    this.changed();
    return this.access === 'open';
  }

  // Asks for the fingerprint or PIN unless the store is open or empty.
  async open(title: string): Promise<Access> {
    if (this.sets === null) {
      this.adopt(await openSets(title, this.store()));
    }
    return this.access;
  }

  // Only from the button of the lost and corrupt screens.
  startOver(): boolean {
    if (this.access !== 'lost' && this.access !== 'corrupt') {
      return false;
    }
    if (!this.store().erase()) {
      return false;
    }
    this.dropSets('empty');
    this.changed();
    return true;
  }

  // Applies a change to the list as it is stored now and writes it.
  private async persist(title: string, change: (sets: CollectSet[]) => CollectSet[] | null): Promise<Persisted> {
    const store = this.store();
    const opened = await openSets(title, store);
    let sets: CollectSet[];
    if (opened.kind === 'ok') {
      sets = opened.sets;
    } else if (opened.kind === 'empty') {
      const made = await createStore(title, store);
      if (made !== 'created') {
        return made === 'cancelled' ? 'cancelled' : 'failed';
      }
      sets = [];
    } else {
      this.adopt(opened);
      return opened.kind === 'cancelled' ? 'cancelled' : 'failed';
    }
    const next = change(sets);
    let saved = false;
    if (next !== null) {
      try {
        saved = saveSets(next, store) === 'saved';
      } catch {
        // A list that breaks a rule is never written.
      }
    }
    this.adopt({ kind: 'ok', sets: saved ? next! : sets, session: 0 });
    return next === null ? 'conflict' : saved ? 'saved' : 'failed';
  }

  group(id: string | null): CollectSet | null {
    return this.sets?.find(s => s.id === id) ?? null;
  }

  isReceiver(address: string): boolean {
    return (this.sets ?? []).some(s => sameAddress(s.receiver, address));
  }

  rename(title: string, id: string, name: string): Promise<Persisted> {
    return this.persist(title, sets => renameSet(sets, id, name));
  }

  // ---- entering addresses (checked again by confirmDraft)

  checkReceiver(address: string): EntryProblem | null {
    return receiverEntry(this.sets ?? [], address);
  }

  checkWallet(draft: Draft, address: string): EntryProblem | null {
    return walletEntry(this.sets ?? [], draft.receiver, draft.wallets, address);
  }

  private draftProblem(sets: CollectSet[], draft: Draft): { address: string; problem: EntryProblem } | null {
    const r = receiverEntry(sets, draft.receiver);
    if (r) {
      return { address: draft.receiver, problem: r };
    }
    const others = sets.map(s =>
      s.id === draft.setId ? { ...s, wallets: s.wallets.filter(w => !draft.wallets.some(d => sameAddress(d, w))) } : s,
    );
    for (const [i, w] of draft.wallets.entries()) {
      const problem = walletEntry(others, draft.receiver, draft.wallets.slice(0, i), w);
      if (problem) {
        return { address: w, problem };
      }
    }
    return null;
  }

  // Unlocks the list if it was locked meanwhile and checks every address.
  async confirmDraft(title: string): Promise<'ok' | 'locked' | { address: string; problem: EntryProblem }> {
    const w = this.work;
    if (!w || w.kind !== 'register') {
      return 'locked';
    }
    const access = await this.open(title);
    if (access !== 'open' && access !== 'empty') {
      return 'locked';
    }
    return this.draftProblem(this.sets ?? [], w) ?? 'ok';
  }

  // ---- reading the chain

  // The highest block that showed a transaction of one of these wallets.
  private floorOf(addresses: readonly string[]): bigint | null {
    return addresses.reduce<bigint | null>((top, a) => {
      const f = this.floors.get(a.toLowerCase());
      return f !== undefined && (top === null || f > top) ? f : top;
    }, null);
  }

  private noteFloors(v: ExecView) {
    for (const t of v.txs) {
      const b = t.state.inclusion?.block ?? (t.state.status === 'superseded' ? v.seenBlock : null);
      const was = this.floors.get(t.sender);
      if (b !== null && b !== undefined && (was === undefined || b > was)) {
        this.floors.set(t.sender, b);
      }
    }
    // What the confirm screen shows may be from before a block seen just now:
    // judged again at once, it waits for a newer reading.
    const w = this.work;
    const floor = w && this.floorOf([w.receiver, ...w.wallets]);
    if (w?.obs && !w.pending && typeof floor === 'bigint' && floor > w.obs.base.H.number) {
      this.work = this.prepare(w);
    }
  }

  private observe(receiver: string, wallets: string[]): Promise<SetObservation | null> {
    return this.within(observeSet(this.nodes, receiver, wallets));
  }

  // null when it fails or takes too long.
  private async within<T>(reading: Promise<T | null>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(done => {
      timer = setTimeout(() => done(null), this.readMs);
    });
    try {
      return await Promise.race([reading, late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  look(id: string): Look | null {
    return this.looks.get(id) ?? null;
  }

  groupFloor(s: CollectSet): bigint | null {
    return this.floorOf([s.receiver, ...s.wallets]);
  }

  // quiet: keeps what is shown until the new reading is in.
  async read(id: string, quiet = false): Promise<void> {
    const s = this.group(id);
    if (!s || (quiet && this.reading.has(id))) {
      return;
    }
    const seq = (this.lookSeq.get(id) ?? 0) + 1;
    this.lookSeq.set(id, seq);
    if (!quiet || !this.looks.has(id)) {
      this.looks.set(id, { state: 'loading', obs: null });
      this.changed();
    }
    this.reading.add(id);
    const obs = await this.observe(s.receiver, s.wallets);
    if (this.lookSeq.get(id) === seq) {
      this.reading.delete(id);
    }
    const still = this.group(id);
    const same = still && still.receiver === s.receiver && still.wallets.join() === s.wallets.join();
    if (this.lookSeq.get(id) !== seq || !same) {
      return;
    }
    this.looks.set(id, { state: obs ? 'ok' : 'failed', obs });
    if (obs) {
      this.noteAllowances(obs);
    }
    this.changed();
  }

  async readAll(quiet = false): Promise<void> {
    for (const s of this.sets ?? []) {
      if (!quiet) {
        this.looks.set(s.id, { state: 'loading', obs: null });
      }
    }
    this.changed();
    // One group after another, so the nodes are not asked for all at once.
    for (const s of this.sets ?? []) {
      await this.read(s.id, quiet);
    }
  }

  // Something in the group is still settling: worth reading again by itself.
  settling(id: string): boolean {
    const s = this.group(id);
    const l = this.looks.get(id);
    if (!s || !l?.obs) {
      return false;
    }
    return this.overviewOf(s)?.kind === 'behind' || l.obs.wallets.some(w => isWaiting(viewWallet(w.obs)));
  }

  // ---- what one wallet approved

  // All are read before any is shown. quiet: what is shown stays until then.
  async readHistory(wallet: string, quiet = false): Promise<void> {
    const same = this.history !== null && sameAddress(this.history.wallet, wallet);
    if (quiet && same && this.historyReading === this.historySeq) {
      return;
    }
    const seq = ++this.historySeq;
    this.historyReading = seq;
    const spenders: { spender: string; names: string[] }[] = [];
    const add = (spender: string, name?: string) => {
      let x = spenders.find(y => sameAddress(y.spender, spender));
      if (!x) {
        x = { spender, names: [] };
        spenders.push(x);
      }
      if (name !== undefined) {
        x.names.push(name);
      }
    };
    (this.sets ?? []).forEach(s => add(s.receiver, s.name));
    this.revokes.filter(r => r.wallets.some(w => sameAddress(w, wallet))).forEach(r => add(r.receiver));
    if (!quiet || !same) {
      this.history = { wallet, state: 'loading', reads: [] };
    }
    this.changed();
    const reads = await Promise.all(
      spenders.filter(x => !sameAddress(x.spender, wallet)).map(async x => {
        const obs = await this.observe(x.spender, [wallet]);
        const floor = this.floorOf([wallet]);
        return { ...x, obs: obs && (floor === null || obs.base.H.number >= floor) ? obs : null };
      }),
    );
    if (seq !== this.historySeq) {
      return;
    }
    this.historyReading = 0;
    this.history = { wallet, state: reads.length > 0 && reads.every(x => x.obs === null) ? 'failed' : 'ok', reads };
    this.changed();
  }

  dropHistory() {
    this.historySeq++;
    this.history = null;
    this.changed();
  }

  // ---- one batch

  // A transaction of this session with no known outcome is out for one of them.
  busy(addresses: readonly string[]): boolean {
    const out = this.claims.others(this.me);
    return addresses.some(a => out.has(a.toLowerCase()));
  }

  heldOf(wallets: readonly string[]): string[] {
    return wallets.filter(w => this.busy([w]));
  }

  // What can be collected from a group as it was read; null until it was.
  overviewOf(s: CollectSet): Overview | null {
    const l = this.looks.get(s.id);
    return l?.state === 'ok' ? overview(l.obs, this.groupFloor(s), this.heldOf(s.wallets)) : null;
  }

  startRegister(draft: Draft): Promise<void> {
    return this.start({ ...draft, kind: 'register', toReceiver: true, fromReceiver: false, wallets: [...draft.wallets], amounts: new Map(), topups: 'none' });
  }

  startCollect(id: string): Promise<void> {
    const s = this.group(id);
    if (!s) {
      return Promise.resolve();
    }
    return this.start({ kind: 'collect', setId: id, receiver: s.receiver, toReceiver: true, fromReceiver: false, wallets: [...s.wallets], taken: 0, amounts: new Map(), topups: 'none' });
  }

  // False: there is nothing such a revoke could do.
  async startRevoke(spender: string, wallets: readonly string[]): Promise<boolean> {
    // Without the list it cannot be told whose wallets these are.
    const listed = this.access === 'open' || this.access === 'empty';
    if (!listed || wallets.length === 0 || wallets.some(w => sameAddress(w, spender))) {
      return false;
    }
    const sets = this.sets ?? [];
    const home = sets.find(s => sameAddress(s.receiver, spender) && wallets.every(w => s.wallets.some(x => sameAddress(x, w))));
    await this.start({
      kind: 'revoke',
      setId: home?.id ?? null,
      receiver: spender,
      toReceiver: this.isReceiver(spender),
      fromReceiver: wallets.some(w => this.isReceiver(w)),
      wallets: [...wallets],
      taken: 0,
      amounts: new Map(),
      topups: this.isReceiver(spender) && !wallets.some(w => this.isReceiver(w)) ? 'receiver' : 'none',
    });
    return true;
  }

  // The user's word that the collection wallet cannot sign, or taking it back.
  setReceiverLost(lost: boolean) {
    const w = this.work;
    if (!w || w.topups === 'none' || w.pending) {
      return;
    }
    this.work = this.prepare({ ...w, topups: lost ? 'lost' : 'receiver' });
    this.changed();
  }

  private start(w: Pick<Work, 'kind' | 'setId' | 'receiver' | 'toReceiver' | 'fromReceiver' | 'wallets' | 'taken' | 'amounts' | 'topups'>): Promise<void> {
    this.work = { ...w, held: [], state: 'loading', obs: null, prepared: null, pending: null, signed: null };
    return this.refresh();
  }

  // Reads again for the batch on the confirm screen; what was prepared before
  // goes once the new reading is in, or at once unless quiet.
  async refresh(quiet = false): Promise<void> {
    const w = this.work;
    if (!w || w.pending || (quiet && this.refreshing === this.gen)) {
      return;
    }
    const gen = ++this.gen;
    this.refreshing = gen;
    if (!quiet) {
      this.work = { ...w, state: 'loading', obs: null, prepared: null };
    }
    this.changed();
    const obs = await this.observe(w.receiver, w.wallets);
    if (this.refreshing === gen) {
      this.refreshing = 0;
    }
    if (gen !== this.gen || !this.work) {
      return;
    }
    this.work = this.prepare({ ...this.work, held: this.heldOf(w.wallets), state: obs ? 'ok' : 'failed', obs });
    this.changed();
  }

  private prepare(w: Work): Work {
    if (!w.obs) {
      return { ...w, prepared: null };
    }
    const floor = this.floorOf([w.receiver, ...w.wallets]);
    try {
      const prepared =
        w.kind === 'collect'
          ? prepareCollect(w.obs, floor, w.amounts, w.held)
          : w.kind === 'revoke'
            ? this.revokeOf(w, w.obs, floor)
            : prepareRegister(w.obs, floor, SET_SIZE - w.taken, a => {
              const s = setOfWallet(this.sets ?? [], a);
              return s !== null && s.id !== w.setId;
            });
      return { ...w, prepared };
    } catch {
      return { ...w, state: 'failed', obs: null, prepared: null };
    }
  }

  // A wallet with an unknown outcome is left out, not the whole batch.
  private revokeOf(w: Work, obs: SetObservation, floor: bigint | null): Prepared {
    const held = this.heldOf(w.wallets);
    const wallets = obs.wallets.filter(x => !held.some(a => sameAddress(a, x.obs.wallet)));
    const made: Prepared =
      wallets.length === 0
        ? { ok: false, stop: 'nothing', skipped: [] }
        : prepareRevoke({ ...obs, wallets }, floor, { setReceiver: w.topups === 'receiver' ? w.receiver : null });
    return { ...made, skipped: [...made.skipped, ...held.map(address => ({ address, why: 'busy' as const }))] };
  }

  setAmounts(amounts: Amounts) {
    const w = this.work;
    if (!w || w.kind !== 'collect' || w.pending) {
      return;
    }
    this.work = this.prepare({ ...w, amounts });
    this.changed();
  }

  // Wallets of a registration that cannot be signed for yet.
  unready(): { address: string; view: WalletView }[] {
    const w = this.work;
    if (!w?.obs || w.kind !== 'register') {
      return [];
    }
    return w.obs.wallets
      .map(x => ({ address: x.obs.wallet, view: viewWallet(x.obs), bnb: x.bnbAtH.ok }))
      .filter(x => isWaiting(x.view) || x.view === 'unreadable' || (x.view !== 'approved' && !x.bnb))
      .map(x => ({ address: x.address, view: isWaiting(x.view) ? x.view : 'unreadable' }));
  }

  workBusy(): boolean {
    const w = this.work;
    if (w?.kind === 'revoke') {
      // Only those that send: the receiver counts when it tops up.
      const p = w.prepared;
      return p?.ok === true && p.pending !== null && this.busy(p.pending.view.items.map(i => i.from));
    }
    // A collect leaves such a wallet out.
    return w !== null && this.busy(w.kind === 'collect' ? [w.receiver] : [w.receiver, ...w.wallets]);
  }

  canGoOn(): boolean {
    const w = this.work;
    return w !== null && w.state === 'ok' && w.prepared?.ok === true && this.unready().length === 0 && !this.workBusy();
  }

  // To the QR screen: from here the batch stands as it is. seen: the reading
  // the screen was drawn from; a newer one that landed before it was drawn
  // again is refused.
  toQr(seen?: Work['obs']): boolean {
    const w = this.work;
    if (!w || (seen !== undefined && w.obs !== seen) || !this.canGoOn() || !w.prepared?.ok || !w.prepared.pending) {
      return false;
    }
    this.gen++;
    this.work = { ...w, pending: w.prepared.pending, signed: null };
    this.changed();
    return true;
  }

  // Back to the confirm screen: the batch is dropped and read again.
  reopen(): Promise<void> {
    if (!this.work) {
      return Promise.resolve();
    }
    this.work = { ...this.work, pending: null, signed: null };
    return this.refresh();
  }

  dropSigned() {
    if (this.work?.signed) {
      this.work = { ...this.work, signed: null };
      this.changed();
    }
  }

  dropWork() {
    this.gen++;
    this.work = null;
    this.changed();
  }

  // Null once the signatures fit the batch on the QR screen.
  takeSigned(payload: QrPayload): 'not-signed-qr' | 'different' | 'signature' | null {
    const w = this.work;
    if (payload.kind !== 'evm-sigs' || !w?.pending) {
      return 'not-signed-qr';
    }
    try {
      this.work = { ...w, signed: executorInput(w.pending, payload) };
    } catch (e) {
      return e instanceof BundleError && e.code === 'signature' ? 'signature' : 'different';
    }
    this.changed();
    return null;
  }

  // ---- saving and sending

  private newId(sets: CollectSet[]): string {
    for (;;) {
      const id = Array.from({ length: 16 }, () => Math.floor(this.random() * 16).toString(16)).join('');
      if (!sets.some(s => s.id === id)) {
        return id;
      }
    }
  }

  private async saveDraft(title: string, w: Work): Promise<{ result: Persisted; setId: string }> {
    let setId = w.setId ?? '';
    const result = await this.persist(title, sets => {
      if (this.draftProblem(sets, w)) {
        return null;
      }
      const s = sets.find(x => x.id === w.setId);
      if (s) {
        return sets.map(x => (x === s ? { ...s, wallets: [...s.wallets, ...w.wallets.filter(a => !s.wallets.some(b => sameAddress(a, b)))] } : x));
      }
      if (w.setId !== null) {
        return null;
      }
      setId = this.newId(sets);
      return [...sets, { id: setId, name: nextGroupName(sets), receiver: w.receiver, wallets: [...w.wallets] }];
    });
    return { result, setId };
  }

  // Every wallet is approved already: saved without a signature (3-12).
  async join(title: string): Promise<Persisted> {
    const w = this.work;
    if (this.starting || !w || w.kind !== 'register' || !this.canGoOn() || !w.prepared?.ok || w.prepared.pending) {
      return 'failed';
    }
    this.starting = true;
    try {
      const { result, setId } = await this.saveDraft(title, w);
      if (result === 'saved') {
        this.gen++;
        this.work = { ...w, setId };
        this.changed();
      }
      return result;
    } finally {
      this.starting = false;
    }
  }

  // stale: the chain moved past the batch; it has to be made again.
  async send(title: string): Promise<Persisted | 'stale'> {
    const w = this.work;
    if (this.starting || !w?.pending || !w.signed || (this.run && !this.run.finished)) {
      return 'failed';
    }
    const senders = w.signed.map(t => t.sender);
    const isStale = () => {
      const floor = this.floorOf(senders);
      const base = pendingBase(w.pending!);
      return this.busy(senders) || (floor !== null && (base === null || base.height < floor));
    };
    if (isStale()) {
      return 'stale';
    }
    this.starting = true;
    try {
      let { setId } = w;
      if (w.kind === 'register') {
        const saved = await this.saveDraft(title, w);
        if (saved.result !== 'saved') {
          return saved.result;
        }
        setId = saved.setId;
        // The batch left the screen while the prompt was open: only the list stays.
        if (this.work !== w) {
          return 'failed';
        }
        if (isStale()) {
          this.work = { ...w, setId };
          return 'stale';
        }
      }
      this.begin(w, setId);
      return 'saved';
    } finally {
      this.starting = false;
    }
  }

  private begin(w: Work, setId: string | null) {
    const ex = createExecutor(++this.runs, w.signed!, this.nodes, this.claims);
    if (!this.front) {
      ex.setForeground(false);
    }
    const { items, wallets, gasPrice } = w.pending!.view;
    const run: Run = {
      kind: w.kind,
      setId,
      newGroup: w.kind === 'register' && w.setId === null,
      receiver: w.receiver,
      toReceiver: w.toReceiver,
      fromReceiver: w.fromReceiver,
      gasPrice,
      items,
      wallets,
      skipped: w.kind === 'revoke' ? (w.prepared?.skipped ?? []).filter(s => s.why !== 'none') : [],
      allowances: new Map(),
      unread: false,
      byUser: false,
      finished: false,
      view: () => ex.view(),
    };
    this.ex = ex;
    this.run = run;
    if (run.kind === 'revoke') {
      this.revokes = [...this.revokes, run];
    }
    this.gen++;
    this.work = null;
    this.changed();
    this.watch(run, ex);
  }

  private async watch(run: Run, ex: Executor): Promise<void> {
    const pause = async (ms: number) => {
      this.noteFloors(ex.view());
      this.prove(run);
      this.changed();
      await this.sleep(ms);
    };
    try {
      for (;;) {
        const v = ex.view();
        if (v.ended || v.crashed || v.done) {
          break;
        }
        if (v.over) {
          ex.end();
        } else if (!v.foreground) {
          await pause(INTERVAL_MS);
        } else if (!v.leftScreen) {
          await drive(ex, pause, INTERVAL_MS);
        } else {
          // Only looked up until the button: with nothing left to send it ends
          // by itself, and one that gets lost meanwhile waits for the button.
          await ex.poll();
          if (!ex.view().over) {
            await pause(INTERVAL_MS);
          }
        }
      }
      // Sent and settled is not yet revoked. It ends by itself only when all
      // were read again in one go: one read early may be approved again by now.
      let sure = false;
      while (!run.finished && !ex.view().crashed && !sure) {
        sure = await this.prove(run, true);
        if (!sure) {
          await pause(INTERVAL_MS);
        }
      }
      this.finish(run, ex, sure);
      await follow(ex, pause, INTERVAL_MS);
      while (!(await this.prove(run))) {
        await pause(INTERVAL_MS);
      }
    } catch {
      this.finish(run, ex);
    }
    this.noteFloors(ex.view());
    this.changed();
  }

  // Reads what is still allowed after each final revoke, at a finalized
  // block not before it. all: also what was read before. true once everything
  // asked for was read.
  private async prove(run: Run, all = false): Promise<boolean> {
    if (run.kind !== 'revoke') {
      return true;
    }
    const toRead = () => {
      const { txs } = run.view();
      return run.items.flatMap((item, i) => {
        const state = item.kind === 'revoke' ? txs.find(t => t.id === txId(i))?.state : undefined;
        return state?.status === 'final-ok' && state.inclusion && (all || typeof run.allowances.get(item.wallet.toLowerCase())?.left !== 'bigint')
          ? [{ wallet: item.wallet, block: state.inclusion.block }]
          : [];
      });
    };
    if (this.proving.has(run)) {
      return false;
    }
    this.proving.add(run);
    try {
      const done = await Promise.all(toRead().map(async ({ wallet, block }) => {
        const read = await this.within(lookupAllowances(this.nodes, wallet, [run.receiver]));
        const allowance = read?.items[0].allowance;
        const k = wallet.toLowerCase();
        const was = run.allowances.get(k);
        // Never older than what was read before: that node is behind.
        if (!read || !allowance?.ok || read.base.H.number < (was?.at ?? block)) {
          return false;
        }
        run.allowances = new Map(run.allowances).set(k, { left: allowance.value, at: read.base.H.number });
        this.changed();
        return true;
      }));
      run.unread = !done.every(Boolean);
      return !run.unread;
    } finally {
      this.proving.delete(run);
    }
  }

  // What a reading of the group tells of the revokes just shown as done.
  private noteAllowances(obs: SetObservation) {
    const { run } = this;
    if (run?.kind !== 'revoke' || !sameAddress(run.receiver, obs.receiver.address)) {
      return;
    }
    for (const { obs: o } of obs.wallets) {
      const k = o.wallet.toLowerCase();
      const was = run.allowances.get(k);
      if (was && o.allowanceAtH.ok && obs.base.H.number >= was.at) {
        run.allowances = new Map(run.allowances).set(k, { left: o.allowanceAtH.value, at: obs.base.H.number });
      }
    }
  }

  // sure: every approval was just read. Otherwise what was read on the way no
  // longer counts, and is read anew.
  private finish(run: Run, ex: Executor, sure = false) {
    ex.end();
    if (!sure && !run.finished) {
      run.allowances = new Map([...run.allowances].map(([k, v]) => [k, { ...v, left: null }]));
    }
    run.finished = true;
    this.noteFloors(ex.view());
    this.changed();
  }

  resumeRun() {
    this.ex?.resume();
    this.changed();
  }

  // Unsent transactions are dropped; what went out is still looked up.
  endRun() {
    if (this.run && this.ex && !this.run.finished) {
      this.run.byUser = true;
      this.finish(this.run, this.ex);
      this.prove(this.run);
    }
  }

  // ---- leaving a group

  // Why the wallets may not leave yet, judged on a reading made now. null: they may go.
  private async stays(s: CollectSet, wallets: string[]): Promise<Stays | null> {
    const all = [s.receiver, ...wallets];
    const obs = await this.observe(s.receiver, wallets);
    const floor = this.floorOf(all);
    if (!obs || (floor !== null && obs.base.H.number < floor)) {
      return this.busy(all) ? 'waiting' : 'unread';
    }
    const views = obs.wallets.map(w => viewWallet(w.obs));
    // What an open transaction will leave of its wallet's approval is not known.
    return views.some((v, i) => (v === 'approved' || v === 'limited') && !this.busy([obs.wallets[i].obs.wallet]))
      ? 'approved'
      : this.busy(all) || views.some(isWaiting)
        ? 'waiting'
        : views.every(settledWithoutAllowance)
          ? null
          : 'unread';
  }

  private async takeOff(
    title: string,
    s: CollectSet,
    wallets: string[],
    wanted: () => boolean,
    change: (sets: CollectSet[], now: CollectSet) => CollectSet[] | null,
  ): Promise<Persisted | Stays> {
    const why = await this.stays(s, wallets);
    if (why) {
      return why;
    }
    const all = [s.receiver, ...wallets];
    const floor = this.floorOf(all);
    // Asked again once the list is open, which may take a prompt.
    const late = (): 'cancelled' | 'waiting' | null => (!wanted() ? 'cancelled' : this.busy(all) || this.floorOf(all) !== floor ? 'waiting' : null);
    let stopped = late();
    if (stopped) {
      return stopped;
    }
    const r = await this.persist(title, sets => {
      stopped = late();
      const now = sets.find(x => x.id === s.id);
      return stopped || !now || !sameAddress(now.receiver, s.receiver) ? null : change(sets, now);
    });
    return stopped ?? r;
  }

  // wanted: false once the user closed the question while the chain was read.
  async removeWallet(title: string, id: string, wallet: string, wanted: () => boolean = () => true): Promise<Persisted | Stays> {
    const s = this.group(id);
    if (!s) {
      return 'conflict';
    }
    return this.takeOff(title, s, [wallet], wanted, (sets, now) => {
      const left = now.wallets.filter(w => !sameAddress(w, wallet));
      return left.length === 0 ? sets.filter(x => x !== now) : sets.map(x => (x === now ? { ...now, wallets: left } : x));
    });
  }

  // The whole group, only as it was read.
  async removeGroup(title: string, id: string, wanted: () => boolean = () => true): Promise<Persisted | Stays> {
    const s = this.group(id);
    if (!s) {
      return 'conflict';
    }
    return this.takeOff(title, s, s.wallets, wanted, (sets, now) =>
      now.wallets.every(w => s.wallets.some(x => sameAddress(x, w))) ? sets.filter(x => x !== now) : null,
    );
  }

  // ---- the app leaving and coming back

  background() {
    this.front = false;
    this.ex?.setForeground(false);
    if (this.sets !== null) {
      this.dropSets('locked');
    }
    this.changed();
  }

  // The store is still open when the app did not really leave (a system
  // dialog): the list is read again without asking.
  async foreground(title: string): Promise<void> {
    this.front = true;
    this.ex?.setForeground(true);
    let open = false;
    try {
      open = this.access === 'locked' && this.store().state() === 'open';
    } catch {
      // Stays locked.
    }
    if (open) {
      await this.open(title);
    }
    this.changed();
  }
}
