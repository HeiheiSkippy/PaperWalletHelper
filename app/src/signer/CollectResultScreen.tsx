import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AnimatedQr from '../components/AnimatedQr';
import ScreenHeader from '../components/ScreenHeader';
import { Button } from '../components/ui';
import type { CollectWork } from '../core/qr';
import { Language, eunAfter, keep, t } from '../strings';
import { Theme } from '../theme';

type Props = { language: Language; parts: string[]; work: CollectWork; wallets: number; left: number[]; onClose: () => void };

const CollectResultScreen: React.FC<Props> = ({ language, parts, work, wallets, left, onClose }) => {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + Theme.space.lg }]}>
      <ScreenHeader title={t(language, 'signer.result.title')} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.done}>
          <Text style={styles.doneText}>{t(language, `collect.result.${work}`, { n: String(wallets) })}</Text>
        </View>
        {left.length > 0 && (
          <View style={styles.left}>
            <Text style={styles.leftText}>
              {keep(t(language, 'collect.result.left', { list: left.join(', '), eun: eunAfter(left[left.length - 1]) }))}
            </Text>
            <Text style={styles.leftSub}>{t(language, 'collect.result.leftSub')}</Text>
          </View>
        )}
        <AnimatedQr language={language} parts={parts} />
        <Text style={styles.lead}>{t(language, 'signer.result.lead')}</Text>
      </ScrollView>
      <View style={styles.footer}>
        <Button label={t(language, 'common.close')} kind="primary" onPress={onClose} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Theme.colors.background },
  body: { padding: Theme.space.lg, gap: Theme.space.lg },
  done: { backgroundColor: Theme.colors.successBg, borderRadius: Theme.radius.sm, padding: Theme.space.sm },
  doneText: { color: Theme.colors.success, fontSize: 15, fontWeight: '700' },
  left: {
    backgroundColor: Theme.colors.primaryBg,
    borderRadius: Theme.radius.sm,
    padding: Theme.space.sm,
    gap: Theme.space.xs,
  },
  leftText: { color: Theme.colors.primary, fontSize: 15, fontWeight: '700' },
  leftSub: { color: Theme.colors.text, fontSize: 14, lineHeight: 21 },
  lead: { color: Theme.colors.textMuted, fontSize: 14, lineHeight: 21 },
  footer: { paddingHorizontal: Theme.space.lg, paddingTop: Theme.space.md },
});

export default CollectResultScreen;
