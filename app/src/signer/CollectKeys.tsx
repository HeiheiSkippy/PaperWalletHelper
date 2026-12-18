import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { sameAddress } from '../core/address';
import type { BundleView } from '../core/collect/bundle';
import type { KeyNeed } from '../core/collect/signSession';
import { Language, t } from '../strings';
import { Theme } from '../theme';

type Props = { language: Language; view: BundleView; needs: KeyNeed[]; checking: boolean };

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-5)}`;

// Under the camera while keys are read: which wallets are done and which is next.
const CollectKeys: React.FC<Props> = ({ language, view, needs, checking }) => {
  const receiverPending = needs.some(n => n.role === 'receiver' && !n.done);
  const started = needs.some(n => n.role === 'wallet' && n.done);
  const next = checking ? undefined : needs.find(n => !n.done);
  return (
    <View style={styles.wrap}>
      {!checking && (
        <Text style={styles.lead}>
          {t(language, receiverPending ? 'collect.keys.leadReceiver' : started ? 'collect.keys.leadLeft' : 'collect.keys.leadWallet')}
        </Text>
      )}
      {needs.map(n => {
        const name =
          n.role === 'receiver'
            ? t(language, 'collect.label.receiver')
            : t(language, 'collect.wallet', { n: String(view.wallets.findIndex(w => sameAddress(w, n.address)) + 1) });
        const isNext = next !== undefined && (receiverPending ? n.role === 'receiver' : !n.done);
        return (
          <View key={n.address} style={[styles.row, isNext && styles.rowNext]}>
            <View style={[styles.mark, n.done ? styles.markDone : isNext ? styles.markNext : styles.markWait]}>
              {n.done && <Text style={styles.check}>✓</Text>}
            </View>
            <View>
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.addr}>{short(n.address)}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { gap: Theme.space.xs, paddingHorizontal: Theme.space.lg, paddingBottom: Theme.space.md },
  lead: { color: Theme.colors.text, fontSize: 14, fontWeight: '700', marginBottom: Theme.space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Theme.space.sm,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
    borderRadius: Theme.radius.sm,
    paddingHorizontal: Theme.space.sm,
    paddingVertical: Theme.space.xs,
  },
  rowNext: { borderColor: Theme.colors.primary },
  mark: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  markDone: { backgroundColor: Theme.colors.successBg },
  markNext: { borderWidth: 2, borderColor: Theme.colors.primary },
  markWait: { borderWidth: 2, borderColor: Theme.colors.border },
  check: { color: Theme.colors.success, fontSize: 13, fontWeight: '900' },
  name: { color: Theme.colors.text, fontSize: 13, fontWeight: '700' },
  addr: { fontFamily: 'monospace', color: Theme.colors.textFaint, fontSize: 11 },
});

export default CollectKeys;
