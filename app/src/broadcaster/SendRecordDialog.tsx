import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/ui';
import { Language, t } from '../strings';
import { Theme } from '../theme';
import SendRecordCard from './SendRecordCard';
import { SendRecord, hasResult } from './sendRecords';

type Props = {
  language: Language;
  records: SendRecord[];
  nameOf: (record: SendRecord) => string;
  onExplorer: (hash: string) => void;
  // The records to remove when [Close] is pressed: those ticked and those whose
  // result was on the screen.
  onClose: (ticked: string[]) => void;
  // Back or a tap outside: nothing is removed.
  onDismiss: () => void;
};

// Ticks are kept by record id, so a record settled by its receipt while the
// dialog is open never passes its tick to another.
const SendRecordDialog: React.FC<Props> = ({ language, records, nameOf, onExplorer, onClose, onDismiss }) => {
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setTicked(old => {
      const next = new Set(old);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  // A record with a result counts as seen only once its whole card was inside
  // the list's visible part; one scrolled out of sight stays for next time.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const view = useRef({ offset: 0, height: 0 });
  const cards = useRef(new Map<string, { y: number; h: number }>());
  const look = useCallback(() => {
    const { offset, height } = view.current;
    const inSight = (id: string) => {
      const c = cards.current.get(id);
      return c !== undefined && height > 0 && c.y >= offset - 1 && c.y + c.h <= offset + height + 1;
    };
    const add = records.filter(r => hasResult(r) && !seen.has(r.id) && inSight(r.id)).map(r => r.id);
    if (add.length > 0) {
      setSeen(old => new Set([...old, ...add]));
    }
  }, [records, seen]);
  useEffect(look, [look]);
  return (
    <Modal transparent animationType="fade" onRequestClose={onDismiss}>
      <View style={styles.dim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessibilityLabel={t(language, 'common.close')} />
        <View style={styles.box}>
          <View style={styles.head}>
            <Text style={styles.title}>{t(language, 'bc.record.title')}</Text>
            <Text style={styles.warn}>{t(language, 'bc.record.warn')}</Text>
          </View>
          <ScrollView
            contentContainerStyle={styles.list}
            scrollEventThrottle={100}
            onLayout={e => {
              view.current.height = e.nativeEvent.layout.height;
              look();
            }}
            onScroll={e => {
              view.current.offset = e.nativeEvent.contentOffset.y;
              look();
            }}>
            {records.map(r => (
              <View
                key={r.id}
                onLayout={e => {
                  const { y, height } = e.nativeEvent.layout;
                  cards.current.set(r.id, { y, h: height });
                  look();
                }}>
                <SendRecordCard
                  language={language}
                  record={r}
                  walletName={nameOf(r)}
                  onExplorer={onExplorer}
                  checked={ticked.has(r.id)}
                  onToggle={() => toggle(r.id)}
                />
              </View>
            ))}
            {records.some(r => !hasResult(r)) && <Text style={styles.hint}>{t(language, 'bc.record.hint')}</Text>}
          </ScrollView>
          <View style={styles.foot}>
            <Button
              label={t(language, 'common.close')}
              onPress={() => onClose(records.filter(r => ticked.has(r.id) || (hasResult(r) && seen.has(r.id))).map(r => r.id))}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  dim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.62)',
    justifyContent: 'center',
    padding: Theme.space.lg,
  },
  box: {
    maxHeight: '90%',
    borderRadius: Theme.radius.lg,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: '#18181B',
    overflow: 'hidden',
  },
  head: { padding: Theme.space.md, paddingBottom: Theme.space.sm, gap: Theme.space.xs },
  title: { color: Theme.colors.text, fontSize: 17, fontWeight: '800', lineHeight: 24 },
  warn: { color: Theme.colors.primary, fontSize: 17, fontWeight: '800', lineHeight: 24 },
  list: { paddingHorizontal: Theme.space.md, gap: Theme.space.sm },
  hint: { color: Theme.colors.textMuted, fontSize: 13, lineHeight: 19 },
  foot: { padding: Theme.space.md },
  line: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Theme.space.sm,
    padding: Theme.space.md,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.primary,
    backgroundColor: Theme.colors.primaryBg,
  },
  lineText: { color: Theme.colors.primary, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  pressed: { opacity: 0.6 },
});

// What stays on the home screen while a record is left unticked.
export const RecordLine: React.FC<{ language: Language; count: number; onPress: () => void }> = ({
  language,
  count,
  onPress,
}) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    style={({ pressed }) => [styles.line, pressed && styles.pressed]}>
    <Text style={styles.lineText}>⚠ {t(language, 'bc.record.line', { n: String(count) })}</Text>
    <Text style={styles.lineText}>›</Text>
  </Pressable>
);

export default SendRecordDialog;
