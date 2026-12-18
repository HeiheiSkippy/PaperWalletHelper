// Shapes shared by the MOVN collect screens.
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleProp, StyleSheet, Text, TextStyle, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import ScreenHeader from '../../components/ScreenHeader';
import StepBar from '../../components/StepBar';
import { Button as PlainButton } from '../../components/ui';
import { useKeyboardHeight } from '../../components/useKeyboardHeight';
import { formatAmount } from '../../core/units';
import { Language, keep, t } from '../../strings';
import { Theme } from '../../theme';
import { shortGrouped } from '../HomeScreen';

export { keep };

const DUST = 10n ** 14n; // 0.0001 of an 18-decimal amount

// Cut to four decimals for lists; the batch screens show every digit.
export const movnShort = (v: bigint) => (v > 0n && v < DUST ? '<0.0001' : formatAmount(v, 18, 4));
export const movnFull = (v: bigint) => formatAmount(v, 18);
export const bnbFull = (v: bigint) => formatAmount(v, 18);
// A balance: eight decimals, and never "0" for what is not zero.
export const bnbShort = (v: bigint) => (v > 0n && v < 10n ** 10n ? '<0.00000001' : formatAmount(v, 18, 8));

// The shared button, with a border light enough to be seen as a button here.
export const Button: typeof PlainButton = props => (
  <PlainButton {...props} style={{ ...((props.kind ?? 'plain') === 'plain' && !props.disabled && styles.buttonEdge), ...props.style }} />
);

// Fills its parent. down: fades into the background; otherwise the warm corner
// of a group's amount.
const Shade: React.FC<{ down?: boolean }> = ({ down }) => {
  // Measured: in percent it keeps the size it was first drawn at.
  const [size, setSize] = useState({ width: 0, height: 0 });
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={e => setSize({ width: Math.ceil(e.nativeEvent.layout.width), height: Math.ceil(e.nativeEvent.layout.height) })}>
      <Svg {...size}>
        <Defs>
          {down ? (
            <LinearGradient id="down" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={Theme.colors.background} stopOpacity={0} />
              <Stop offset="1" stopColor={Theme.colors.background} stopOpacity={1} />
            </LinearGradient>
          ) : (
            <LinearGradient id="warm" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#3A2608" />
              <Stop offset="0.6" stopColor="#1D1509" />
              <Stop offset="1" stopColor="#131213" />
            </LinearGradient>
          )}
        </Defs>
        <Rect {...size} fill={down ? 'url(#down)' : 'url(#warm)'} />
      </Svg>
    </View>
  );
};

export const Warm: React.FC<{ children: React.ReactNode; style?: StyleProp<ViewStyle> }> = ({ children, style }) => (
  <View style={[styles.warm, style]}>
    <Shade />
    {children}
  </View>
);

// The amount a group can collect; text in place of it while there is none.
export const Amount: React.FC<{ label: string; amount: bigint | null; text: string }> = ({ label, amount, text }) => (
  <>
    <Text style={styles.heroLabel}>{label}</Text>
    <Text style={[styles.hero, (amount === null || amount === 0n) && styles.faint]}>
      {amount === null ? text : movnShort(amount)}
      {amount !== null && <Text style={styles.heroUnit}> MOVN</Text>}
    </Text>
  </>
);

export const WalletIcon: React.FC<{ receiver?: boolean }> = ({ receiver }) => (
  <View style={[styles.icon, receiver && styles.iconReceiver]}>
    <Svg
      width={19}
      height={19}
      viewBox="0 0 24 24"
      fill="none"
      stroke={receiver ? Theme.colors.primary : Theme.colors.text}
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round">
      <Rect x={3} y={6} width={18} height={13} rx={2.5} />
      <Path d="M3 10h18M16.5 14.5h.01" />
    </Svg>
  </View>
);

type FrameProps = {
  language: Language;
  title: string;
  onBack?: () => void;
  onRefresh?: () => void;
  onMore?: () => void;
  steps?: { kind: 'register' | 'collect' | 'revoke'; at: number };
  children: React.ReactNode;
  footer?: React.ReactNode;
  over?: React.ReactNode; // a dialog over the whole screen
};

