import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/ui';
import { formatAmount } from '../core/units';
import { Language, t } from '../strings';
import { Theme } from '../theme';
import { decimalsOf } from './flow';
import { shortGrouped } from './HomeScreen';
import { SendRecord } from './sendRecords';

type Props = {
  language: Language;
  record: SendRecord;
  walletName: string;
  onExplorer: (hash: string) => void;
  onDone: () => void;
};

function timeText(language: Language, ms: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (language === 'ko') {
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm}`;
  }
  return `${d.toLocaleString('en', { month: 'short' })} ${d.getDate()}, ${hm}`;
}

// Shows only what the app knew when it sent: no guess about the result.
const SendRecordCard: React.FC<Props> = ({ language, record, walletName, onExplorer, onDone }) => {
  const asset = record.asset as Parameters<typeof decimalsOf>[0];
  const many = record.txs.length > 1;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t(language, 'bc.record.title')}</Text>
      <Text style={styles.from}>
        {t(language, 'bc.record.from', { name: walletName, time: timeText(language, record.created) })}
      </Text>
      {record.txs.map((tx, i) => (
        <View key={tx.hash} style={styles.row}>
          <View style={styles.rowHead}>
            <Text style={styles.amount}>
              {many ? `${t(language, 'bc.form.payN', { n: String(i + 1) })} · ` : ''}
              {`${formatAmount(BigInt(tx.amount), decimalsOf(asset))} ${record.asset}`}
            </Text>
            <Text style={[styles.tag, !tx.submitted && styles.tagOff]}>
              {t(language, tx.submitted ? 'bc.record.sent' : 'bc.record.notSent')}
            </Text>
          </View>
          <Text style={styles.to}>→ {shortGrouped(tx.to)}</Text>
          {tx.submitted && (
            <Pressable
              onPress={() => onExplorer(tx.hash)}
              accessibilityRole="link"
              style={({ pressed }) => pressed && styles.pressed}>
              <Text style={styles.link}>{t(language, 'bc.asset.explorer')} ↗</Text>
            </Pressable>
          )}
        </View>
      ))}
      <Text style={styles.hint}>{t(language, 'bc.record.hint')}</Text>
      <Button label={t(language, 'bc.record.done')} onPress={onDone} />
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    padding: Theme.space.md,
    gap: Theme.space.sm,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.primaryDim,
    backgroundColor: Theme.colors.primaryBg,
  },
  title: { color: Theme.colors.primary, fontSize: 14, fontWeight: '800', lineHeight: 20 },
  from: { color: Theme.colors.textMuted, fontSize: 12 },
  row: { gap: 3, paddingTop: Theme.space.sm, borderTopWidth: 1, borderTopColor: Theme.colors.primaryDim },
  rowHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Theme.space.sm },
  amount: { flex: 1, color: Theme.colors.text, fontSize: 14, fontWeight: '700' },
  tag: {
    color: Theme.colors.primary,
    fontSize: 11,
    fontWeight: '700',
    borderWidth: 1,
    borderColor: Theme.colors.primaryDim,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  tagOff: { color: Theme.colors.textMuted, borderColor: Theme.colors.border },
  to: { color: Theme.colors.textMuted, fontSize: 12, fontFamily: 'monospace' },
  link: { color: Theme.colors.primary, fontSize: 13, fontWeight: '700', paddingTop: 2 },
  hint: { color: Theme.colors.textMuted, fontSize: 12, lineHeight: 18 },
  pressed: { opacity: 0.5 },
});

export default SendRecordCard;
