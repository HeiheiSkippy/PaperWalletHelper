import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import StepBar from '../components/StepBar';
import { CollectHeader, CollectWork, QrCollector, QrError } from '../core/qr';
import type { BundleView } from '../core/collect/bundle';
import type { Refusal } from '../core/collect/explain';
import type { KeyNeed } from '../core/collect/signSession';
import { useNavigator } from '../navigation/useNavigator';
import { ThirdParty, licenseText } from '../licenses';
import ConsentScreen from '../screens/ConsentScreen';
import LanguageScreen from '../screens/LanguageScreen';
import LicenseTextScreen from '../screens/LicenseTextScreen';
import LicensesScreen from '../screens/LicensesScreen';
import LockScreen from '../screens/LockScreen';
import ScanScreen from '../screens/ScanScreen';
import SettingsScreen from '../screens/SettingsScreen';
import TitleScreen from '../screens/TitleScreen';
import { CONSENT_VERSION, Settings, loadSettings, saveSettings, settingsTampered } from '../settings';
import { settingsStore } from '../specs/NativeSettingsStore';
import { Language, t } from '../strings';
import { Loaded } from '../tx';
import AddressScreen from './AddressScreen';
import CollectKeys from './CollectKeys';
import CollectLeaveOut from './CollectLeaveOut';
import CollectRefusedScreen from './CollectRefusedScreen';
import CollectResultScreen from './CollectResultScreen';
import CollectReviewScreen from './CollectReviewScreen';
import { CollectHolder, HolderKey, ScanGate } from './collectHolder';
import { KeyAddresses, addressesOfKeyQr, load, signLoaded } from './flow';
import HomeScreen from './HomeScreen';
import ResultScreen from './ResultScreen';
import ReviewScreen from './ReviewScreen';
import TxSummary from '../components/TxSummary';
import { Button } from '../components/ui';

const APP_NAME = 'PaperWallet Helper Offline';

const CHECK_DELAY_MS = 100;
const COLLECT_SCREENS: ReadonlySet<string> = new Set(['scanTx', 'collectReview', 'collectRefused', 'collectKeys', 'collectResult']);

type Screen =
  | 'title'
  | 'language'
  | 'consent'
  | 'lock'
  | 'home'
  | 'scanTx'
  | 'review'
  | 'scanKey'
  | 'result'
  | 'collectReview'
  | 'collectRefused'
  | 'collectKeys'
  | 'collectResult'
  | 'scanAddressKey'
  | 'addresses'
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

export default function SignerApp() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <SignerContent />
    </SafeAreaProvider>
  );
}