export const Frame: React.FC<FrameProps> = ({ language, title, onBack, onRefresh, onMore, steps, children, footer, over }) => {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  return (
    <View style={styles.container}>
      <View style={[styles.container, { paddingBottom: keyboard > 0 ? keyboard : insets.bottom }]}>
        <ScreenHeader
          title={title}
          onBack={onBack}
          backLabel={t(language, 'nav.back')}
          onMenu={onRefresh}
          menuLabel={t(language, 'mc.refresh')}
          menuGlyph="↻"
          menuColor={Theme.colors.primary}
          onMore={onMore}
          moreLabel={t(language, 'mc.more')}
        />
        {steps && (
          <StepBar
            steps={[
              t(language, `mc.step.${steps.kind === 'collect' ? 'amounts' : steps.kind}`),
              t(language, 'bc.step.sign'),
              t(language, 'bc.step.send'),
            ]}
            at={steps.at}
          />
        )}
        <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer ? (
          <View style={styles.footer}>
            <View style={styles.fade} pointerEvents="none">
              <Shade down />
            </View>
            {footer}
          </View>
        ) : null}
      </View>
      {over}
    </View>
  );
};

export const Dialog: React.FC<{ children: React.ReactNode; bottom?: boolean; onDismiss: () => void }> = ({ children, bottom, onDismiss }) => {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  return (
    <View style={[styles.dim, { paddingBottom: keyboard }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessible={false} />
      <View style={bottom ? [styles.sheet, { paddingBottom: insets.bottom + Theme.space.lg }] : styles.modal}>{children}</View>
    </View>
  );
};

// The ⋮ of a screen: only what can be done now.
export const Menu: React.FC<{ items: { label: string; onPress: () => void }[]; onDismiss: () => void }> = ({ items, onDismiss }) => {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.menuDim}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessible={false} />
      <View style={[styles.menu, { top: insets.top + 52 }]}>
        {items.map((x, i) => (
          <Pressable
            key={x.label}
            onPress={x.onPress}
            accessibilityRole="button"
            style={({ pressed }) => [styles.menuItem, i > 0 && styles.line, pressed && styles.pressed]}>
            <Text style={styles.menuText}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
};

export const DialogTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => <Text style={styles.dialogTitle}>{children}</Text>;

// mark: a word of the text to set apart, as a wallet's name in a title.
export const Marked: React.FC<{ text: string; mark: string; style: StyleProp<TextStyle> }> = ({ text, mark, style }) => {
  const whole = keep(text);
  const word = keep(mark);
  const at = whole.toLowerCase().indexOf(word.toLowerCase());
  return at < 0 ? (
    <>{whole}</>
  ) : (
    <>
      {whole.slice(0, at)}
      <Text style={style}>{whole.slice(at, at + word.length)}</Text>
      {whole.slice(at + word.length)}
    </>
  );
};

type Marks = { children: React.ReactNode; mark?: string };
export const Big: React.FC<Marks> = ({ children, mark }) => (
  <Text style={styles.big}>{mark !== undefined ? <Marked text={String(children)} mark={mark} style={styles.wait} /> : kept(children)}</Text>
);
export const Lead: React.FC<Marks> = ({ children, mark }) => (
  <Text style={styles.lead}>{mark !== undefined ? <Marked text={String(children)} mark={mark} style={styles.strong} /> : kept(children)}</Text>
);
export const Section: React.FC<{ children: React.ReactNode; action?: { label: string; onPress: () => void } }> = ({ children, action }) => (
  <View style={styles.sectionRow}>
    <Text style={styles.section}>{children}</Text>
    {action && <LinkText label={action.label} onPress={action.onPress} />}
  </View>
);

export const LinkText: React.FC<{ label: string; onPress: () => void; muted?: boolean }> = ({ label, onPress, muted }) => (
  <Pressable onPress={onPress} hitSlop={Theme.space.sm} accessibilityRole="button" style={({ pressed }) => pressed && styles.pressed}>
    <Text style={[styles.link, muted && styles.linkMuted]}>{label}</Text>
  </Pressable>
);

export const SmallButton: React.FC<{ label: string; onPress: () => void }> = ({ label, onPress }) => (
  <Pressable onPress={onPress} hitSlop={Theme.space.xs} accessibilityRole="button" style={({ pressed }) => [styles.small, pressed && styles.pressed]}>
    <Text style={styles.smallText}>{label}</Text>
  </Pressable>
);

export const Outline: React.FC<{ label: string; onPress: () => void; style?: ViewStyle }> = ({ label, onPress, style }) => (
  <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.outline, style, pressed && styles.pressed]}>
    <Text style={styles.outlineText}>{label}</Text>
  </Pressable>
);

// warn: an orange note; bad: something that stops the user; good: done.
export const Note: React.FC<{ kind: 'warn' | 'bad' | 'good' | 'plain'; title?: string; children?: React.ReactNode }> = ({ kind, title, children }) => (
  <View style={[styles.note, kind === 'warn' && styles.noteWarn, kind === 'bad' && styles.noteBad, kind === 'good' && styles.noteGood]}>
    {title !== undefined && <Text style={[styles.noteTitle, kind === 'bad' && styles.bad, kind === 'good' && styles.ok]}>{keep(title)}</Text>}
    {typeof children === 'string' ? <Text style={styles.noteText}>{keep(children)}</Text> : children}
  </View>
);

// some: part of the reading came in, so it is not this phone's connection.
export const OfflineNote: React.FC<{ language: Language; some: boolean }> = ({ language, some }) => (
  <Note kind="bad" title={t(language, some ? 'mc.offline.someTitle' : 'mc.offline.title')}>
    {t(language, some ? 'mc.offline.some' : 'mc.offline')}
  </Note>
);

// A text whose first line says what happened and the rest what to do.
export const Told: React.FC<{ text: string }> = ({ text }) => {
  const [head, ...rest] = text.split('\n');
  return (
    <Note kind="warn" title={head}>
      {rest.length > 0 ? rest.join('\n') : null}
    </Note>
  );
};

// Why no batch can be made now; stop is a text of mc.stop.
export const StopNote: React.FC<{ language: Language; stop: string; receiver: string; onAddress: (address: string) => void }> = ({
  language,
  stop,
  receiver,
  onAddress,
}) => (
  <Note kind="warn" title={t(language, stop)}>
    {stop === 'mc.stop.busy' && <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onAddress(receiver)} />}
  </Note>
);

export const Box: React.FC<{ children: React.ReactNode; hl?: boolean }> = ({ children, hl }) => (
  <View style={[styles.card, hl && styles.cardHl]}>{children}</View>
);

export const ListBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <View style={styles.list}>
    {React.Children.toArray(children).map((child, i) => (
      <View key={i} style={i > 0 && styles.line}>
        {child}
      </View>
    ))}
  </View>
);

