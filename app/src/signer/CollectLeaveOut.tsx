import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/ui';
import { sameAddress } from '../core/address';
import type { BundleView } from '../core/collect/bundle';
import { Language, keep, t } from '../strings';
import { Theme } from '../theme';

type Props = {
  language: Language;
  view: BundleView;
  wallets: string[];
  onConfirm: () => void;
  onKeep: () => void;
};

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-5)}`;

// Asks before the wallets still unread are left out of the result.
const CollectLeaveOut: React.FC<Props> = ({ language, view, wallets, onConfirm, onKeep }) => {
  const number = (a: string) => String(view.wallets.findIndex(w => sameAddress(w, a)) + 1);
  const topped = wallets.filter(a => view.items.some(i => i.kind === 'topup' && sameAddress(i.wallet, a)));
  const one = wallets.length === 1;
  return (
    <View style={styles.dim}>
      <View style={styles.modal}>
        <Text style={styles.title}>{t(language, 'collect.leave.title', { n: String(wallets.length) })}</Text>
        <View style={styles.list}>
          <ScrollView>
            {wallets.map((a, i) => (
              <View key={a} style={[styles.row, i > 0 && styles.rowLine]}>
                <Text style={styles.name}>{t(language, 'collect.wallet', { n: number(a) })}</Text>
                <Text style={styles.addr}>{one ? a : short(a)}</Text>
              </View>
            ))}
          </ScrollView>
        </View>
        <Text style={styles.body}>
          {keep(
            t(language, 'collect.leave.body') +
              (topped.length > 0
                ? ' ' + t(language, one ? 'collect.leave.topup' : 'collect.leave.topupOf', { list: topped.map(number).join(', ') })
                : ''),
          )}
        </Text>
        <Button label={t(language, 'collect.leave.confirm')} kind="primary" onPress={onConfirm} />
        <Button label={t(language, 'collect.quit.keep')} onPress={onKeep} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  dim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    padding: Theme.space.lg,
  },
  modal: {
    maxHeight: '85%',
    padding: Theme.space.lg,
    gap: Theme.space.md,
    borderRadius: Theme.radius.lg,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
  },
  title: { color: Theme.colors.text, fontSize: 17, lineHeight: 25, fontWeight: '800' },
  list: {
    flexShrink: 1,
    borderWidth: 1,
    borderColor: Theme.colors.primaryDim,
    borderRadius: Theme.radius.md,
    paddingHorizontal: Theme.space.md,
  },
  row: { paddingVertical: Theme.space.sm, gap: 2 },
  rowLine: { borderTopWidth: 1, borderTopColor: Theme.colors.border },
  name: { color: Theme.colors.text, fontSize: 14, fontWeight: '700' },
  addr: { fontFamily: 'monospace', color: Theme.colors.textMuted, fontSize: 13, lineHeight: 19 },
  body: { color: Theme.colors.textMuted, fontSize: 14, lineHeight: 21 },
});

export default CollectLeaveOut;
