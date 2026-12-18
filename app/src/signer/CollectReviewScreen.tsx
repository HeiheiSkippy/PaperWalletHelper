import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenHeader from '../components/ScreenHeader';
import { useReadToEnd } from '../components/useReadToEnd';
import { Button } from '../components/ui';
import { sameAddress } from '../core/address';
import type { BundleItem, BundleView } from '../core/collect/bundle';
import { BNB_DECIMALS } from '../core/evm/send';
import { MOVN_DECIMALS } from '../core/chain';
import { formatAmount } from '../core/units';
import { Language, t } from '../strings';
import { Theme } from '../theme';

type Props = {
  language: Language;
  view: BundleView;
  steps?: React.ReactNode;
  onBack: () => void;
  onSign: () => void;
};

const ReviewRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <View style={styles.row}>
    <Text style={styles.rowLabel}>{label}</Text>
    <Text style={styles.rowValue}>{value}</Text>
  </View>
);

function walletNumber(view: BundleView, address: string): string {
  return String(view.wallets.findIndex(w => sameAddress(w, address)) + 1);
}

const TxCard: React.FC<{ language: Language; view: BundleView; item: BundleItem }> = ({ language, view, item }) => {
  const n = walletNumber(view, item.wallet);
  if (item.kind === 'topup') {
    return (
      <View style={styles.card}>
        <View style={styles.cardHead}>
          <Text style={styles.cardTitle}>{t(language, 'collect.tx.topup')}</Text>
          <Text style={styles.tag}>{t(language, 'collect.tag.topup')}</Text>
        </View>
        <Text style={styles.line}>{t(language, 'collect.tx.topupLine', { n, amount: formatAmount(item.amount, BNB_DECIMALS) })}</Text>
        <Text style={styles.addrDim}>{item.wallet}</Text>
      </View>
    );
  }
  const tag = item.kind === 'approve' ? 'collect.tag.approve' : item.kind === 'revoke' ? 'collect.tag.revoke' : 'collect.tag.collect';
  const line =
    item.kind === 'approve'
      ? t(language, 'collect.tx.approveLine')
      : item.kind === 'revoke'
        ? t(language, 'collect.tx.revokeLine')
        : t(language, 'collect.tx.collectLine', { amount: formatAmount(item.amount, MOVN_DECIMALS) });
  const ownGas = item.kind === 'revoke' && view.receiver === null;
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{t(language, 'collect.wallet', { n })}</Text>
        <Text style={styles.tag}>{t(language, tag)}</Text>
      </View>
      <Text style={styles.addr}>{item.wallet}</Text>
      <Text style={styles.line}>{line}</Text>
      {ownGas && <Text style={styles.small}>{t(language, 'collect.tx.ownGas')}</Text>}
    </View>
  );
};

// The batch as checked by the allow table, shown before any key is read. A
// registration leads with its warning and a tick box; every batch must be
// scrolled to its end before it can be signed.
const CollectReviewScreen: React.FC<Props> = ({ language, view, steps, onBack, onSign }) => {
  const insets = useSafeAreaInsets();
  const [checked, setChecked] = useState(false);
  const { atEnd, scroll } = useReadToEnd();
  const register = view.work === 'register';

  const movn = view.items.filter(i => i.kind === 'collect').reduce((sum, i) => sum + i.amount, 0n);
  const sub =
    view.work === 'collect'
      ? t(language, 'collect.sub.collect')
      : view.work === 'revoke'
        ? t(language, view.receiver !== null ? 'collect.sub.revokeSet' : 'collect.sub.revokeOther')
        : null;
  const ready = atEnd && (!register || checked);

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + Theme.space.lg }]}>
      <ScreenHeader title={t(language, 'signer.review.title')} onBack={onBack} backLabel={t(language, 'nav.back')} />
      {steps}
      <ScrollView
        contentContainerStyle={styles.body}
        {...scroll}>
        {register && (
          <View style={styles.warn}>
            <Text style={styles.workTitle}>{t(language, 'collect.work.register')}</Text>
            <Text style={styles.warnTitle}>{t(language, 'collect.warn.title')}</Text>
            <Text style={styles.warnText}>{t(language, 'collect.warn.body1')}</Text>
            <Text style={styles.warnText}>{t(language, 'collect.warn.body2')}</Text>
            <Pressable
              style={styles.check}
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
              onPress={() => setChecked(c => !c)}>
              <View style={[styles.box, checked && styles.boxOn]}>{checked && <Text style={styles.boxMark}>✓</Text>}</View>
              <Text style={styles.checkText}>{t(language, 'collect.warn.check')}</Text>
            </Pressable>
          </View>
        )}
        {register && <Text style={styles.section}>{t(language, 'collect.txContent')}</Text>}

        <View style={styles.work}>
          {!register && <Text style={styles.workTitle}>{t(language, `collect.work.${view.work}`)}</Text>}
          {sub !== null && <Text style={styles.sub}>{sub}</Text>}
          {view.work === 'revoke' ? (
            <>
              <Text style={styles.label}>
                {t(language, view.receiver !== null ? 'collect.label.spenderSet' : 'collect.label.spender')}
              </Text>
              <Text style={styles.addrBig}>{view.other}</Text>
            </>
          ) : (
            <>
              <Text style={styles.label}>
                {t(language, view.work === 'collect' ? 'collect.label.receiverTo' : 'collect.label.receiver')}
              </Text>
              <Text style={styles.addr}>{view.receiver}</Text>
            </>
          )}
          <View style={styles.rows}>
            {view.work === 'collect' ? (
              <ReviewRow label={t(language, 'collect.row.collectTotal')} value={`${formatAmount(movn, MOVN_DECIMALS)} MOVN`} />
            ) : (
              <ReviewRow label={t(language, 'collect.row.wallets')} value={t(language, 'collect.row.walletsValue', { n: String(view.wallets.length) })} />
            )}
            <ReviewRow label={t(language, 'collect.row.txs')} value={t(language, 'collect.row.txsValue', { n: String(view.items.length) })} />
            {view.topupTotal > 0n && (
              <ReviewRow label={t(language, 'collect.row.topupTotal')} value={`${formatAmount(view.topupTotal, BNB_DECIMALS)} BNB`} />
            )}
            <ReviewRow label={t(language, 'collect.row.maxFee')} value={`${formatAmount(view.maxFee, BNB_DECIMALS)} BNB`} />
          </View>
        </View>

        {view.items.map((item, i) => (
          <TxCard key={i} language={language} view={view} item={item} />
        ))}

        {view.work === 'collect' && <Text style={styles.note}>{t(language, 'collect.note.collectKey')}</Text>}
        {view.work === 'revoke' && view.receiver === null && (
          <Text style={styles.note}>{t(language, 'collect.note.revokeOther')}</Text>
        )}
      </ScrollView>
      <View style={styles.footer}>
        {!ready && (
          <Text style={styles.scrollNote}>{t(language, register && !checked ? 'collect.scrollNoteCheck' : 'collect.scrollNote')}</Text>
        )}
        <Button label={t(language, 'collect.sign')} kind="primary" disabled={!ready} onPress={onSign} />
      </View>
    </View>
  );
};