export const Pair: React.FC<{ label: string; value: string; strong?: boolean; mono?: boolean; bad?: boolean }> = ({ label, value, strong, mono, bad }) => (
  <View style={styles.pair}>
    <Text style={strong ? styles.pairStrong : styles.pairLabel}>{label}</Text>
    <Text style={[styles.pairValue, strong && styles.pairValueStrong, mono && styles.monoBold, bad && styles.bad]}>{value}</Text>
  </View>
);

export const Addr: React.FC<{ address: string; style?: StyleProp<TextStyle> }> = ({ address, style }) => (
  <Text style={[styles.addr, style]}>{shortGrouped(address)}</Text>
);

export const Chevron: React.FC<{ up: boolean }> = ({ up }) => <View style={[styles.chevron, up && styles.chevronUp]} />;

const kept = (children: React.ReactNode) => (typeof children === 'string' ? keep(children) : children);

export type Mark = 'ok' | 'bad' | 'ask' | 'spin' | 'none';

export const MarkIcon: React.FC<{ mark: Mark }> = ({ mark }) =>
  mark === 'spin' ? (
    <View key={mark} style={styles.mark}>
      <ActivityIndicator size="small" color={Theme.colors.primary} />
    </View>
  ) : (
    <View key={mark} style={[styles.mark, mark === 'ok' && styles.markOk, mark === 'bad' && styles.markBad, mark === 'ask' && styles.markAsk, mark === 'none' && styles.markNone]}>
      <Text style={[styles.markText, mark === 'ok' && styles.ok, mark === 'bad' && styles.bad, mark === 'ask' && styles.wait]}>
        {mark === 'ok' ? '✓' : mark === 'bad' ? '!' : mark === 'ask' ? '?' : ''}
      </Text>
    </View>
  );

