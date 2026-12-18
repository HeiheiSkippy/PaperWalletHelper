// The MOVN collect feature: which screen is shown and where each button and
// the back key lead.
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Alert, AppState, Linking } from 'react-native';
import StepBar from '../../components/StepBar';
import { sameAddress } from '../../core/address';
import { approvalCheckerUrl } from '../../core/collect/approvals';
import { SET_SIZE } from '../../core/collect/limits';
import { EntryProblem } from '../../core/collect/setStore';
import { QrCollector, QrError } from '../../core/qr';
import ScanScreen from '../../screens/ScanScreen';
import { copyText } from '../../specs/NativeCopyText';
import { keepAwake } from '../../specs/NativeKeepAwake';
import { Language, t } from '../../strings';
import { readWalletQr } from '../wallets';
import { ApprovalEntry, HistoryView } from './ApprovalViews';
import { Access, CollectDesk, Draft, Kind, Persisted, Stays, isWaiting } from './desk';
import { AmountsView, DeleteDialog, GroupDialog, GroupView, RemoveDialog, Typed, typedAmount } from './GroupViews';
import { GroupsView, IntroView, LockedView } from './HomeViews';
import { historyLines, revokeOffer, runSummary, stopText } from './lines';
import { Button, Dialog, DialogTitle, Lead } from './parts';
import { ConfirmView, EnteredView, EntryView, ReceiverBnb } from './RegisterViews';
import { RevokeConfirmView, naming } from './RevokeViews';
import { QrView, ReadyView, RunView } from './SendViews';
import { viewWallet } from '../../core/collect/walletView';

const AGAIN_MS = 5000;
const TICK_MS = 500;

type Screen =
  | 'home'
  | 'receiver'
  | 'scanReceiver'
  | 'wallet'
  | 'scanWallet'
  | 'entered'
  | 'confirm'
  | 'qr'
  | 'scanSigned'
  | 'ready'
  | 'run'
  | 'group'
  | 'amounts'
  | 'revoke'
  | 'lookup'
  | 'scanLookup'
  | 'history'
  | 'spender'
  | 'scanSpender';

// from: the screen the registration was opened on; again: it only repeats
// wallets of the group, so going back from its check leaves it.
type Entry = Draft & { from: 'home' | 'group'; again: boolean };

type Props = {
  language: Language;
  desk: CollectDesk;
  bnbOf: (address: string) => Promise<bigint>;
  onHome: () => void;
  onBackAction: (action: (() => void) | null) => void;
  onTx: (hash: string) => void;
  onAddress: (address: string) => void;
};

// The list cannot be opened at all; the first screen says why.
const unreadable = (a: Access) => a === 'lost' || a === 'corrupt' || a === 'unknown-version';

