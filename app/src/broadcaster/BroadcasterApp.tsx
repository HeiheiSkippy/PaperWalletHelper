import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Linking, StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import StepBar from '../components/StepBar';
import { createNodes } from '../core/collect/nodes';
import { QrCollector, QrError } from '../core/qr';
import { createClient } from '../core/rpc';
import { ThirdParty, licenseText } from '../licenses';
import { useNavigator } from '../navigation/useNavigator';
import ConsentScreen from '../screens/ConsentScreen';
import LanguageScreen from '../screens/LanguageScreen';
import LicenseTextScreen from '../screens/LicenseTextScreen';
import LicensesScreen from '../screens/LicensesScreen';
import LockScreen from '../screens/LockScreen';
import ScanScreen from '../screens/ScanScreen';
import SettingsScreen from '../screens/SettingsScreen';
import TitleScreen from '../screens/TitleScreen';
import { CONSENT_VERSION, Settings, loadStored, readSettings, saveSettings, settingsTampered } from '../settings';
import { collectStore } from '../specs/NativeCollectStore';
import { settingsStore } from '../specs/NativeSettingsStore';
import { Language, t } from '../strings';
import { BalanceBook, balanceFrom } from './Balances';
import { Holdings } from '../core/btc/mempool';
import CollectFlow from './collect/CollectFlow';
import { CollectDesk } from './collect/desk';
import FinalScreen from './FinalScreen';
import {
  ASSETS,
  Asset,
  FeeChoice,
  Net,
  Pending,
  Signed,
  balanceOf,
  broadcast,
  buildPending,
  errorCode,
  errorIndex,
  evmOutcome,
  txExplorerUrl,
  feeChoices,
  readSigned,
} from './flow';
import HomeScreen from './HomeScreen';
import SendFormScreen, { Draft, emptyPay } from './SendFormScreen';
import SendFromScreen from './SendFromScreen';
import SentScreen from './SentScreen';
import TxQrScreen from './TxQrScreen';
import AssetScreen from './AssetScreen';
import WalletScreen from './WalletScreen';
import LookupScreen from './LookupScreen';
import ReceiveScreen from './ReceiveScreen';
import { Wallet, moveWallet, readWalletQr, readWallets } from './wallets';
import SendRecordDialog, { RecordLine } from './SendRecordDialog';
import { shortGrouped } from './HomeScreen';
import { SendRecord, addRecord, hasResult, markResult, markSubmitted, readRecords, removeRecord } from './sendRecords';
import { sameAddress } from '../core/address';

const APP_NAME = 'PaperWallet Helper Online';

type Screen =
  | 'title'
  | 'language'
  | 'consent'
  | 'lock'
  | 'home'
  | 'collect'
  | 'scanWallet'
  | 'lookup'
  | 'addWallet'
  | 'editWallet'
  | 'receive'
  | 'asset'
  | 'sendFrom'
  | 'scanFrom'
  | 'sendForm'
  | 'scanTo'
  | 'txQr'
  | 'scanSigned'
  | 'final'
  | 'sent'
  | 'settings'
  | 'settingsLanguage'
  | 'consentReview'
  | 'licenses'
  | 'licenseText';

function firstScreen(settings: Settings): Screen {
  if (settings.language === null) {
    return 'language';
  }
  return settings.consentVersion === CONSENT_VERSION ? 'lock' : 'consent';
}

function firstAsset(wallet: Wallet): Asset {
  return ASSETS[wallet.kind][0];
}

function errorText(language: Language, e: unknown): string {
  const code = errorCode(e);
  const text = t(language, `bc.err.${code}`);
  const detail = ['rejected', 'node', 'will-fail', 'network', 'server'].includes(code);
  const index = errorIndex(e);
  const which = index === undefined ? text : `${t(language, 'bc.form.payN', { n: String(index + 1) })}: ${text}`;
  return detail ? `${which}\n${String((e as Error).message).slice(0, 200)}` : which;
}

export default function BroadcasterApp() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <BroadcasterContent />
    </SafeAreaProvider>
  );
}

