// Entering the collection wallet and the 10mo wallets, and the check
// before the batch is made.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { sameAddress } from '../../core/address';
import type { BundleView } from '../../core/collect/bundle';
import { TOPUP_GAS_LIMIT } from '../../core/collect/limits';
import { viewWallet } from '../../core/collect/walletView';
import { Language, t } from '../../strings';
import { Theme } from '../../theme';
import { CollectDesk, Draft, isWaiting } from './desk';
import { askBnb, stopText, waitingStatus } from './lines';
import { Big, Box, Button, Chevron, Frame, Lead, LinkText, Note, OfflineNote, Outline, Pair, ReceiverCard, Section, SmallButton, StopNote, Told, WalletCard, WalletRow, bnbFull, keep, styles } from './parts';

// BNB of the receiver as read when it was entered; null while unknown.
export type ReceiverBnb = bigint | null;

type InputProps = {
  language: Language;
  text: string;
  error: string | null;
  check: (text: string) => { error: string | null; secret: boolean };
  onChange: (text: string, error: string | null) => void;
  onScan: () => void;
};

// An address typed, pasted or read from a QR.
export const AddressInput: React.FC<InputProps> = ({ language, text, error, check, onChange, onScan }) => (
  <>
    <TextInput
      style={[own.input, text !== '' && own.inputMono, error !== null && own.inputBad]}
      value={text}
      onChangeText={value => {
        if (value.trim() === '') {
          onChange('', null);
          return;
        }
        const found = check(value);
        // A private key must not stay on an online phone's screen.
        onChange(found.secret ? '' : value, found.error);
      }}
      placeholder={t(language, 'mc.reg.placeholder')}
      placeholderTextColor={Theme.colors.textFaint}
      selectionColor={Theme.colors.primary}
      autoCapitalize="none"
      autoCorrect={false}
      multiline
    />
    {error !== null && <Text style={own.error}>{keep(error)}</Text>}
    <Outline label={t(language, 'mc.reg.scan')} onPress={onScan} />
  </>
);

type EntryProps = {
  language: Language;
  draft: Draft | null; // null while the receiver is asked for
  bnb: ReceiverBnb;
  // Returns the text to show, or null once the address was taken.
  onAddress: (text: string) => string | null;
  // The reason an address cannot be used, without taking it.
  check: (text: string) => { error: string | null; secret: boolean };
  onScan: () => void;
  onDelete: (wallet: string) => void;
  onAsIs: () => void;
  onBack: () => void;
};