const CollectFlow: React.FC<Props> = ({ language, desk, bnbOf, onHome, onBackAction, onTx, onAddress }) => {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [screen, setScreen] = useState<Screen>('home');
  const [entry, setEntry] = useState<Entry | null>(null);
  const [byQr, setByQr] = useState(true);
  const [scanFrom, setScanFrom] = useState<Screen>('wallet');
  const [bnb, setBnb] = useState<ReceiverBnb>(null);
  const [groupId, setGroupId] = useState('');
  const [amountsFrom, setAmountsFrom] = useState<'home' | 'group'>('home');
  const [typed, setTyped] = useState<Typed>({});
  const [dialog, setDialog] = useState<GroupDialog>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false); // a prompt or a write is going on
  const [note, setNote] = useState<string | null>(null);
  // Where the revoke was opened, and goes back to.
  const [revokeFrom, setRevokeFrom] = useState<'group' | 'history' | 'spender'>('group');
  const fromHistory = revokeFrom !== 'group';
  // BscScan was opened from the history: what is copied there is read once.
  const atBscScan = useRef<number | null>(null); // when
  const [returns, setReturns] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  // Why a wallet or the group was not taken off, over the group screen.
  const [told, setTold] = useState<{ title: string; text: string } | null>(null);
  const [progress, setProgress] = useState<{ got: number; total: number } | null>(null);
  const collector = useRef(new QrCollector());
  const bnbSeq = useRef(0);

  const askOpen = t(language, 'mc.prompt.open');
  const askSave = t(language, 'mc.prompt.save');

  useEffect(() => desk.subscribe(redraw), [desk]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', s => s === 'active' && setReturns(n => n + 1));
    return () => sub.remove();
  }, []);

  const go = useCallback((next: Screen) => {
    setNote(null);
    setTold(null);
    setCopied(null);
    atBscScan.current = null;
    setDialog(null);
    setLeaving(false);
    setScreen(next);
  }, []);

  // One prompt or write at a time; a second tap does nothing.
  const guarded = useCallback(
    async (job: () => Promise<void>) => {
      if (busy) {
        return;
      }
      setBusy(true);
      try {
        await job();
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  // ---- the list, and reading again by itself

  const open = desk.access === 'open' && desk.sets !== null;
  const ownList = screen === 'home' || screen === 'group' || screen === 'amounts';
  // These go on without a list when nothing is registered.
  const usesList = screen === 'revoke' || screen === 'history' || screen === 'spender';
  const needsList = ownList || (usesList && desk.access !== 'empty');
  const listed = open || desk.access === 'empty';

  const unlock = useCallback(() => guarded(async () => void (await desk.open(askOpen))), [askOpen, desk, guarded]);

  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) {
      asked.current = true;
      unlock();
    }
  }, [unlock]);

  // Every time one of these screens comes up, or the list is unlocked on it, the chain is read.
  useEffect(() => {
    if (!listed) {
      return;
    }
    if (screen === 'history' && desk.history) {
      desk.readHistory(desk.history.wallet);
    } else if (screen === 'revoke') {
      // Back from another app; what was chosen on it stays.
      if (desk.work && desk.work.state !== 'loading') {
        desk.refresh();
      }
    } else if (!open) {
      return;
    } else if (screen === 'home') {
      desk.readAll();
    } else if ((screen === 'group' || screen === 'amounts') && !desk.group(groupId)) {
      go('home');
    } else if (screen === 'group') {
      desk.read(groupId);
    } else if (screen === 'amounts') {
      // The same batch again (back from its QR, or unlocked) keeps its amounts.
      if (desk.work?.kind !== 'collect' || desk.work.setId !== groupId) {
        desk.startCollect(groupId);
      } else if (desk.work.state !== 'loading') {
        desk.refresh();
      }
    }
  }, [desk, go, groupId, listed, open, returns, screen]);

  // The address copied on BscScan, once, when the history is shown again.
  useEffect(() => {
    const since = atBscScan.current;
    if (screen !== 'history' || !listed || since === null || returns === 0) {
      return;
    }
    // The app may read it only once its window has the focus.
    let tries = 0;
    const timer = setInterval(() => {
      const text = copyText().paste(since);
      if (text === '' && ++tries < 8) {
        return;
      }
      clearInterval(timer);
      atBscScan.current = null;
      const r = readWalletQr(text);
      if (r.ok && r.kind === 'evm' && desk.history && !sameAddress(r.address, desk.history.wallet)) {
        setCopied(r.address);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [desk, listed, returns, screen]);

  // A complete revoke is followed by a look at its group, for what to offer.
  const { run } = desk;
  const doneIn = screen === 'run' && run?.finished && run.kind === 'revoke' && runSummary(run).complete ? run.setId : null;
  useEffect(() => {
    if (doneIn !== null && open) {
      desk.read(doneIn);
    }
  }, [desk, doneIn, open]);
  const offerSet = desk.group(doneIn);
  const offer = run && offerSet ? revokeOffer(run, offerSet, desk.look(offerSet.id), desk.groupFloor(offerSet)) : null;

  // What settles by itself is asked for again while the screen is open. The
  // amounts screen is read again only when the user asks, so Next always
  // goes on with what is on it.
  useEffect(() => {
    const timer = setInterval(() => {
      if (screen === 'home') {
        (desk.sets ?? []).filter(s => desk.settling(s.id)).forEach(s => desk.read(s.id, true));
      } else if (screen === 'group' && desk.settling(groupId)) {
        desk.read(groupId, true);
      } else if (screen === 'confirm' || screen === 'revoke') {
        const { work } = desk;
        const stop = work?.prepared && !work.prepared.ok ? work.prepared.stop : null;
        const waits =
          stop === 'receiver-unconfirmed' ||
          stop === 'receiver-waiting' ||
          (stop !== null && stopText(stop) === 'mc.stop.stale') ||
          work?.prepared?.skipped.some(s => s.why === 'busy') ||
          work?.obs?.wallets.some(w => isWaiting(viewWallet(w.obs)));
        if (work && work.state === 'ok' && (waits || desk.workBusy())) {
          desk.refresh(true);
        }
      } else if (screen === 'history' && desk.history?.state === 'ok') {
        if (historyLines(desk).given.some(g => g.status === 'other-waiting' || isWaiting(g.status as never))) {
          desk.readHistory(desk.history.wallet, true);
        }
      }
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [desk, groupId, screen]);

  // The run changes between the session's own signals as well.
  const running = screen === 'run' && desk.run !== null && !desk.run.finished;
  useEffect(() => {
    if (!running) {
      return;
    }
    keepAwake().set(true);
    const timer = setInterval(redraw, TICK_MS);
    return () => {
      clearInterval(timer);
      keepAwake().set(false);
    };
  }, [running]);

  // ---- registration

  const readBnb = useCallback(
    (address: string) => {
      const seq = ++bnbSeq.current;
      setBnb(null);
      bnbOf(address).then(
        v => {
          if (seq === bnbSeq.current) {
            setBnb(v);
          }
        },
        () => {},
      );
    },
    [bnbOf],
  );

  const startNew = () => {
    setEntry(null);
    go('receiver');
  };

  const startAdd = () => {
    const s = desk.group(groupId);
    if (s) {
      setEntry({ setId: s.id, receiver: s.receiver, wallets: [], taken: s.wallets.length, from: 'group', again: false });
      readBnb(s.receiver);
      go('wallet');
    }
  };

  const problemText = (p: EntryProblem, receiver: boolean) =>
    p.why === 'in-set'
      ? t(language, receiver ? 'mc.entry.receiver-in-set' : 'mc.entry.in-set', { name: p.name })
      : t(language, `mc.entry.${p.why}`);

  const readAddress = (text: string, qr: boolean): { address: string } | { error: string; secret: boolean } => {
    const r = readWalletQr(text);
    if (r.ok && r.kind === 'evm') {
      const receiver = entry === null;
      const p = receiver ? desk.checkReceiver(r.address) : desk.checkWallet(entry, r.address);
      return p ? { error: problemText(p, receiver), secret: false } : { address: r.address };
    }
    if (!r.ok && r.code === 'private-key') {
      return { error: t(language, qr ? 'mc.entry.key' : 'mc.entry.bad-address'), secret: true };
    }
    return { error: t(language, !r.ok && r.code === 'request' ? 'bc.addr.err.request' : 'mc.entry.bad-address'), secret: false };
  };

  const takeAddress = (text: string, qr: boolean): string | null => {
    const r = readAddress(text, qr);
    if ('error' in r) {
      return r.error;
    }
    setByQr(qr);
    if (entry === null) {
      setEntry({ setId: null, receiver: r.address, wallets: [], taken: 0, from: 'home', again: false });
      readBnb(r.address);
      go('wallet');
    } else {
      setEntry({ ...entry, wallets: [...entry.wallets, r.address] });
      go('entered');
    }
    return null;
  };

  const toConfirm = (d: Entry) => {
    setEntry(d);
    desk.startRegister(d);
    go('confirm');
  };

  const leaveRegistration = () => {
    const to = entry?.from ?? 'home';
    setEntry(null);
    desk.dropWork();
    go(to);
  };

  const deleteWallet = (wallet: string) => {
    if (!entry) {
      return;
    }
    const next = { ...entry, wallets: entry.wallets.filter(w => w !== wallet) };
    setEntry(next);
    if (next.wallets.length > 0) {
      if (screen === 'confirm') {
        desk.startRegister(next);
      }
    } else if (entry.again) {
      leaveRegistration();
    } else if (screen === 'confirm') {
      desk.dropWork();
      go('wallet');
    }
  };

  // Registers wallets of a group again: the ones that failed, or one by hand.
  const registerAgain = (id: string, wallets: string[]) =>
    guarded(async () => {
      if ((await desk.open(askOpen)) !== 'open') {
        if (unreadable(desk.access)) {
          go('home');
        }
        return;
      }
      const s = desk.group(id);
      if (!s) {
        go('home');
        return;
      }
      setGroupId(id);
      toConfirm({ setId: id, receiver: s.receiver, wallets, taken: s.wallets.length - wallets.length, from: 'group', again: true });
    });

  const onConfirm = () =>
    guarded(async () => {
      setNote(null);
      const r = await desk.confirmDraft(askOpen);
      if (r === 'locked') {
        if (unreadable(desk.access)) {
          desk.dropWork();
          go('home');
        } else {
          setNote(t(language, 'mc.auth.title'));
        }
        return;
      }
      if (r !== 'ok') {
        const receiver = r.address === desk.work?.receiver;
        setNote(`${receiver ? '' : `${r.address}\n`}${problemText(r.problem, receiver)}`);
        return;
      }
      if (desk.toQr()) {
        go('qr');
        return;
      }
      const joined = await desk.join(askSave);
      if (joined === 'saved') {
        setGroupId(desk.work!.setId!);
        desk.dropWork();
        setEntry(null);
        go('group');
      } else if (joined !== 'cancelled') {
        setNote(t(language, 'mc.save.failed'));
      }
    });

  // ---- the batch

  const startCollect = (id: string, from: 'home' | 'group') => {
    desk.dropWork();
    setGroupId(id);
    setAmountsFrom(from);
    setTyped({});
    go('amounts');
  };

  const onTyped = (next: Typed) => {
    setTyped(next);
    const amounts = new Map<string, bigint>();
    for (const [address, text] of Object.entries(next)) {
      const amount = typedAmount(text);
      if (amount !== null) {
        amounts.set(address, amount);
      }
    }
    desk.setAmounts(amounts);
  };

  const backFromQr = () => {
    const kind = desk.work?.kind;
    const to = kind === 'collect' ? 'amounts' : kind === 'revoke' ? 'revoke' : 'confirm';
    desk.reopen();
    go(to);
  };

  const askLeaveQr = () => {
    // "Cancel the transaction" would read as the revoke itself here.
    if (desk.work?.kind === 'revoke') {
      setLeaving(true);
      return;
    }
    Alert.alert(t(language, 'bc.qr.leaveTitle'), undefined, [
      { text: t(language, 'bc.qr.leaveNo'), style: 'cancel' },
      { text: t(language, 'bc.qr.leaveYes'), style: 'destructive', onPress: backFromQr },
    ]);
  };

  const startScan = () => {
    collector.current.reset();
    setProgress(null);
    desk.dropSigned();
    go('scanSigned');
  };

  const onSignedPart = (text: string): string | null | undefined => {
    const restart = (key: string) => {
      collector.current.reset();
      setProgress(null);
      return t(language, key);
    };
    try {
      const state = collector.current.receive(text);
      if (!state.done) {
        setProgress(state.total ? { got: state.got, total: state.total } : null);
        return undefined;
      }
      const refused = desk.takeSigned(state.payload);
      if (refused) {
        return restart(refused === 'different' ? 'mc.qr.different' : `bc.err.${refused}`);
      }
    } catch (e) {
      if (e instanceof QrError) {
        return restart(e.code === 'broken' ? 'bc.err.broken' : 'bc.err.not-signed-qr');
      }
      throw e;
    }
    go('ready');
    return null;
  };

  const onSend = () =>
    guarded(async () => {
      setNote(null);
      const kind = desk.work?.kind;
      const r = await desk.send(askSave);
      if (r === 'saved') {
        setEntry(null);
        go('run');
      } else if (r === 'stale') {
        // The group may have been saved already.
        setEntry(was => was && { ...was, setId: desk.work!.setId });
        backFromQr();
        setNote(t(language, 'mc.stop.remake'));
      } else {
        setNote(t(language, r === 'cancelled' ? 'mc.send.cancelled' : kind === 'register' ? 'mc.send.notSaved' : 'bc.err.check'));
      }
    });

  // ---- revoking, and taking off what has no approval left

  const startRevoke = (wallets: string[]) => {
    const s = desk.group(groupId);
    if (s) {
      desk.startRevoke(s.receiver, wallets);
      setRevokeFrom('group');
      go('revoke');
    }
  };

  // An address for the history: the wallet, or what it approved.
  const readApproval = (text: string, what: 'wallet' | 'spender', qr: boolean): { address: string } | { error: string; secret: boolean } => {
    const r = readWalletQr(text);
    if (r.ok && r.kind === 'evm') {
      return what === 'spender' && desk.history && sameAddress(r.address, desk.history.wallet)
        ? { error: naming(desk.isReceiver(r.address))(language, 'mc.his.same'), secret: false }
        : { address: r.address };
    }
    const secret = !r.ok && r.code === 'private-key';
    return {
      error: t(language, secret && qr ? 'mc.entry.key' : !r.ok && r.code === 'request' ? 'bc.addr.err.request' : 'mc.entry.bad-address'),
      secret,
    };
  };

  const takeApproval = (text: string, what: 'wallet' | 'spender', qr: boolean): string | null => {
    const r = readApproval(text, what, qr);
    if ('error' in r) {
      return r.error;
    }
    if (what === 'wallet') {
      desk.readHistory(r.address);
      go('history');
    } else {
      revokeOf(r.address, 'spender');
    }
    return null;
  };

  const revokeOf = (spender: string, from: 'history' | 'spender') => {
    if (desk.history) {
      desk.startRevoke(spender, [desk.history.wallet]);
      setRevokeFrom(from);
      go('revoke');
    }
  };

  const openBscScan = async () => {
    const url = desk.history && approvalCheckerUrl(desk.history.wallet);
    setNote(null);
    atBscScan.current = Date.now();
    try {
      await Linking.openURL(url!);
    } catch {
      atBscScan.current = null;
      setNote(t(language, 'mc.his.noBrowser'));
    }
  };

  const leaveRevoke = () => {
    // From the way without the collection wallet back to the one with it (3-5).
    if (desk.work?.topups === 'lost') {
      desk.setReceiverLost(false);
      return;
    }
    desk.dropWork();
    go(revokeFrom);
  };

  const WHY: Record<Stays, string> = { approved: 'mc.stay.approved', waiting: 'mc.stay.waiting', unread: 'mc.stay.unread' };
  const takeOff = (id: string, what: 'wallet' | 'group', job: (wanted: () => boolean) => Promise<Persisted | Stays>) =>
    guarded(async () => {
      setNote(null);
      const asking = dialog;
      const r = await job(() => dialogNow.current === asking);
      // Closed meanwhile: another question may be open by now.
      const here = dialogNow.current === asking;
      if (r !== 'saved' && !here) {
        return;
      }
      if (r === 'saved') {
        if (!here) {
          desk.read(id);
        } else if (desk.group(id)) {
          setGroupId(id);
          go('group');
          desk.read(id);
        } else {
          go('home');
        }
      } else if (r === 'approved' || r === 'waiting' || r === 'unread') {
        setGroupId(id);
        go('group');
        desk.read(id);
        setTold({ title: t(language, `mc.stay.${what}`), text: t(language, WHY[r]) });
      } else if (r !== 'cancelled') {
        setNote(t(language, 'mc.save.failed'));
      }
    });
  const removeFrom = (id: string, wallet: string) => takeOff(id, 'wallet', wanted => desk.removeWallet(askSave, id, wallet, wanted));
  const deleteGroup = (id: string) => takeOff(id, 'group', wanted => desk.removeGroup(askSave, id, wanted));

  // ---- the run

  const closeRun = () => {
    const { setId, kind } = desk.run!;
    if (kind === 'revoke' && fromHistory) {
      go('history');
      return;
    }
    if (setId === null) {
      go('home');
      return;
    }
    setGroupId(setId);
    go('group');
  };

  const onRunAgain = () => {
    const run = desk.run!;
    if (run.kind === 'register') {
      registerAgain(run.setId!, runSummary(run).again);
    } else {
      startCollect(run.setId!, 'group');
    }
  };

  const endRun = () => {
    setLeaving(false);
    desk.endRun();
  };

  const backFromRun = () => {
    const run = desk.run!;
    if (run.finished) {
      closeRun();
    } else if (run.view().txs.some(x => x.state.status === 'unsent')) {
      setLeaving(was => !was);
    } else {
      desk.endRun();
      closeRun();
    }
  };

  // ---- back

  const full = entry !== null && entry.wallets.length + entry.taken >= SET_SIZE;
  const back = () => {
    if (dialog) {
      setDialog(null);
      return;
    }
    if (leaving) {
      setLeaving(false);
      return;
    }
    if (copied !== null) {
      setCopied(null);
      return;
    }
    if (busy) {
      return;
    }
    if (needsList && !open) {
      onHome();
      return;
    }
    switch (screen) {
      case 'home':
        onHome();
        break;
      case 'receiver':
        go('home');
        break;
      case 'scanReceiver':
        go('receiver');
        break;
      case 'wallet':
        if (entry && entry.wallets.length > 0) {
          go('entered');
        } else if (entry?.from === 'group') {
          leaveRegistration();
        } else {
          setEntry(null);
          go('receiver');
        }
        break;
      case 'scanWallet':
        go(scanFrom);
        break;
      case 'entered':
        setLeaving(true);
        break;
      case 'confirm':
        if (entry?.again) {
          leaveRegistration();
        } else {
          desk.dropWork();
          go('entered');
        }
        break;
      case 'qr':
        askLeaveQr();
        break;
      case 'scanSigned':
        go('qr');
        break;
      case 'ready':
        desk.dropSigned();
        go('qr');
        break;
      case 'run':
        backFromRun();
        break;
      case 'group':
        go('home');
        break;
      case 'amounts':
        desk.dropWork();
        go(amountsFrom);
        break;
      case 'revoke':
        leaveRevoke();
        break;
      case 'lookup':
        go('home');
        break;
      case 'scanLookup':
      case 'history':
        desk.dropHistory();
        go('lookup');
        break;
      case 'spender':
        go('history');
        break;
      case 'scanSpender':
        go('spender');
        break;
    }
  };
  const dialogNow = useRef(dialog);
  dialogNow.current = dialog;
  const backNow = useRef(back);
  backNow.current = back;
  useEffect(() => {
    onBackAction(() => backNow.current());
    return () => onBackAction(null);
  }, [onBackAction]);

  // ---- drawing

  const empty = desk.access === 'empty' || (open && desk.sets!.length === 0);
  if (needsList && !open && !empty) {
    return (
      <LockedView
        language={language}
        access={desk.access}
        asking={busy}
        onBack={back}
        onOpen={unlock}
        onStartOver={() => {
          if (desk.startOver()) {
            startNew();
          }
        }}
      />
    );
  }
  if (ownList && empty) {
    return <IntroView language={language} onBack={onHome} onStart={startNew} onHistory={() => go('lookup')} />;
  }

  const registerSteps = (at: number, kind: Kind = 'register') => (
    <StepBar
      steps={[t(language, `mc.step.${kind === 'collect' ? 'amounts' : kind}`), t(language, 'bc.step.sign'), t(language, 'bc.step.send')]}
      at={at}
    />
  );

  switch (screen) {
    case 'home':
      return (
        <GroupsView
          language={language}
          desk={desk}
          onBack={back}
          onRefresh={() => desk.readAll()}
          onWallets={id => {
            setGroupId(id);
            go('group');
          }}
          onCollect={id => startCollect(id, 'home')}
          onNew={startNew}
          onHistory={() => go('lookup')}
        />
      );
    case 'receiver':
    case 'wallet':
      return (
        <EntryView
          key={screen}
          language={language}
          draft={screen === 'receiver' ? null : entry}
          bnb={bnb}
          check={text => {
            const r = readAddress(text, false);
            return 'error' in r ? r : { error: null, secret: false };
          }}
          onAddress={text => takeAddress(text, false)}
          onScan={() => {
            setScanFrom(screen);
            go(screen === 'receiver' ? 'scanReceiver' : 'scanWallet');
          }}
          onDelete={deleteWallet}
          onAsIs={() => entry && toConfirm(entry)}
          onBack={back}
        />
      );
    case 'scanReceiver':
    case 'scanWallet':
      return (
        <ScanScreen
          key={screen}
          language={language}
          title={t(language, screen === 'scanReceiver' ? 'mc.reg.scanReceiver' : 'mc.reg.scanWallet')}
          hint={t(language, 'bc.scanWallet.hint')}
          above={registerSteps(0)}
          onBack={back}
          onValue={text => takeAddress(text, true)}
        />
      );
    case 'entered':
      return entry === null ? null : (
        <EnteredView
          language={language}
          draft={entry}
          bnb={bnb}
          full={full}
          onBack={back}
          onMore={() => {
            setScanFrom('entered');
            go(byQr ? 'scanWallet' : 'wallet');
          }}
          onNext={() => toConfirm(entry)}
          over={
            leaving && (
              <Dialog onDismiss={() => setLeaving(false)}>
                <DialogTitle>{t(language, 'mc.reg.leaveTitle')}</DialogTitle>
                <Lead>{t(language, 'mc.reg.leaveBody')}</Lead>
                <Button label={t(language, 'mc.reg.leaveNo')} kind="primary" onPress={() => setLeaving(false)} />
                <Button label={t(language, 'mc.reg.leaveYes')} onPress={leaveRegistration} />
              </Dialog>
            )
          }
        />
      );
    case 'confirm':
      return desk.work === null ? null : (
        <ConfirmView
          language={language}
          desk={desk}
          note={note}
          asking={busy}
          onDelete={deleteWallet}
          onRefresh={() => desk.refresh()}
          onNext={onConfirm}
          onBack={back}
          onAddress={onAddress}
        />
      );
    case 'amounts':
      return desk.work === null ? null : (
        <AmountsView
          language={language}
          desk={desk}
          name={desk.group(groupId)?.name ?? ''}
          typed={typed}
          note={note}
          onTyped={onTyped}
          onRefresh={() => desk.refresh()}
          onNext={seen => {
            // What is on the screen is what goes into the batch.
            if (desk.work?.obs !== seen) {
              return;
            }
            onTyped(typed);
            if (desk.toQr(seen)) {
              go('qr');
            }
          }}
          onBack={back}
          onAddress={onAddress}
        />
      );
    case 'revoke':
      return desk.work === null ? null : (
        <RevokeConfirmView
          language={language}
          desk={desk}
          note={note}
          asking={busy}
          onRefresh={() => desk.refresh()}
          onLost={() => desk.setReceiverLost(true)}
          onRetype={
            fromHistory
              ? () => {
                  desk.dropWork();
                  go('spender');
                }
              : null
          }
          onNext={seen => {
            if (desk.toQr(seen)) {
              go('qr');
            }
          }}
          onBack={back}
          onAddress={onAddress}
        />
      );
    case 'qr':
      return desk.work?.pending ? (
        <QrView
          language={language}
          pending={desk.work.pending}
          toReceiver={desk.work.toReceiver}
          fromReceiver={desk.work.fromReceiver}
          over={
            leaving && (
              <Dialog onDismiss={() => setLeaving(false)}>
                <DialogTitle>{t(language, 'mc.rev.stopTitle')}</DialogTitle>
                <Lead>{t(language, 'mc.rev.stopBody')}</Lead>
                <Button label={t(language, 'bc.qr.leaveNo')} kind="primary" onPress={() => setLeaving(false)} />
                <Button label={t(language, 'mc.rev.stop')} onPress={backFromQr} />
              </Dialog>
            )
          }
          onBack={back}
          onSigned={startScan}
        />
      ) : null;
    case 'scanSigned':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'bc.scanSigned.title')}
          hint={t(language, 'bc.scanSigned.hint')}
          above={registerSteps(1, desk.work?.kind)}
          progress={progress}
          onBack={back}
          onValue={onSignedPart}
        />
      );
    case 'ready':
      return desk.work?.pending ? (
        <ReadyView
          language={language}
          pending={desk.work.pending}
          signed={desk.work.signed ?? []}
          toReceiver={desk.work.toReceiver}
          fromReceiver={desk.work.fromReceiver}
          busy={busy}
          error={note}
          onBack={back}
          onSend={onSend}
        />
      ) : null;
    case 'run':
      return desk.run === null ? null : (
        <RunView
          language={language}
          run={desk.run}
          groupName={(desk.run.newGroup && desk.group(desk.run.setId)?.name) || null}
          fromHistory={fromHistory}
          asking={leaving}
          onAsk={setLeaving}
          onBack={back}
          onResume={() => desk.resumeRun()}
          onEnd={endRun}
          onTx={onTx}
          onAddress={onAddress}
          onAgain={onRunAgain}
          onClose={closeRun}
          offer={offer}
          onOffer={() => {
            setNote(null);
            setDialog(offer === 'group' ? { kind: 'delete' } : { kind: 'remove', wallet: desk.run!.wallets[0] });
          }}
          over={
            doneIn === null || dialog === null ? null : dialog.kind === 'delete' ? (
              <DeleteDialog language={language} asking={busy} error={note} onConfirm={() => deleteGroup(doneIn)} onClose={() => setDialog(null)} />
            ) : dialog.kind === 'remove' ? (
              <RemoveDialog
                language={language}
                wallet={dialog.wallet}
                last={offerSet?.wallets.length === 1}
                asking={busy}
                error={note}
                onConfirm={() => removeFrom(doneIn, dialog.wallet)}
                onClose={() => setDialog(null)}
              />
            ) : null
          }
        />
      );
    case 'lookup':
    case 'spender': {
      const what = screen === 'lookup' ? 'wallet' : 'spender';
      return (
        <ApprovalEntry
          key={screen}
          language={language}
          what={what}
          fromReceiver={what === 'spender' && desk.history !== null && desk.isReceiver(desk.history.wallet)}
          check={text => {
            const r = readApproval(text, what, false);
            return 'error' in r ? r : { error: null, secret: false };
          }}
          onAddress={text => takeApproval(text, what, false)}
          onScan={() => go(screen === 'lookup' ? 'scanLookup' : 'scanSpender')}
          onBack={back}
        />
      );
    }
    case 'scanLookup':
    case 'scanSpender': {
      const what = screen === 'scanLookup' ? 'wallet' : 'spender';
      return (
        <ScanScreen
          key={screen}
          language={language}
          title={t(language, what === 'wallet' ? 'mc.reg.scanWallet' : 'mc.his.scanSpender')}
          hint={t(language, what === 'wallet' ? 'bc.scanWallet.hint' : 'mc.his.scanSpenderHint')}
          onBack={back}
          onValue={text => takeApproval(text, what, true)}
        />
      );
    }
    case 'history':
      return desk.history === null ? null : (
        <HistoryView
          language={language}
          desk={desk}
          note={note}
          copied={copied}
          onRefresh={() => desk.readHistory(desk.history!.wallet)}
          onRevoke={spender => revokeOf(spender, 'history')}
          onAll={openBscScan}
          onTyped={() => go('spender')}
          onCopiedNo={() => setCopied(null)}
          onTx={onTx}
          onAddress={onAddress}
          onBack={back}
        />
      );
    case 'group': {
      const set = desk.group(groupId);
      return set === null ? null : (
        <GroupView
          language={language}
          desk={desk}
          set={set}
          dialog={dialog}
          asking={busy}
          error={note}
          told={told}
          onDialog={d => {
            setNote(null);
            setTold(null);
            setDialog(d);
          }}
          onBack={back}
          onRefresh={() => {
            setTold(null);
            desk.read(groupId);
          }}
          onRevoke={startRevoke}
          onDelete={() => deleteGroup(groupId)}
          onAdd={startAdd}
          onCollect={() => startCollect(groupId, 'group')}
          onAgain={wallets => registerAgain(groupId, wallets)}
          onAddress={onAddress}
          onRemove={w => removeFrom(groupId, w)}
          onRename={name =>
            guarded(async () => {
              const r = await desk.rename(askSave, groupId, name);
              if (r === 'saved') {
                setDialog(null);
              } else if (r !== 'cancelled') {
                setNote(t(language, 'mc.group.nameFailed'));
              }
            })
          }
        />
      );
    }
  }
};

export default CollectFlow;
