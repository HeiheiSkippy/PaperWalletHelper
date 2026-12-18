import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatAmount } from '../core/units';
import { Language, t } from '../strings';
import { Theme } from '../theme';
import { decimalsOf } from './flow';
import { shortGrouped } from './HomeScreen';
import { SendRecord, hasResult } from './sendRecords';

type Props = {
  language: Language;
  record: SendRecord;
  walletName: string;
  onExplorer: (hash: string) => void;
  checked: boolean;
  onToggle: () => void;
};

function timeText(language: Language, ms: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (language === 'ko') {
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm}`;
  }
  return `${d.toLocaleString('en', { month: 'short' })} ${d.getDate()}, ${hm}`;
}

// Shows what the app knew when it sent and what a receipt said: no guess.
const SendRecordCard: React.FC<Props> = ({ language, record, walletName, onExplorer, checked, onToggle }) => {
  const asset = record.asset as Parameters<typeof decimalsOf>[0];
  const many = record.txs.length > 1;
  // A record the app never handed to a node has nothing on the explorer.
  const sent = record.txs.some(tx => tx.submitted);
  return (
    <View style={styles.card}>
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
            <Text
              style={[
                styles.tag,
                !tx.submitted && styles.tagOff,
                tx.result === 'ok' && styles.tagOk,
                tx.result === 'failed' && styles.tagFailed,
              ]}>
              {t(
                language,
                tx.result === 'ok'
                  ? 'bc.record.ok'
                  : tx.result === 'failed'
                    ? 'bc.record.failed'
                    : tx.submitted
                      ? 'bc.record.sent'
                      : 'bc.record.notSent',
              )}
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
      {!hasResult(record) && (
        <Pressable
          style={styles.check}
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
          onPress={onToggle}>
          <View style={[styles.box, checked && styles.boxOn]}>{checked && <Text style={styles.boxMark}>✓</Text>}</View>
          <Text style={styles.checkText}>{t(language, sent ? 'bc.record.checked' : 'bc.record.checkedPlain')}</Text>
        </Pressable>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    padding: Theme.space.md,
    gap: Theme.space.sm,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
  },
  from: { color: Theme.colors.textMuted, fontSize: 12 },
  row: { gap: 3, paddingTop: Theme.space.sm, borderTopWidth: 1, borderTopColor: Theme.colors.border },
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
  tagOk: { color: Theme.colors.success, borderColor: Theme.colors.success },
  tagFailed: { color: Theme.colors.dangerText, borderColor: Theme.colors.danger },
  to: { color: Theme.colors.textMuted, fontSize: 12, fontFamily: 'monospace' },
  link: { color: Theme.colors.primary, fontSize: 13, fontWeight: '700', paddingTop: 2 },
  check: { flexDirection: 'row', alignItems: 'center', gap: Theme.space.sm, paddingTop: Theme.space.sm },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: Theme.colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: Theme.colors.primary, borderColor: Theme.colors.primary },
  boxMark: { color: Theme.colors.onPrimary, fontSize: 14, fontWeight: '800' },
  checkText: { flex: 1, color: Theme.colors.text, fontSize: 14, fontWeight: '700' },
  pressed: { opacity: 0.5 },
});

export default SendRecordCard;
