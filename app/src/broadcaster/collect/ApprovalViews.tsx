// What one 10mo wallet approved: asking for its
// address, the history, and the address an approval was given to.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Language, t } from '../../strings';
import { Theme } from '../../theme';
import { CollectDesk, isWaiting } from './desk';
import { Given, historyLines } from './lines';
import { Big, Box, Button, Dialog, DialogTitle, Frame, Lead, ListBox, Note, OfflineNote, Outline, Section, WalletRow, keep, styles } from './parts';
import { AddressInput } from './RegisterViews';
import { naming } from './RevokeViews';

type EntryProps = {
  language: Language;
  // The wallet to look up, or the address it approved.
  what: 'wallet' | 'spender';
  fromReceiver: boolean; // the wallet looked up is a collection wallet
  // Why an address cannot be used, without taking it.
  check: (text: string) => { error: string | null; secret: boolean };
  onAddress: (text: string) => void;
  onScan: () => void;
  onBack: () => void;
};

// 2-1, 2-8
export const ApprovalEntry: React.FC<EntryProps> = ({ language, what, fromReceiver, check, onAddress, onScan, onBack }) => {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Frame
      language={language}
      title={t(language, what === 'wallet' ? 'mc.his.title' : 'mc.his.spenderTitle')}
      onBack={onBack}
      footer={
        <Button
          label={t(language, what === 'wallet' ? 'mc.his.go' : 'mc.next')}
          kind="primary"
          disabled={text.trim() === '' || error !== null}
          onPress={() => onAddress(text)}
        />
      }>
      <Big>{t(language, `mc.his.ask.${what}`)}</Big>
      <Lead>{naming(fromReceiver)(language, `mc.his.askSub.${what}`)}</Lead>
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
    </Frame>
  );
};

const Act: React.FC<{ label: string; onPress: () => void }> = ({ label, onPress }) => (
  <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [own.act, pressed && styles.pressed]}>
    <Text style={own.actText}>{label}</Text>
  </Pressable>
);

const Step: React.FC<{ n: number; text: string }> = ({ n, text }) => (
  <View style={own.step}>
    <View style={own.number}>
      <Text style={own.numberText}>{n}</Text>
    </View>
    <Text style={own.stepText}>{keep(text)}</Text>
  </View>
);

type HistoryProps = {
  language: Language;
  desk: CollectDesk;
  note: string | null;
  copied: string | null; // an address brought back from BscScan
  onRefresh: () => void;
  onRevoke: (spender: string) => void;
  onAll: () => void;
  onTyped: () => void;
  onCopiedNo: () => void;
  onTx: (hash: string) => void;
  onAddress: (address: string) => void;
  onBack: () => void;
};