// One wallet with its name over the address; right: what stands at the end.
export const WalletRow: React.FC<{
  name?: string;
  tag?: string; // beside the name
  address: string;
  mark?: Mark;
  under?: React.ReactNode;
  right?: React.ReactNode;
  below?: React.ReactNode;
  onPress?: () => void;
}> = ({ name, tag, address, mark, under, right, below, onPress }) => {
  const body = (
    <View style={styles.row}>
      <View style={styles.rowTop}>
        {mark && <MarkIcon mark={mark} />}
        <View style={styles.rowMain}>
          {name !== undefined && (
            <View style={styles.nameRow}>
              <Text style={styles.name}>{name}</Text>
              {tag !== undefined && <Text style={[styles.status, styles.ok]}>{tag}</Text>}
            </View>
          )}
          <Addr address={address} style={name === undefined && styles.addrStrong} />
          {under}
        </View>
        {right}
      </View>
      {below}
    </View>
  );
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && styles.pressed}>
      {body}
    </Pressable>
  ) : (
    body
  );
};

// A wallet that was entered. done: approved already, the only one with a green tick.
export const WalletCard: React.FC<{
  name: string;
  address: string;
  done?: string;
  under?: React.ReactNode;
  right?: React.ReactNode;
}> = ({ name, address, done, under, right }) => (
  <View style={[styles.list, done !== undefined && styles.done]}>
    <WalletRow name={name} tag={done} address={address} mark={done === undefined ? undefined : 'ok'} under={under} right={right} />
  </View>
);

// The collection wallet with its BNB; null while that is not known.
export const ReceiverCard: React.FC<{ language: Language; address: string; bnb: bigint | null; bad?: boolean }> = ({ language, address, bnb, bad }) => (
  <WalletCard
    name={t(language, 'mc.receiver')}
    address={address}
    right={bnb === null ? undefined : <Text style={[styles.cardRight, bad && styles.bad]}>{bnbShort(bnb)} BNB</Text>}
  />
);