const mono = { fontFamily: 'monospace' } as const;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Theme.colors.background },
  body: { padding: Theme.space.lg, gap: Theme.space.md },
  warn: {
    borderWidth: 1,
    borderColor: Theme.colors.dangerText,
    borderRadius: Theme.radius.md,
    padding: Theme.space.md,
    gap: Theme.space.sm,
  },
  warnTitle: { color: Theme.colors.dangerText, fontSize: 16, fontWeight: '800', lineHeight: 23 },
  warnText: { color: Theme.colors.text, fontSize: 14, lineHeight: 22 },
  check: { flexDirection: 'row', alignItems: 'flex-start', gap: Theme.space.sm, paddingTop: Theme.space.xs },
  box: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: Theme.colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { borderColor: Theme.colors.primary, backgroundColor: Theme.colors.primary },
  boxMark: { color: Theme.colors.onPrimary, fontSize: 15, fontWeight: '900' },
  checkText: { flex: 1, color: Theme.colors.text, fontSize: 14, fontWeight: '700', lineHeight: 22 },
  section: { color: Theme.colors.textMuted, fontSize: 12, fontWeight: '700' },
  work: {
    borderWidth: 1,
    borderColor: Theme.colors.primary,
    backgroundColor: Theme.colors.primaryBg,
    borderRadius: Theme.radius.md,
    padding: Theme.space.md,
    gap: Theme.space.xs,
  },
  workTitle: { color: Theme.colors.primary, fontSize: 19, fontWeight: '800' },
  sub: { color: Theme.colors.text, fontSize: 14, lineHeight: 21 },
  label: { color: Theme.colors.textMuted, fontSize: 12, fontWeight: '600', marginTop: Theme.space.xs },
  addr: { ...mono, color: Theme.colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  addrBig: { ...mono, color: Theme.colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  addrDim: { ...mono, color: Theme.colors.textMuted, fontSize: 12, lineHeight: 18 },
  rows: { gap: 4, marginTop: Theme.space.xs },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: Theme.space.sm },
  rowLabel: { color: Theme.colors.textMuted, fontSize: 13 },
  rowValue: { color: Theme.colors.text, fontSize: 13, fontWeight: '700' },
  card: {
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
    borderRadius: Theme.radius.md,
    padding: Theme.space.md,
    gap: Theme.space.xs,
  },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { color: Theme.colors.textMuted, fontSize: 13, fontWeight: '800' },
  tag: {
    color: Theme.colors.primary,
    fontSize: 12,
    fontWeight: '800',
    borderWidth: 1,
    borderColor: Theme.colors.primaryDim,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  line: { color: Theme.colors.text, fontSize: 15, fontWeight: '700', lineHeight: 22 },
  small: { color: Theme.colors.textFaint, fontSize: 12 },
  note: {
    color: Theme.colors.textMuted,
    fontSize: 13,
    lineHeight: 20,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    borderRadius: Theme.radius.sm,
    padding: Theme.space.sm,
  },
  footer: { paddingHorizontal: Theme.space.lg, paddingTop: Theme.space.md, gap: Theme.space.sm },
  scrollNote: { color: Theme.colors.textFaint, fontSize: 13, textAlign: 'center' },
});

export default CollectReviewScreen;
