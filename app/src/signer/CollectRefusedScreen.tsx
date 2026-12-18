import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenHeader from '../components/ScreenHeader';
import { Button } from '../components/ui';
import { sameAddress } from '../core/address';
import { Refusal, TxFacts, toldReason } from '../core/collect/explain';
import { MOVN_DECIMALS } from '../core/chain';
import { BNB_DECIMALS } from '../core/evm/send';
import type { CollectHeader } from '../core/qr';
import { formatAmount } from '../core/units';
import { Language, t } from '../strings';
import { Theme } from '../theme';

type Props = {
  language: Language;
  header: CollectHeader;
  refusal: Refusal;
  steps?: React.ReactNode;
  onClose: () => void;
};

// Names an address the way the batch names it, otherwise shows the address,
// so a place outside the batch stands out.
function who(language: Language, header: CollectHeader, address: string): string {
  if (header.receiver && sameAddress(header.receiver, address)) {
    return t(language, 'collect.label.receiver');
  }
  const i = header.wallets.findIndex(w => sameAddress(w, address));
  return i >= 0 ? t(language, 'collect.wallet', { n: String(i + 1) }) : address;
}

const Row: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <View style={styles.row}>
    <Text style={styles.rowLabel}>{label}</Text>
    <Text style={[styles.rowValue, value.startsWith('0x') && styles.addr]}>{value}</Text>
  </View>
);

// Only the kinds a user reason can be about (explain.ts userReason).
const Facts: React.FC<{ language: Language; header: CollectHeader; facts: TxFacts }> = ({ language, header, facts }) => {
  const name = (a: string) => who(language, header, a);
  const move = (title: string, from: string, to: string) => (
    <>
      <Text style={styles.line}>{title}</Text>
      <Row label={t(language, 'collect.refused.out')} value={name(from)} />
      <Row label={t(language, 'collect.refused.in')} value={name(to)} />
    </>
  );
  switch (facts.action) {
    case 'approve':
      return (
        <>
          <Text style={styles.line}>{t(language, 'collect.fact.approve')}</Text>
          <Row label={t(language, 'collect.refused.approver')} value={name(facts.from)} />
          <Row label={t(language, 'collect.refused.spender')} value={name(facts.spender)} />
          <Row
            label={t(language, 'collect.refused.limit')}
            value={facts.amount === 'unlimited' ? t(language, 'collect.fact.unlimited') : `${formatAmount(facts.amount, MOVN_DECIMALS)} MOVN`}
          />
        </>
      );
    case 'collect':
      return move(t(language, 'collect.fact.collect', { amount: formatAmount(facts.amount, MOVN_DECIMALS) }), facts.owner, facts.to);
    case 'transfer':
      return move(t(language, 'collect.fact.transfer', { amount: formatAmount(facts.amount, MOVN_DECIMALS) }), facts.from, facts.to);
    case 'bnb':
      return move(t(language, 'collect.fact.bnb', { amount: formatAmount(facts.amount, BNB_DECIMALS) }), facts.from, facts.to);
    default:
      return null;
  }
};

// A batch outside the allow table: nothing is signed and no key is asked for.
const CollectRefusedScreen: React.FC<Props> = ({ language, header, refusal, steps, onClose }) => {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + Theme.space.lg }]}>
      <ScreenHeader title={t(language, 'signer.review.title')} onBack={onClose} backLabel={t(language, 'nav.back')} />
      {steps}
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.blocked}>
          <Text style={styles.blockedTitle}>{t(language, 'signer.review.blocked')}</Text>
          <Text style={styles.text}>
            {t(language, refusal.at ? 'collect.refused.lead' : 'collect.refused.whole')}
          </Text>
        </View>
        <View style={styles.card}>
          {refusal.at && (
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>
                {t(language, 'collect.refused.head', { n: String(refusal.at.number), total: String(refusal.at.of) })}
              </Text>
              <Text style={styles.tag}>{t(language, 'collect.refused.tag')}</Text>
            </View>
          )}
          {refusal.at && toldReason(refusal) !== 'invalid' && (
            <Facts language={language} header={header} facts={refusal.at.facts} />
          )}
          {refusal.at && <Text style={styles.why}>{t(language, `collect.why.${toldReason(refusal)}`)}</Text>}
          <Text style={styles.code}>{t(language, 'collect.refused.code', { code: refusal.reason })}</Text>
        </View>
        <Text style={styles.lead}>{t(language, 'collect.refused.update')}</Text>
        <Text style={styles.lead}>{t(language, 'collect.refused.tampered')}</Text>
      </ScrollView>
      <View style={styles.footer}>
        <Button label={t(language, 'common.close')} onPress={onClose} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Theme.colors.background },
  body: { padding: Theme.space.lg, gap: Theme.space.md },
  blocked: {
    borderWidth: 1,
    borderColor: Theme.colors.dangerText,
    borderRadius: Theme.radius.md,
    padding: Theme.space.md,
    gap: Theme.space.xs,
  },
  blockedTitle: { color: Theme.colors.dangerText, fontSize: 16, fontWeight: '800' },
  text: { color: Theme.colors.text, fontSize: 14, lineHeight: 21 },
  card: {
    borderWidth: 1,
    borderColor: Theme.colors.dangerText,
    backgroundColor: Theme.colors.surface,
    borderRadius: Theme.radius.md,
    padding: Theme.space.md,
    gap: Theme.space.xs,
  },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { color: Theme.colors.textMuted, fontSize: 13, fontWeight: '800' },
  tag: {
    color: Theme.colors.dangerText,
    fontSize: 12,
    fontWeight: '800',
    borderWidth: 1,
    borderColor: Theme.colors.dangerText,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  row: { flexDirection: 'row', gap: Theme.space.sm },
  rowLabel: { width: 84, color: Theme.colors.textMuted, fontSize: 13, fontWeight: '600', lineHeight: 21 },
  rowValue: { flex: 1, color: Theme.colors.text, fontSize: 14, fontWeight: '700', lineHeight: 21 },
  line: { color: Theme.colors.text, fontSize: 15, fontWeight: '700', lineHeight: 22 },
  addr: { fontFamily: 'monospace' },
  why: { color: Theme.colors.dangerText, fontSize: 14, fontWeight: '700', lineHeight: 21, marginTop: Theme.space.xs },
  code: { color: Theme.colors.textFaint, fontSize: 12, fontFamily: 'monospace' },
  lead: { color: Theme.colors.textMuted, fontSize: 13, lineHeight: 20 },
  footer: { paddingHorizontal: Theme.space.lg, paddingTop: Theme.space.md },
});

export default CollectRefusedScreen;