// 2-3, 2-5 ~ 2-7, 2-9, 2-11
export const HistoryView: React.FC<HistoryProps> = ({
  language,
  desk,
  note,
  copied,
  onRefresh,
  onRevoke,
  onAll,
  onTyped,
  onCopiedNo,
  onTx,
  onAddress,
  onBack,
}) => {
  const { wallet, state, reads } = desk.history!;
  const { given, unread, isReceiver } = historyLines(desk);
  // Nothing the app could look for by itself.
  const blank = state === 'ok' && reads.length === 0 && !isReceiver;

  const row = (g: Given) => {
    const waits = g.status === 'other-waiting' || isWaiting(g.status as never);
    return (
      <WalletRow
        key={g.spender}
        name={g.names.length > 0 ? g.names.join(', ') : t(language, 'mc.his.unknown')}
        address={g.spender}
        under={
          <Text style={[styles.status, g.status === 'approved' ? styles.ok : waits ? styles.wait : styles.faint]}>
            {t(language, `mc.st.${g.status}`)}
          </Text>
        }
        right={
          g.canRevoke ? (
            <Act label={t(language, 'mc.step.revoke')} onPress={() => onRevoke(g.spender)} />
          ) : waits ? (
            <Act label={`${t(language, 'mc.his.explorer')} ›`} onPress={() => (g.hash ? onTx(g.hash) : onAddress(wallet))} />
          ) : null
        }
      />
    );
  };

  const found = () => {
    if (state === 'loading') {
      return <Lead>{t(language, 'mc.loading')}</Lead>;
    }
    if (state === 'failed') {
      // What this session sent and does not know the result of stays.
      return (
        <>
          <Section>{given.length > 0 ? t(language, 'mc.his.count', { n: String(given.length) }) : t(language, 'mc.his.list')}</Section>
          {given.length > 0 && <ListBox>{given.map(row)}</ListBox>}
          <OfflineNote language={language} some={false} />
        </>
      );
    }
    if (isReceiver) {
      return <Note kind="plain">{t(language, 'mc.his.isReceiver')}</Note>;
    }
    if (blank) {
      return null;
    }
    return (
      <>
        <Section>{given.length > 0 ? t(language, 'mc.his.count', { n: String(given.length) }) : t(language, 'mc.his.list')}</Section>
        {given.length > 0 && <ListBox>{given.map(row)}</ListBox>}
        {given.length === 0 && unread === 0 && <Note kind="plain">{t(language, 'mc.his.none')}</Note>}
        {unread > 0 && <Note kind="warn">{t(language, 'mc.his.unread', { n: String(unread) })}</Note>}
      </>
    );
  };

  return (
    <Frame
      language={language}
      title={t(language, 'mc.his.title')}
      onBack={onBack}
      onRefresh={blank ? undefined : onRefresh}
      over={
        copied !== null && (
          <Dialog onDismiss={onCopiedNo}>
            <DialogTitle>{t(language, 'mc.his.copied')}</DialogTitle>
            <Text style={own.full}>{copied}</Text>
            <Button label={t(language, 'mc.step.revoke')} kind="primary" onPress={() => onRevoke(copied)} />
            <Button label={t(language, 'mc.close')} onPress={onCopiedNo} />
          </Dialog>
        )
      }>
      {note !== null && <Note kind="bad" title={note} />}
      <Box>
        <Text style={own.label}>{t(language, isReceiver ? 'mc.his.lookedReceiver' : 'mc.his.looked')}</Text>
        <Text style={own.full}>{wallet}</Text>
      </Box>
      {found()}
      {/* Without a node an address found there could not be revoked here. */}
      {state === 'ok' && (
        <>
          <Section>{t(language, blank ? 'mc.his.how' : 'mc.his.others')}</Section>
          <Box>
            <Lead>{t(language, blank ? 'mc.his.howLead' : 'mc.his.othersLead')}</Lead>
            <Step n={1} text={t(language, 'mc.his.s1')} />
            <Step n={2} text={t(language, 'mc.his.s2')} />
            <Step n={3} text={t(language, 'mc.his.s3')} />
            <Outline label={t(language, 'mc.his.all')} onPress={onAll} />
            <Lead>{t(language, 'mc.his.bscscan')}</Lead>
            <View style={styles.rule} />
            <Button label={t(language, 'mc.his.type')} onPress={onTyped} />
          </Box>
        </>
      )}
    </Frame>
  );
};

const own = StyleSheet.create({
  label: { color: Theme.colors.textMuted, fontSize: 14, fontWeight: '700' },
  full: { color: Theme.colors.text, fontSize: 14, lineHeight: 22, fontFamily: 'monospace', fontWeight: '700' },
  act: { minWidth: 92, borderRadius: 11, borderWidth: 1, borderColor: Theme.colors.primary, paddingVertical: 10, paddingHorizontal: 12, alignItems: 'center' },
  actText: { color: Theme.colors.primary, fontSize: 14, fontWeight: '700' },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: Theme.space.sm },
  number: { width: 22, height: 22, borderRadius: 11, backgroundColor: Theme.colors.primaryBg, alignItems: 'center', justifyContent: 'center' },
  numberText: { color: Theme.colors.primary, fontSize: 12, fontWeight: '800' },
  stepText: { flex: 1, color: Theme.colors.text, fontSize: 14, lineHeight: 22 },
});