function SignerContent() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [tampered] = useState(settingsTampered);
  const nav = useNavigator<Screen>('title');
  const language: Language = settings.language ?? 'ko';

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [parts, setParts] = useState<string[]>([]);
  const [addresses, setAddresses] = useState<KeyAddresses | null>(null);
  const [progress, setProgress] = useState<{ got: number; total: number } | null>(null);
  const collector = useRef(new QrCollector());
  const [license, setLicense] = useState<{ title: string; text: string } | null>(null);

  // MOVN collection: the one signing session, held here and dropped in one place.
  const holder = useRef(new CollectHolder());
  const [collectGen, setCollectGen] = useState(-1);
  const txGate = useRef(new ScanGate());
  const [txGen, setTxGen] = useState(-1);
  const [collectView, setCollectView] = useState<BundleView | null>(null);
  const [needs, setNeeds] = useState<KeyNeed[]>([]);
  const [refused, setRefused] = useState<{ header: CollectHeader; refusal: Refusal } | null>(null);
  const [collectDone, setCollectDone] = useState<{ parts: string[]; work: CollectWork; wallets: number; left: number[] } | null>(null);
  // The wallets the open question would leave out of a revoke.
  const [leaving, setLeaving] = useState<string[] | null>(null);
  const [checking, setChecking] = useState(false);

  const dropCollect = useCallback(() => {
    holder.current.drop();
    txGate.current.close();
    collector.current.reset();
    setProgress(null);
    setCollectGen(-1);
    setCollectView(null);
    setNeeds([]);
    setRefused(null);
    setCollectDone(null);
    setLeaving(null);
    setChecking(false);
  }, []);
  useEffect(() => dropCollect, [dropCollect]);

  // On a failed write the screen keeps the old settings, so it never shows a
  // choice that will be gone after a restart.
  const update = useCallback((next: Settings): boolean => {
    if (!saveSettings(next)) {
      Alert.alert(t(next.language ?? 'ko', 'bc.err.save'));
      return false;
    }
    setSettings(next);
    return true;
  }, []);

  const startScan = useCallback(() => {
    dropCollect();
    setTxGen(txGate.current.open());
    nav.push('scanTx');
  }, [dropCollect, nav]);

  const leaveScan = useCallback(() => {
    dropCollect();
    nav.pop();
  }, [dropCollect, nav]);

  const onTxPart = useCallback(
    (gen: number, text: string): string | null | undefined | false => {
      if (!txGate.current.takes(gen)) {
        return false;
      }
      let state;
      try {
        state = collector.current.receive(text);
      } catch (e) {
        collector.current.reset();
        setProgress(null);
        if (e instanceof QrError) {
          return t(language, `signer.scanTx.err.${e.code}`);
        }
        throw e;
      }
      if (!state.done) {
        setProgress(state.total ? { got: state.got, total: state.total } : null);
        return undefined;
      }
      if (state.payload.kind === 'collect-batch') {
        txGate.current.close();
        const bundle = state.payload.bundle;
        const opened = holder.current.open(bundle);
        if (opened.ok) {
          setCollectGen(opened.gen);
          setCollectView(opened.view);
          setNeeds(holder.current.needs());
          nav.push('collectReview');
        } else {
          setRefused({ header: bundle.header, refusal: opened.refusal });
          nav.push('collectRefused');
        }
        return null;
      }
      const result = load(state.payload);
      if (!result.ok) {
        collector.current.reset();
        setProgress(null);
        return result.code === 'signed-qr'
          ? t(language, 'signer.scanTx.err.signed-qr')
          : t(language, `signer.err.${result.code}`);
      }
      txGate.current.close();
      setLoaded(result.loaded);
      nav.push('review');
      return null;
    },
    [language, nav],
  );

  const onKey = useCallback(
    (text: string): string | null => {
      if (loaded === null) {
        return null;
      }
      const result = signLoaded(loaded, text);
      if (!result.ok) {
        return t(language, `signer.err.${result.code}`);
      }
      setParts(result.parts);
      nav.push('result');
      return null;
    },
    [language, loaded, nav],
  );

  const signCollect = useCallback(() => {
    if (holder.current.startKeys(collectGen)) {
      nav.push('collectKeys');
    }
  }, [collectGen, nav]);

  const showCollectResult = useCallback(
    (step: Extract<HolderKey, { kind: 'done' }>) => {
      setCollectGen(-1);
      setLeaving(null);
      setChecking(false);
      setCollectDone(step);
      nav.reset('collectResult');
    },
    [nav],
  );

  // Each key QR goes straight into the session; the text is not kept.
  const onCollectKey = useCallback(
    (text: string): string | null | undefined | false => {
      const step = holder.current.key(collectGen, text);
      switch (step.kind) {
        case 'ignore':
        case 'keep':
          return false;
        case 'done':
          showCollectResult(step);
          return null;
        case 'last':
          setNeeds(holder.current.needs());
          setChecking(true);
          return null;
        case 'more':
          setNeeds(holder.current.needs());
          return undefined;
        case 'say':
          setNeeds(holder.current.needs());
          return t(language, `signer.err.${step.code}`);
        case 'ended':
          setNeeds([]);
          return t(language, `signer.err.${step.code}`);
      }
    },
    [collectGen, language, showCollectResult],
  );

  const backHome = useCallback(() => {
    dropCollect();
    setLoaded(null);
    setParts([]);
    setAddresses(null);
    nav.reset('home');
  }, [dropCollect, nav]);

  const quitKeys = useCallback(() => {
    holder.current.pause();
    const keep = () => holder.current.resume(collectGen);
    Alert.alert(
      t(language, 'collect.quit.title'),
      undefined,
      [
        { text: t(language, 'collect.quit.keep'), style: 'cancel', onPress: keep },
        { text: t(language, 'collect.quit.stop'), style: 'destructive', onPress: backHome },
      ],
      { cancelable: true, onDismiss: keep },
    );
  }, [backHome, collectGen, language]);

  // Reading stops, so the list cannot change under the question.
  const askLeave = useCallback(() => {
    const wallets = holder.current.leavable();
    // The last key may have been read just before the tap.
    if (wallets.length === 0) {
      return;
    }
    holder.current.pause();
    setLeaving(wallets);
  }, []);

  // A tap from before a drop must not close the question of a newer session.
  const keepReading = useCallback(() => {
    if (collectGen !== holder.current.generation()) {
      return;
    }
    setLeaving(null);
    holder.current.resume(collectGen);
  }, [collectGen]);

  const finishCollect = useCallback(() => {
    const step =
      leaving === null ? holder.current.finish(collectGen) : holder.current.finishWithout(collectGen, leaving);
    if (step.kind === 'done') {
      showCollectResult(step);
    } else if (step.kind === 'ended') {
      backHome();
      Alert.alert(t(language, `signer.err.${step.code}`));
    } else {
      setChecking(false);
      keepReading();
    }
  }, [backHome, collectGen, keepReading, language, leaving, showCollectResult]);

  // The check blocks the screen, so the notice has to be drawn first.
  const finishNow = useRef(finishCollect);
  finishNow.current = finishCollect;
  useEffect(() => {
    if (!checking) {
      return;
    }
    const timer = setTimeout(() => finishNow.current(), CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [checking]);

  // Phone back on the collect screens ends the work like the screen buttons.
  useEffect(() => {
    const c = nav.current;
    nav.setBackAction(
      c === 'collectKeys' ? (checking ? () => undefined : leaving !== null ? keepReading : quitKeys) : c === 'collectReview' || c === 'collectRefused' || c === 'collectResult' || c === 'review' || c === 'result' ? backHome : c === 'scanTx' ? leaveScan : null,
    );
  }, [nav, quitKeys, backHome, leaveScan, leaving, keepReading, checking]);

  // Leaving the app drops the work; the process is also ended in onStop.
  const screenNow = useRef(nav.current);
  screenNow.current = nav.current;
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background' && COLLECT_SCREENS.has(screenNow.current)) {
        backHome();
      }
    });
    return () => sub.remove();
  }, [backHome]);

  const onAddressKey = useCallback(
    (text: string): string | null => {
      const result = addressesOfKeyQr(text);
      if (!result.ok) {
        return t(language, `signer.err.${result.code}`);
      }
      setAddresses(result.addresses);
      nav.push('addresses');
      return null;
    },
    [language, nav],
  );

  const steps = [t(language, 'signer.step.tx'), t(language, 'signer.step.review'), t(language, 'signer.step.sign')];

  switch (nav.current) {
    case 'title':
      return (
        <TitleScreen
          appName={APP_NAME}
          logo={require('../assets/title-offline.png')}
          onDone={() => nav.reset(firstScreen(settings))}
        />
      );
    case 'language':
      return (
        <LanguageScreen
          language={language}
          onSelect={code => setSettings({ ...settings, language: code })}
          onNext={() => {
            if (update({ ...settings, language })) {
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
            if (update({ ...settings, language, consentVersion: CONSENT_VERSION })) {
              nav.reset('lock');
            }
          }}
        />
      );
    case 'lock':
      return <LockScreen appName={APP_NAME} language={language} onUnlocked={() => nav.reset('home')} />;
    case 'home':
      return (
        <HomeScreen
          language={language}
          tampered={tampered}
          onLoad={startScan}
          onAddresses={() => nav.push('scanAddressKey')}
          onSettings={() => nav.push('settings')}
        />
      );
    case 'scanTx':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'signer.scanTx.title')}
          hint={t(language, 'signer.scanTx.hint')}
          above={<StepBar steps={steps} at={0} />}
          progress={progress}
          onBack={leaveScan}
          onValue={text => onTxPart(txGen, text)}
        />
      );
    case 'review':
      return loaded === null ? null : (
        <ReviewScreen
          language={language}
          loaded={loaded}
          steps={<StepBar steps={steps} at={1} />}
          onBack={backHome}
          onSign={() => nav.push('scanKey')}
        />
      );
    case 'scanKey':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'signer.scanKey.title')}
          hint={t(language, 'signer.scanKey.hint')}
          above={<StepBar steps={steps} at={2} />}
          below={
            loaded !== null && (
              <TxSummary language={language} loaded={loaded} title={t(language, 'signer.summary.title')} />
            )
          }
          onBack={nav.pop}
          onValue={onKey}
        />
      );
    case 'result':
      return loaded === null ? null : (
        <ResultScreen language={language} loaded={loaded} parts={parts} onClose={backHome} />
      );
    case 'collectReview':
      return collectView === null ? null : (
        <CollectReviewScreen
          language={language}
          view={collectView}
          steps={<StepBar steps={steps} at={1} />}
          onBack={backHome}
          onSign={signCollect}
        />
      );
    case 'collectRefused':
      return refused === null ? null : (
        <CollectRefusedScreen
          language={language}
          header={refused.header}
          refusal={refused.refusal}
          steps={<StepBar steps={steps} at={1} />}
          onClose={backHome}
        />
      );
    case 'collectKeys':
      return collectView === null ? null : (
        <ScanScreen
          language={language}
          title={t(language, 'signer.scanKey.title')}
          hint={t(language, 'signer.scanKey.hint')}
          above={<StepBar steps={steps} at={2} />}
          below={<CollectKeys language={language} view={collectView} needs={needs} checking={checking} />}
          busy={checking ? t(language, 'collect.keys.checking') : undefined}
          footer={
            !checking && holder.current.leavable().length > 0 && (
              <Button label={t(language, 'collect.leave.button')} onPress={askLeave} />
            )
          }
          over={
            leaving !== null && !checking && (
              <CollectLeaveOut
                language={language}
                view={collectView}
                wallets={leaving}
                onConfirm={() => setChecking(true)}
                onKeep={keepReading}
              />
            )
          }
          onBack={checking ? () => undefined : quitKeys}
          onValue={onCollectKey}
        />
      );
    case 'collectResult':
      return collectDone === null ? null : (
        <CollectResultScreen
          language={language}
          parts={collectDone.parts}
          work={collectDone.work}
          wallets={collectDone.wallets}
          left={collectDone.left}
          onClose={backHome}
        />
      );
    case 'scanAddressKey':
      return (
        <ScanScreen
          language={language}
          title={t(language, 'signer.addr.title')}
          hint={t(language, 'signer.addr.scanHint')}
          onBack={nav.pop}
          onValue={onAddressKey}
        />
      );
    case 'addresses':
      return addresses === null ? null : (
        <AddressScreen language={language} addresses={addresses} onClose={backHome} />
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
          onSelect={code => update({ ...settings, language: code })}
          onBack={nav.pop}
        />
      );
  }
}