export const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Theme.colors.background },
  scroll: { flex: 1 },
  body: { padding: Theme.space.lg, gap: Theme.space.md },
  footer: { paddingHorizontal: Theme.space.lg, paddingTop: Theme.space.sm, paddingBottom: Theme.space.lg, gap: Theme.space.sm },
  fade: { position: 'absolute', left: 0, right: 0, top: -18, height: 18 },
  buttonEdge: { borderColor: '#4A4A52' },
  warm: { padding: 18, gap: 3, overflow: 'hidden' },
  heroLabel: { color: '#E3C79A', fontSize: 14, fontWeight: '600' },
  hero: { color: Theme.colors.text, fontSize: 34, fontWeight: '900' },
  heroUnit: { color: '#E3C79A', fontSize: 16, fontWeight: '700' },
  icon: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#2A2A2F', alignItems: 'center', justifyContent: 'center' },
  iconReceiver: { backgroundColor: Theme.colors.primaryBg, borderWidth: 2, borderColor: Theme.colors.primary },
  group: { borderRadius: Theme.radius.md, borderWidth: 1, borderColor: Theme.colors.primaryDim, backgroundColor: Theme.colors.surface, overflow: 'hidden' },
  two: { flexDirection: 'row', gap: Theme.space.sm },
  half: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center' },
  modal: {
    marginHorizontal: Theme.space.lg,
    padding: Theme.space.lg,
    gap: Theme.space.md,
    borderRadius: Theme.radius.lg,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: '#17171B',
  },
  sheet: {
    marginTop: 'auto',
    padding: Theme.space.lg,
    gap: Theme.space.md,
    borderTopLeftRadius: Theme.radius.lg,
    borderTopRightRadius: Theme.radius.lg,
    borderTopWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: '#17171B',
  },
  menuDim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  menu: {
    position: 'absolute',
    right: Theme.space.md,
    minWidth: 196,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: '#4A4A52',
    backgroundColor: '#26262B',
    overflow: 'hidden',
  },
  menuItem: { paddingVertical: 15, paddingHorizontal: 18 },
  menuText: { color: Theme.colors.text, fontSize: 15, fontWeight: '700' },
  dialogTitle: { color: Theme.colors.text, fontSize: 17, fontWeight: '800' },
  big: { color: Theme.colors.text, fontSize: 22, lineHeight: 30, fontWeight: '800' },
  lead: { color: Theme.colors.textMuted, fontSize: 14, lineHeight: 22 },
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Theme.space.sm },
  section: { flexShrink: 1, color: Theme.colors.text, fontSize: 16, fontWeight: '800' },
  link: { color: Theme.colors.primary, fontSize: 14, fontWeight: '700' },
  linkMuted: { color: Theme.colors.textMuted, fontWeight: '600' },
  outline: {
    minHeight: 50,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  small: { borderRadius: 11, borderWidth: 1, borderColor: '#4A4A52', paddingHorizontal: 12, paddingVertical: 8, backgroundColor: Theme.colors.surface },
  smallText: { color: Theme.colors.text, fontSize: 14, fontWeight: '700' },
  outlineText: { color: Theme.colors.primary, fontSize: 15, fontWeight: '700' },
  note: { borderRadius: Theme.radius.md, borderWidth: 1, borderColor: Theme.colors.border, padding: Theme.space.md, gap: 4 },
  noteWarn: { borderColor: Theme.colors.primaryDim, backgroundColor: Theme.colors.primaryBg },
  noteBad: { borderColor: Theme.colors.dangerText },
  noteGood: { borderColor: Theme.colors.successBg, backgroundColor: Theme.colors.successBg },
  noteTitle: { color: Theme.colors.primary, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  noteText: { color: Theme.colors.text, fontSize: 14, lineHeight: 21 },
  card: {
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
    padding: Theme.space.md,
    gap: Theme.space.sm,
  },
  cardHl: { borderColor: Theme.colors.primaryDim },
  list: {
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
    overflow: 'hidden',
  },
  line: { borderTopWidth: 1, borderTopColor: Theme.colors.border },
  rule: { height: 1, backgroundColor: Theme.colors.border },
  pair: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: Theme.space.sm },
  pairLabel: { color: Theme.colors.textMuted, fontSize: 14 },
  pairStrong: { color: Theme.colors.text, fontSize: 15, fontWeight: '800' },
  pairValue: { flexShrink: 1, color: Theme.colors.text, fontSize: 14, fontWeight: '700', textAlign: 'right' },
  pairValueStrong: { color: Theme.colors.primary, fontSize: 16, fontWeight: '800' },
  monoBold: { fontFamily: 'monospace', fontSize: 12 },
  addr: { color: '#C7C7CC', fontSize: 12.5, fontFamily: 'monospace' },
  addrStrong: { color: Theme.colors.text },
  row: { paddingHorizontal: Theme.space.md, paddingVertical: Theme.space.sm, gap: Theme.space.sm },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: Theme.space.sm },
  rowMain: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Theme.space.xs },
  strong: { fontWeight: '800' },
  name: { color: Theme.colors.text, fontSize: 14, fontWeight: '700' },
  amount: { color: Theme.colors.text, fontSize: 14, fontWeight: '700', textAlign: 'right' },
  amountDim: { color: Theme.colors.textFaint },
  status: { fontSize: 13, fontWeight: '700', color: Theme.colors.textFaint },
  ok: { color: '#7FE086' },
  wait: { color: Theme.colors.primary },
  bad: { color: Theme.colors.dangerText },
  faint: { color: Theme.colors.textFaint },
  chevron: {
    width: 10,
    height: 10,
    marginHorizontal: Theme.space.xs,
    marginTop: -5,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderColor: Theme.colors.textMuted,
    transform: [{ rotate: '45deg' }],
  },
  chevronUp: { marginTop: 5, transform: [{ rotate: '-135deg' }] },
  mark: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  markOk: { backgroundColor: Theme.colors.successBg },
  markBad: { backgroundColor: '#3A1717' },
  markAsk: { backgroundColor: Theme.colors.primaryBg },
  markNone: { borderWidth: 2, borderColor: Theme.colors.border },
  markText: { fontSize: 13, lineHeight: 17, fontWeight: '900' },
  done: { borderColor: Theme.colors.successBg, backgroundColor: '#0F1A12' },
  cardRight: { color: '#C7C7CC', fontSize: 12.5, fontFamily: 'monospace' },
  advice: { borderRadius: Theme.radius.sm, backgroundColor: Theme.colors.background, padding: Theme.space.sm, gap: 4 },
  adviceTitle: { fontSize: 13, lineHeight: 20, fontWeight: '700' },
  adviceText: { color: Theme.colors.textMuted, fontSize: 13, lineHeight: 20 },
  finish: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Theme.space.md,
    padding: Theme.space.md,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.colors.successBg,
  },
  tick: { width: 34, height: 34, borderRadius: 17, backgroundColor: Theme.colors.success, alignItems: 'center', justifyContent: 'center' },
  tickText: { color: '#000000', fontSize: 18, fontWeight: '900' },
  finishText: { color: Theme.colors.text, fontSize: 17, lineHeight: 25, fontWeight: '800' },
  pressed: { opacity: 0.6 },
});