function BroadcasterContent() {
  const [stored] = useState(loadStored);
  const [settings, setSettings] = useState<Settings>(() => readSettings(stored));
  const [wallets, setWallets] = useState<Wallet[]>(() => readWallets(stored));
  const [tampered] = useState(settingsTampered);
  const nav = useNavigator<Screen>('title');
  const language: Language = settings.language ?? 'ko';
  const [records, setRecords] = useState<SendRecord[]>(() => readRecords(stored));
  const dropRecord = useCallback(
    (id: string) => {
      if (removeRecord(id)) {
        setRecords(readRecords());
      } else {
        Alert.alert(t(language, 'bc.err.save'));
      }
    },
    [language],
  );
  const [recordOpen, setRecordOpen] = useState(false);
  // Removes what is still there of the ticked records and of those whose
  // result was shown; one that could not be removed stays and is said once.
  const closeRecords = useCallback(
    (ticked: string[]) => {
      const left = readRecords().map(r => r.id);
      const failed = ticked.filter(id => left.includes(id) && !removeRecord(id));
      setRecords(readRecords());
      setRecordOpen(false);
      if (failed.length > 0) {
        Alert.alert(t(language, 'bc.err.save'));
      }
    },
    [language],
  );
  useEffect(() => {
    if (records.length === 0) {
      setRecordOpen(false);
    }
  }, [records.length]);
  const net: Net = useMemo(() => ({ fetcher: fetch, client: createClient() }), []);

  // Kept for as long as the app runs: a run goes on being looked up while
  // other screens are open.
  const [desk] = useState(() => new CollectDesk({ nodes: createNodes(), store: collectStore }));
  const bnbOf = useCallback((address: string) => net.client.bnbBalance(address), [net]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        desk.foreground(t(language, 'mc.prompt.open'));
      } else {
        desk.background();
      }
    });
    return () => sub.remove();
  }, [desk, language]);

  // While the app is open, what a receipt says is written into the record; the
  // record stays until the user has seen it in the dialog. Nothing else is
  // judged: a record with an unsent transaction stays until the user ticks it.
  const recordKey = records.map(r => r.id).join(',');
  useEffect(() => {
    const open = readRecords().filter(r => r.txs.every(tx => tx.submitted) && !hasResult(r));
    if (open.length === 0) {
      return;
    }
    let rounds = 0;
    let alive = true;
    const timer = setInterval(async () => {
      rounds++;
      for (const r of open) {
        try {
          const before = readRecords().find(x => x.id === r.id);
          if (before === undefined || hasResult(before)) {
            continue;
          }
          const receipts = await Promise.all(r.txs.map(tx => net.client.receipt(tx.hash)));
          const now = readRecords().find(x => x.id === r.id);
          if (!alive || now === undefined) {
            continue;
          }
          // A failed write is tried again next round, without an alert each time.
          // The list is read again either way: a write can land and still fail
          // its read-back.
          receipts.forEach((x, i) => {
            if (x !== null && now.txs[i].result === undefined) {
              markResult(r.id, i, x.ok);
            }
          });
          if (receipts.some(x => x !== null)) {
            setRecords(readRecords());
          }
        } catch {}
      }
      if (rounds >= 40) {
        clearInterval(timer);
      }
    }, 4_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [net, recordKey]);

  const [book, setBook] = useState<BalanceBook>({});
  const [refreshing, setRefreshing] = useState(false);
  const [candidate, setCandidate] = useState<Wallet | null>(null);
  const [lookup, setLookup] = useState<Wallet | null>(null);
  const [editing, setEditing] = useState<Wallet | null>(null);
  const [receiving, setReceiving] = useState<Wallet | null>(null);
  const [viewing, setViewing] = useState<{ wallet: Wallet; asset: Asset } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [from, setFrom] = useState<Wallet | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [scanAt, setScanAt] = useState(0);
  const [fees, setFees] = useState<Partial<Record<Asset, FeeChoice | 'loading' | 'failed'>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [signed, setSigned] = useState<Signed | null>(null);
  const [txid, setTxid] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [progress, setProgress] = useState<{ got: number; total: number } | null>(null);
  const collector = useRef(new QrCollector());
  const [license, setLicense] = useState<{ title: string; text: string } | null>(null);

  const checkSent = useMemo(() => {
    const loaded = pending?.loaded;
    if (loaded?.kind !== 'evm' || txid === null) {
      return undefined;
    }
    return async () => {
      const outcome = await evmOutcome(net, txid);
      // Kept until the screen that shows it is closed: the user may leave
      // before the outcome comes.
      if (outcome !== 'waiting' && readRecords().some(r => r.id === txid)) {
        markResult(txid, 0, outcome === 'ok');
        setRecords(readRecords());
      }
      return outcome;
    };
  }, [net, pending, txid]);

  // On a failed write the screen keeps the old list, so it never shows a
  // change that will be gone after a restart.
  const save = useCallback(
    (nextSettings: Settings, nextWallets: Wallet[]): boolean => {
      if (!saveSettings(nextSettings, { wallets: nextWallets })) {
        Alert.alert(t(nextSettings.language ?? language, 'bc.err.save'));
        return false;
      }
      setSettings(nextSettings);
      setWallets(nextWallets);
      return true;
    },
    [language],
  );

  const current = useRef(nav.current);
  current.current = nav.current;
  // Each wallet and asset keeps only its newest reading: a slow older reply
  // must not overwrite a newer balance.
  const readings = useRef<Record<string, number>>({});
  const nextReading = (address: string, asset: Asset) => {
    const key = `${address}/${asset}`;
    readings.current[key] = (readings.current[key] ?? 0) + 1;
    const mine = readings.current[key];
    return () => readings.current[key] === mine;
  };

  const loadBalances = useCallback(
    async (list: Wallet[]) => {
      const jobs = list.flatMap(w =>
        ASSETS[w.kind].map(async asset => {
          const latest = nextReading(w.address, asset);
          setBook(b => ({ ...b, [w.address]: { ...b[w.address], [asset]: { status: 'loading' } } }));
          try {
            const held = await balanceOf(net, w, asset);
            if (latest()) {
              setBook(b => ({ ...b, [w.address]: { ...b[w.address], [asset]: balanceFrom(held) } }));
            }
          } catch {
            if (latest()) {
              setBook(b => ({ ...b, [w.address]: { ...b[w.address], [asset]: { status: 'failed' } } }));
            }
          }
        }),
      );
      await Promise.all(jobs);
    },
    [net],
  );

  // The asset screen takes its number when its reading starts, so a slow one
  // finishing later cannot pass for the newest.
  const beginAssetReading = useCallback(() => {
    if (viewing === null) {
      return () => {};
    }
    const { wallet, asset } = viewing;
    const latest = nextReading(wallet.address, asset);
    return (held: Holdings) => {
      if (latest()) {
        setBook(b => ({ ...b, [wallet.address]: { ...b[wallet.address], [asset]: balanceFrom(held) } }));
      }
    };
  }, [viewing]);

  const refreshAll = useCallback(() => {
    setRefreshing(true);
    loadBalances(wallets).finally(() => setRefreshing(false));
  }, [loadBalances, wallets]);

  const loadFees = useCallback(
    (asset: Asset) => {
      if (asset !== 'BTC' && asset !== 'BMB') {
        return;
      }
      setFees(f => ({ ...f, [asset]: 'loading' }));
      feeChoices(net, asset)
        .then(choice => setFees(f => ({ ...f, [asset]: choice })))
        .catch(() => setFees(f => ({ ...f, [asset]: 'failed' })));
    },
    [net],
  );

  const goHome = useCallback(() => {
    nav.reset('home');
    loadBalances(wallets);
  }, [nav, loadBalances, wallets]);

  const startSend = useCallback(
    (wallet: Wallet | null, preset?: Asset) => {
      setError(null);
      if (wallet === null) {
        nav.push('sendFrom');
        return;
      }
      setFrom(wallet);
      const asset = preset ?? firstAsset(wallet);
      setDraft({ asset, pays: [emptyPay], all: false, speed: 'normal' });
      if (book[wallet.address]?.[asset] === undefined) {
        loadBalances([wallet]);
      }
      loadFees(asset);
      nav.push('sendForm');
    },
    [book, loadBalances, loadFees, nav],
  );

  const onWalletQr = useCallback(
    (text: string, next: 'lookup' | 'sendForm'): string | null => {
      const read = readWalletQr(text);
      if (!read.ok) {
        return t(language, `bc.addr.err.${read.code}`);
      }
      const known = wallets.find(w => w.address === read.address);
      if (next === 'sendForm') {
        nav.pop();
        nav.pop();
        startSend(known ?? { kind: read.kind, address: read.address, name: t(language, 'bc.from.scanned'), memo: '' });
        return null;
      }
      const looked = known ?? { kind: read.kind, address: read.address, name: t(language, 'bc.from.scanned'), memo: '' };
      setLookup(looked);
      loadBalances([looked]);
      nav.pop();
      nav.push('lookup');
      return null;
    },
    [language, loadBalances, nav, startSend, wallets],
  );

  const onBuild = useCallback(async () => {
    if (from === null || draft === null) {
      return;
    }
    const choice = fees[draft.asset];
    setBusy(true);
    setError(null);
    try {
      const built = await buildPending(net, {
        wallet: from,
        asset: draft.asset,
        pays: draft.pays.map(p => ({ to: p.to, amount: draft.all ? 'all' : p.amount })),
        feeRate: typeof choice === 'object' ? choice[draft.speed] : undefined,
      });
      // Left the form while the build was running: never show a transaction
      // built from inputs the user is no longer looking at.
      if (current.current !== 'sendForm') {
        return;
      }
      setPending(built);
      nav.push('txQr');
    } catch (e) {
      setError(errorText(language, e));
    } finally {
      setBusy(false);
    }
  }, [draft, fees, from, language, nav, net]);

  const startScanSigned = useCallback(() => {
    collector.current.reset();
    setProgress(null);
    setError(null);
    nav.push('scanSigned');
  }, [nav]);

  const onSignedPart = useCallback(
    (text: string): string | null | undefined => {
      if (pending === null) {
        return null;
      }
      let state;
      try {
        state = collector.current.receive(text);
      } catch (e) {
        collector.current.reset();
        setProgress(null);
        if (e instanceof QrError) {
          return t(language, e.code === 'broken' ? 'bc.err.broken' : 'bc.err.not-signed-qr');
        }
        throw e;
      }
      if (!state.done) {
        setProgress(state.total ? { got: state.got, total: state.total } : null);
        return undefined;
      }
      try {
        setSigned(readSigned(pending, state.payload));
      } catch (e) {
        collector.current.reset();
        setProgress(null);
        return errorText(language, e);
      }
      nav.push('final');
      return null;
    },
    [language, nav, pending],
  );

  // A reply belongs to the transaction it was sent for: once the user has
  // moved on to another transaction, a late reply must not change the screen.
  const signedNow = useRef(signed);
  signedNow.current = signed;
  const onBroadcast = useCallback(async () => {
    if (signed === null) {
      return;
    }
    const stillThis = () => signedNow.current === signed && current.current === 'final';
    if (signed.kind === 'evm' && pending?.loaded.kind === 'evm') {
      const { loaded } = pending;
      const record: SendRecord = {
        id: signed.hash,
        wallet: loaded.from,
        asset: loaded.view.asset,
        created: Date.now(),
        txs: [{ to: loaded.view.to, amount: String(loaded.view.amount), hash: signed.hash, submitted: false }],
      };
      if (!addRecord(record) || !markSubmitted(record.id, 0)) {
        setRecords(readRecords());
        setError(t(language, 'bc.err.save'));
        return;
      }
      setRecords(readRecords());
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const sent = await broadcast(
        net,
        signed,
        () => setNotice(t(language, 'bc.final.slow')),
        outcome => {
          if (!stillThis()) {
            return;
          }
          setUnknown(false);
          setNotice(null);
          if (outcome === 'sent') {
            setTxid(signed.kind === 'btc' ? signed.txid : signed.hash);
            nav.reset('sent');
          } else {
            setError(errorText(language, outcome));
          }
        },
      );
      if (!stillThis()) {
        return;
      }
      if (sent.result === 'sent') {
        setTxid(sent.txid);
        nav.reset('sent');
      } else {
        setNotice(t(language, 'bc.final.unknown'));
        setUnknown(true);
      }
    } catch (e) {
      if (stillThis()) {
        setNotice(null);
        setError(errorText(language, e));
      }
    } finally {
      setBusy(false);
    }
  }, [language, nav, net, pending, signed]);

  const screen = nav.current;

  const leaveQr = useCallback(() => {
    Alert.alert(t(language, 'bc.qr.leaveTitle'), undefined, [
      { text: t(language, 'bc.qr.leaveNo'), style: 'cancel' },
      { text: t(language, 'bc.qr.leaveYes'), style: 'destructive', onPress: goHome },
    ]);
  }, [goHome, language]);
  const closeSent = useCallback(
    (shown: boolean) => {
      if (shown && txid !== null && readRecords().some(r => r.id === txid)) {
        dropRecord(txid);
      }
      setPending(null);
      setSigned(null);
      setTxid(null);
      goHome();
    },
    [dropRecord, goHome, txid],
  );
  const { setBackAction } = nav;
  useEffect(() => {
    if (screen === 'collect') {
      return; // the collect screens set their own
    }
    setBackAction(
      screen === 'final' && busy
        ? () => {}
        : screen === 'txQr'
          ? leaveQr
          : screen === 'sent'
            ? () => closeSent(false) // the record stays and shows in the dialog
            : null,
    );
  }, [busy, closeSent, leaveQr, screen, setBackAction]);

  useEffect(() => {
    if (screen === 'sendForm' || screen === 'home') {
      setPending(null);
      setSigned(null);
      setNotice(null);
      setUnknown(false);
    }
  }, [screen]);

  const steps = (at: number) => (
    <StepBar steps={[t(language, 'bc.step.build'), t(language, 'bc.step.sign'), t(language, 'bc.step.send')]} at={at} />
  );

  switch (nav.current) {
    case 'title':
      return (
        <TitleScreen
          appName={APP_NAME}
          logo={require('../assets/title-online.png')}
          onDone={() => nav.reset(firstScreen(settings))}
        />
      );
    case 'language':
      return (
        <LanguageScreen
          language={language}
          onSelect={code => setSettings({ ...settings, language: code })}
          onNext={() => {
            if (save({ ...settings, language }, wallets)) {
              nav.reset('consent');
            }
          }}
        />
      );
    case 'consent':
      return (
        <ConsentScreen
          appName={APP_NAME}
          language={language}
          onDone={() => {
            if (save({ ...settings, language, consentVersion: CONSENT_VERSION }, wallets)) {
              nav.reset('lock');
            }
          }}
        />
      );
    case 'lock':
      return (
        <LockScreen
          appName={APP_NAME}
          language={language}
          onUnlocked={() => {
            setRecordOpen(readRecords().length > 0);
            goHome();
          }}
        />
      );
    case 'home':
      return (
        <HomeScreen
          language={language}
          tampered={tampered}
          wallets={wallets}
          book={book}
          refreshing={refreshing}
          onRefresh={refreshAll}
          expanded={expanded}
          onLookup={() => nav.push('scanWallet')}
          onCollect={() => nav.push('collect')}
          onToggle={w => {
            const opening = !expanded.has(w.address);
            setExpanded(was => {
              const next = new Set(was);
              if (!next.delete(w.address)) {
                next.add(w.address);
              }
              return next;
            });
            if (opening) {
              loadBalances([w]);
            }
          }}
          onReload={w => loadBalances([w])}
          onEdit={w => {
            setEditing(w);
            nav.push('editWallet');
          }}
          onAsset={(w, asset) => {
            setViewing({ wallet: w, asset });
            nav.push('asset');
          }}
          onReceive={w => {
            setReceiving(w);
            nav.push('receive');
          }}
          onSendFrom={w => startSend(w)}
          onMove={(i, step) => save(settings, moveWallet(wallets, i, step))}
          onSettings={() => nav.push('settings')}
          notices={
            records.length > 0 && (
              <>
                <RecordLine language={language} count={records.length} onPress={() => setRecordOpen(true)} />
                {recordOpen && (
                  <SendRecordDialog
                    language={language}
                    records={records}
                    nameOf={r => wallets.find(w => sameAddress(w.address, r.wallet))?.name ?? shortGrouped(r.wallet)}
                    onExplorer={hash => Linking.openURL(txExplorerUrl('BSC', hash))}
                    onClose={closeRecords}
                    onDismiss={() => setRecordOpen(false)}
                  />
                )}
              </>
            )
          }
        />
      );
    case 'collect':
      return (
        <CollectFlow
          language={language}
          desk={desk}
          bnbOf={bnbOf}
          onHome={goHome}
          onBackAction={setBackAction}
          onTx={hash => Linking.openURL(txExplorerUrl('BSC', hash))}
          onAddress={address => Linking.openURL(`https://bscscan.com/address/${address}`)}
        />
      );
    case 'scanWallet':
    case 'scanFrom':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'bc.scanWallet.title')}
          hint={t(language, 'bc.scanWallet.hint')}
          above={nav.current === 'scanFrom' ? steps(0) : undefined}
          onBack={nav.pop}
          onValue={text => onWalletQr(text, nav.current === 'scanFrom' ? 'sendForm' : 'lookup')}
        />
      );
    case 'lookup':
      return lookup === null ? null : (
        <LookupScreen
          language={language}
          wallet={lookup}
          registered={wallets.some(w => w.address === lookup.address)}
          book={book}
          onBack={nav.pop}
          onReload={() => loadBalances([lookup])}
          onAsset={asset => {
            setViewing({ wallet: lookup, asset });
            nav.push('asset');
          }}
          onReceive={() => {
            setReceiving(lookup);
            nav.push('receive');
          }}
          onRegister={() => {
            setCandidate({
              ...lookup,
              name: t(language, 'bc.add.defaultName', { n: String(wallets.length + 1) }),
            });
            nav.push('addWallet');
          }}
          onSend={() => startSend(lookup)}
        />
      );
    case 'addWallet':
      return candidate === null ? null : (
        <WalletScreen
          language={language}
          mode="add"
          wallet={candidate}
          exists={wallets.some(w => w.address === candidate.address)}
          onBack={() => nav.reset('home')}
          onSave={w => {
            if (save(settings, [...wallets, w])) {
              nav.reset('home');
              loadBalances([w]);
            }
          }}
        />
      );
    case 'editWallet':
      return editing === null ? null : (
        <WalletScreen
          language={language}
          mode="edit"
          wallet={editing}
          onBack={nav.pop}
          onSave={edited => {
            if (save(settings, wallets.map(w => (w.address === edited.address ? edited : w)))) {
              nav.pop();
            }
          }}
          onRemove={() => {
            if (save(settings, wallets.filter(w => w.address !== editing.address))) {
              nav.pop();
            }
          }}
        />
      );
    case 'receive':
      return receiving === null ? null : <ReceiveScreen language={language} wallet={receiving} onBack={nav.pop} />;
    case 'asset':
      return viewing === null ? null : (
        <AssetScreen
          language={language}
          net={net}
          wallet={viewing.wallet}
          asset={viewing.asset}
          balance={book[viewing.wallet.address]?.[viewing.asset]}
          beginReading={beginAssetReading}
          onBack={nav.pop}
          onSend={() => startSend(viewing.wallet, viewing.asset)}
        />
      );
    case 'sendFrom':
      return (
        <SendFromScreen
          language={language}
          wallets={wallets}
          steps={steps(0)}
          onBack={nav.pop}
          onPick={w => {
            nav.pop();
            startSend(w);
          }}
          onScan={() => nav.push('scanFrom')}
        />
      );
    case 'sendForm':
      return from === null || draft === null ? null : (
        <SendFormScreen
          language={language}
          wallet={from}
          draft={draft}
          balance={book[from.address]?.[draft.asset]}
          fees={fees[draft.asset] ?? 'loading'}
          busy={busy}
          error={error}
          unsettled={records.some(r => sameAddress(r.wallet, from.address) && r.asset === draft.asset)}
          steps={steps(0)}
          onDraft={next => {
            if (next.asset !== draft.asset) {
              loadFees(next.asset);
              if (book[from.address]?.[next.asset] === undefined) {
                loadBalances([from]);
              }
            }
            setError(null);
            setDraft(next);
          }}
          onBack={nav.pop}
          onChangeFrom={() => {
            nav.pop();
            startSend(null);
          }}
          onScanTo={index => {
            setScanAt(index);
            nav.push('scanTo');
          }}
          onBuild={onBuild}
        />
      );
    case 'scanTo':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'bc.scanTo.title')}
          hint={t(language, 'bc.scanTo.hint')}
          above={steps(0)}
          onBack={nav.pop}
          onValue={text => {
            const read = readWalletQr(text, 'recipient');
            if (!read.ok || from === null || draft === null || read.kind !== from.kind) {
              return t(language, read.ok || (read.code !== 'private-key' && read.code !== 'request') ? 'bc.scanTo.err' : `bc.addr.err.${read.code}`);
            }
            setDraft({ ...draft, pays: draft.pays.map((p, i) => (i === scanAt ? { ...p, to: read.address } : p)) });
            nav.pop();
            return null;
          }}
        />
      );
    case 'txQr':
      return pending === null ? null : (
        <TxQrScreen
          language={language}
          pending={pending}
          steps={steps(1)}
          onBack={leaveQr}
          onLoadSigned={startScanSigned}
        />
      );
    case 'scanSigned':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'bc.scanSigned.title')}
          hint={t(language, 'bc.scanSigned.hint')}
          above={steps(1)}
          progress={progress}
          onBack={nav.pop}
          onValue={onSignedPart}
        />
      );
    case 'final':
      return pending === null ? null : (
        <FinalScreen
          language={language}
          pending={pending}
          steps={steps(2)}
          busy={busy}
          error={error}
          notice={notice}
          unknown={unknown}
          onBack={() => nav.popTo('txQr')}
          onSend={onBroadcast}
          onClose={goHome}
        />
      );
    case 'sent':
      return pending === null || txid === null ? null : (
        <SentScreen
          language={language}
          loaded={pending.loaded}
          txid={txid}
          check={checkSent}
          onExplorer={() => Linking.openURL(txExplorerUrl(pending.chain, txid))}
          onClose={closeSent}
        />
      );
    case 'settings':
      return (
        <SettingsScreen
          language={language}
          version={settingsStore().getAppVersion()}
          onBack={nav.pop}
          onLanguage={() => nav.push('settingsLanguage')}
          onConsent={() => nav.push('consentReview')}
          onLicenses={() => nav.push('licenses')}
        />
      );
    case 'consentReview':
      return <ConsentScreen appName={APP_NAME} language={language} mode="review" onDone={nav.pop} />;
    case 'licenses':
      return (
        <LicensesScreen
          language={language}
          appName={APP_NAME}
          onBack={nav.pop}
          onApp={() => {
            setLicense({ title: APP_NAME, text: t(language, 'licenses.appNotice') });
            nav.push('licenseText');
          }}
          onItem={(item: ThirdParty) => {
            setLicense({ title: item.name, text: licenseText(item) });
            nav.push('licenseText');
          }}
        />
      );
    case 'licenseText':
      return license === null ? null : (
        <LicenseTextScreen language={language} title={license.title} text={license.text} onBack={nav.pop} />
      );
    case 'settingsLanguage':
      return (
        <LanguageScreen
          language={language}
          mode="settings"
          onSelect={code => save({ ...settings, language: code }, wallets)}
          onBack={nav.pop}
        />
      );
  }
}