// 3-1, 3-3, 3-8, 3-9, 3-13, 3-14
export const EntryView: React.FC<EntryProps> = ({ language, draft, bnb, onAddress, check, onScan, onDelete, onAsIs, onBack }) => {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const what = draft ? 'Wallet' : 'Receiver';
  const wallets = draft?.wallets ?? [];

  const filled = text.trim() !== '';
  return (
    <Frame
      language={language}
      title={t(language, 'mc.reg.title')}
      onBack={onBack}
      steps={{ kind: 'register', at: 0 }}
      footer={
        !filled && wallets.length > 0 ? (
          <Button label={t(language, 'mc.reg.asIs')} kind="primary" onPress={onAsIs} />
        ) : (
          <Button label={t(language, 'mc.next')} kind="primary" disabled={!filled || error !== null} onPress={() => setError(onAddress(text))} />
        )
      }>
      <Big mark={t(language, draft ? 'mc.wallet' : 'mc.receiver')}>{t(language, `mc.reg.ask${what}`)}</Big>
      <Lead>{t(language, `mc.reg.ask${what}Sub`)}</Lead>
      <AddressInput
        language={language}
        text={text}
        error={error}
        check={check}
        onChange={(value, why) => {
          setText(value);
          setError(why);
        }}
        onScan={onScan}
      />
      {draft && <ReceiverCard language={language} address={draft.receiver} bnb={bnb} bad={bnb === 0n} />}
      {draft && bnb === 0n && <Note kind="warn" title={t(language, 'mc.reg.noBnb')} />}
      {wallets.length > 0 && (
        <View style={styles.list}>
          <Pressable
            onPress={() => setOpen(was => !was)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            style={({ pressed }) => [own.line, pressed && styles.pressed]}>
            <Text style={styles.name}>{t(language, 'mc.reg.list', { n: String(wallets.length) })}</Text>
            <Chevron up={open} />
          </Pressable>
          {open &&
            wallets.map((w, i) => (
              <View key={w} style={styles.line}>
                <WalletRow
                  name={t(language, 'mc.walletN', { n: String(i + 1) })}
                  address={w}
                  right={<SmallButton label={t(language, 'mc.delete')} onPress={() => onDelete(w)} />}
                />
              </View>
            ))}
        </View>
      )}
    </Frame>
  );
};

type EnteredProps = {
  language: Language;
  draft: Draft;
  bnb: ReceiverBnb;
  full: boolean;
  onMore: () => void;
  onNext: () => void;
  onBack: () => void;
  over?: React.ReactNode;
};

// 3-5, 3-11
export const EnteredView: React.FC<EnteredProps> = ({ language, draft, bnb, full, onMore, onNext, onBack, over }) => {
  const n = draft.wallets.length;
  return (
    <Frame
      language={language}
      title={t(language, 'mc.reg.title')}
      onBack={onBack}
      steps={{ kind: 'register', at: 0 }}
      over={over}
      footer={
        full ? (
          <Button label={t(language, 'mc.next')} kind="primary" onPress={onNext} />
        ) : (
          <>
            <Button label={t(language, 'mc.reg.moreYes')} kind="primary" onPress={onMore} />
            <Button label={t(language, 'mc.reg.moreNo')} onPress={onNext} />
          </>
        )
      }>
      <ReceiverCard language={language} address={draft.receiver} bnb={bnb} bad={bnb === 0n} />
      <WalletCard name={t(language, 'mc.walletN', { n: String(n) })} address={draft.wallets[n - 1]} />
      <View style={own.ask}>
        <Big>{t(language, full ? (draft.taken > 0 ? 'mc.reg.fullGroup' : 'mc.reg.full') : 'mc.reg.more')}</Big>
        {full && <Lead>{t(language, 'mc.reg.fullSub')}</Lead>}
      </View>
    </Frame>
  );
};

// What the receiver pays of a batch: the top-ups and their gas. The 10mo
// wallets pay for their own approvals.
export function receiverPays(view: BundleView): { topups: bigint; fee: bigint } {
  const n = BigInt(view.items.filter(i => i.kind === 'topup').length);
  return { topups: view.topupTotal, fee: n * TOPUP_GAS_LIMIT * view.gasPrice };
}

// Nothing when the receiver pays nothing.
export const PaysBox: React.FC<{ language: Language; view: BundleView }> = ({ language, view }) => {
  const pays = receiverPays(view);
  return pays.topups === 0n ? null : (
    <Box>
      <Section>{t(language, 'mc.reg.pays')}</Section>
      <Pair label={t(language, 'mc.reg.topups')} value={`${bnbFull(pays.topups)} BNB`} />
      <Pair label={t(language, 'mc.reg.fee')} value={`${bnbFull(pays.fee)} BNB`} />
      <View style={styles.rule} />
      <Pair strong label={t(language, 'mc.reg.total')} value={t(language, 'mc.max', { amount: bnbFull(pays.topups + pays.fee) })} />
    </Box>
  );
};

type ConfirmProps = {
  language: Language;
  desk: CollectDesk;
  note: string | null;
  asking: boolean;
  onDelete: (wallet: string) => void;
  onRefresh: () => void;
  onNext: () => void;
  onBack: () => void;
  onAddress: (address: string) => void;
};

// 3-6, 3-10, 3-12
export const ConfirmView: React.FC<ConfirmProps> = ({ language, desk, note, asking, onDelete, onRefresh, onNext, onBack, onAddress }) => {
  const work = desk.work!;
  const { obs, prepared } = work;
  const unready = desk.unready();
  const have = obs?.receiver.bnbLatest;
  const short = prepared && !prepared.ok ? prepared.short : undefined;
  const joins = prepared?.ok === true && prepared.pending === null && unready.length === 0 && !desk.busy(work.wallets);
  // While a wallet is not ready its own line says why.
  const stop = prepared && !prepared.ok && prepared.stop !== 'nothing' ? stopText(prepared.stop) : null;
  const offline = work.state === 'failed' || stop === 'mc.offline' || unready.some(u => u.view === 'unreadable');

  // What keeps a wallet from being signed for now.
  const tag = (address: string) => {
    const bad = unready.find(u => sameAddress(u.address, address));
    const seen = obs?.wallets.find(w => sameAddress(w.obs.wallet, address));
    const waits = bad ? isWaiting(bad.view) : desk.busy([address]);
    if (!bad && !waits) {
      return null;
    }
    const status = !bad ? 'other-waiting' : waits && seen ? waitingStatus(seen.obs) : bad.view;
    return (
      <>
        <Text style={[styles.status, waits && styles.wait]}>{t(language, `mc.st.${status}`)}</Text>
        {waits && (
          <>
            <Text style={own.why}>{keep(t(language, `mc.why.${status}`))}</Text>
            <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onAddress(address)} />
          </>
        )}
      </>
    );
  };
  const already = (address: string) => obs?.wallets.some(w => sameAddress(w.obs.wallet, address) && viewWallet(w.obs) === 'approved') === true;
  const ask = short && askBnb(short.cost, work.wallets.length);

  return (
    <Frame
      language={language}
      title={t(language, 'mc.reg.title')}
      onBack={onBack}
      onRefresh={onRefresh}
      steps={{ kind: 'register', at: 0 }}
      footer={
        <Button label={t(language, joins ? 'mc.reg.join' : 'mc.next')} kind="primary" disabled={asking || !desk.canGoOn()} onPress={onNext} />
      }>
      <Big>{t(language, 'mc.reg.confirm')}</Big>
      <Lead>{t(language, 'mc.reg.confirmSub')}</Lead>
      {note !== null && <Told text={note} />}
      <ReceiverCard language={language} address={work.receiver} bnb={have?.ok ? have.value : null} bad={short !== undefined} />
      {ask && (
        <Note kind="bad" title={t(language, 'mc.bnb.short')}>
          {t(language, ask.key, { n: String(work.wallets.length), amount: bnbFull(ask.amount) })}
        </Note>
      )}
      {offline ? (
        <OfflineNote language={language} some={obs !== null} />
      ) : desk.busy([work.receiver]) ? (
        <StopNote language={language} stop="mc.stop.busy" receiver={work.receiver} onAddress={onAddress} />
      ) : (
        stop !== null && <StopNote language={language} stop={stop} receiver={work.receiver} onAddress={onAddress} />
      )}
      {work.wallets.map((w, i) => (
        <WalletCard
          key={w}
          name={t(language, 'mc.walletN', { n: String(i + 1) })}
          address={w}
          done={already(w) ? t(language, 'mc.reg.already') : undefined}
          under={tag(w)}
          right={<SmallButton label={t(language, 'mc.delete')} onPress={() => onDelete(w)} />}
        />
      ))}
      {work.state === 'loading' && <Lead>{t(language, 'mc.loading')}</Lead>}
      {joins && <Note kind="good" title={t(language, 'mc.reg.allAlready')} />}
      {prepared?.ok && prepared.pending && <PaysBox language={language} view={prepared.pending.view} />}
    </Frame>
  );
};

const own = StyleSheet.create({
  input: {
    minHeight: 56,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
    paddingHorizontal: Theme.space.md,
    paddingVertical: Theme.space.sm,
    color: Theme.colors.text,
    fontSize: 15,
  },
  inputMono: { fontSize: 14, fontFamily: 'monospace' },
  inputBad: { borderColor: Theme.colors.dangerText },
  error: { color: Theme.colors.dangerText, fontSize: 14, lineHeight: 20, fontWeight: '700', marginTop: -Theme.space.xs },
  line: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Theme.space.sm,
    paddingHorizontal: Theme.space.md,
    paddingVertical: Theme.space.sm,
  },
  ask: { paddingTop: Theme.space.lg, gap: Theme.space.sm },
  why: { color: Theme.colors.textMuted, fontSize: 12, lineHeight: 18 },
});
