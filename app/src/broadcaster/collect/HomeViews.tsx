// The first visit, the groups, and what is shown while the list is locked.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CollectSet } from '../../core/collect/setStore';
import { Language, t } from '../../strings';
import { Theme } from '../../theme';
import { Access, CollectDesk } from './desk';
import { Addr, Amount, Big, Box, Button, Chevron, Frame, Lead, ListBox, Marked, Note, OfflineNote, Outline, Section, WalletIcon, Warm, keep, styles } from './parts';

const Step: React.FC<{ n: number; title: string; children: React.ReactNode }> = ({ n, title, children }) => {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      onPress={() => setOpen(was => !was)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      style={({ pressed }) => [own.step, pressed && styles.pressed]}>
      <View style={own.stepTop}>
        <View style={own.number}>
          <Text style={own.numberText}>{n}</Text>
        </View>
        <Text style={own.stepTitle}>{title}</Text>
        <Chevron up={open} />
      </View>
      {open && <View style={own.stepMore}>{children}</View>}
    </Pressable>
  );
};

// 1-5, 1-8
export const IntroView: React.FC<{ language: Language; onBack: () => void; onStart: () => void; onHistory: () => void }> = ({
  language,
  onBack,
  onStart,
  onHistory,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Frame
      language={language}
      title={t(language, 'mc.title')}
      onBack={onBack}
      footer={
        <>
          <Lead mark={t(language, 'mc.his.title')}>{t(language, 'mc.his.hint')}</Lead>
          <View style={styles.two}>
            <Button label={t(language, 'mc.his.title')} onPress={onHistory} style={styles.half} />
            <Button label={t(language, 'mc.intro.go')} kind="primary" onPress={onStart} style={styles.half} />
          </View>
        </>
      }>
      <View style={styles.group}>
        <Warm style={own.none}>
          <Text style={own.noneText}>{keep(t(language, 'mc.intro.none'))}</Text>
          <Pressable
            onPress={() => setOpen(was => !was)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            style={({ pressed }) => [own.guide, pressed && styles.pressed]}>
            <Text style={own.guideText}>{t(language, 'mc.intro.guide')}</Text>
            <Chevron up={open} />
          </Pressable>
        </Warm>
      </View>
      {open && (
        <>
          <Box>
            <Text style={own.ready}>
              <Marked text={t(language, 'mc.intro.ready')} mark={t(language, 'mc.receiver')} style={styles.wait} />
            </Text>
            <Lead>{t(language, 'mc.intro.receiver')}</Lead>
          </Box>
          <Section>{t(language, 'mc.intro.steps')}</Section>
          <ListBox>
            <Step n={1} title={t(language, 'mc.intro.s1')}>
              <Lead>{t(language, 'mc.intro.s1more')}</Lead>
              <View style={own.example}>
                <Lead>{t(language, 'mc.intro.s1example')}</Lead>
              </View>
            </Step>
            <Step n={2} title={t(language, 'mc.intro.s2')}>
              <Lead>{t(language, 'mc.intro.s2more')}</Lead>
            </Step>
            <Step n={3} title={t(language, 'mc.intro.s3')}>
              <Lead>{t(language, 'mc.intro.s3more')}</Lead>
            </Step>
          </ListBox>
        </>
      )}
    </Frame>
  );
};

const GroupCard: React.FC<{ language: Language; desk: CollectDesk; set: CollectSet; onWallets: () => void; onCollect: () => void }> = ({
  language,
  desk,
  set,
  onWallets,
  onCollect,
}) => {
  const look = desk.look(set.id);
  const o = desk.overviewOf(set);
  const failed = look?.state === 'failed' || o?.kind === 'unreadable';
  const ok = o?.kind === 'ok' ? o : null;
  const n = String(set.wallets.length);
  const says =
    ok === null
      ? t(language, failed ? 'mc.walletCount' : 'mc.home.readingSub', { n })
      : ok.left > 0
        ? ok.from > 0
          ? t(language, 'mc.home.from', { n: String(ok.from) })
          : null
        : t(language, ok.from > 0 ? 'mc.home.count' : 'mc.home.none', { n });
  const wallets = { label: t(language, 'mc.home.wallets'), onPress: onWallets, style: styles.half };
  return (
    <View style={styles.group}>
      <Warm>
        <Text style={own.groupName}>{set.name}</Text>
        <Amount label={t(language, 'mc.home.can')} amount={ok?.total ?? null} text={t(language, failed ? 'mc.home.failed' : 'mc.home.reading')} />
        {says !== null && <Text style={own.sub}>{keep(says)}</Text>}
        {ok !== null && ok.left > 0 && <Text style={[own.sub, own.left]}>{keep(t(language, 'mc.home.left', { n: String(ok.left) }))}</Text>}
      </Warm>
      <View style={own.groupBody}>
        <View style={own.receiver}>
          <WalletIcon receiver />
          <View style={styles.rowMain}>
            <Text style={styles.name}>{t(language, 'mc.receiver')}</Text>
            <Addr address={set.receiver} />
          </View>
        </View>
        <View style={styles.two}>
          {ok !== null && ok.left > 0 ? <Outline {...wallets} /> : <Button {...wallets} />}
          <Button label={t(language, 'mc.home.collect')} kind="primary" disabled={!ok || ok.total === 0n} onPress={onCollect} style={styles.half} />
        </View>
      </View>
    </View>
  );
};

type GroupsProps = {
  language: Language;
  desk: CollectDesk;
  onBack: () => void;
  onRefresh: () => void;
  onWallets: (id: string) => void;
  onCollect: (id: string) => void;
  onNew: () => void;
  onHistory: () => void;
};

export const GroupsView: React.FC<GroupsProps> = ({ language, desk, onBack, onRefresh, onWallets, onCollect, onNew, onHistory }) => {
  const sets = desk.sets ?? [];
  const offline = sets.some(s => desk.look(s.id)?.state === 'failed' || desk.overviewOf(s)?.kind === 'unreadable');
  return (
    <Frame language={language} title={t(language, 'mc.title')} onBack={onBack} onRefresh={onRefresh}>
      {offline && (
        <OfflineNote language={language} some={sets.some(s => desk.look(s.id)?.obs)} />
      )}
      {sets.map(s => (
        <GroupCard key={s.id} language={language} desk={desk} set={s} onWallets={() => onWallets(s.id)} onCollect={() => onCollect(s.id)} />
      ))}
      <View style={styles.two}>
        <Button label={t(language, 'mc.home.add')} onPress={onNew} style={styles.half} />
        <Button label={t(language, 'mc.his.title')} onPress={onHistory} style={styles.half} />
      </View>
    </Frame>
  );
};

type LockedProps = {
  language: Language;
  access: Access;
  asking: boolean;
  onBack: () => void;
  onOpen: () => void;
  onStartOver: () => void;
};

// While the list is locked, lost or unreadable: nothing of it is shown.
export const LockedView: React.FC<LockedProps> = ({ language, access, asking, onBack, onOpen, onStartOver }) => {
  const frame = (children: React.ReactNode, footer?: React.ReactNode) => (
    <Frame language={language} title={t(language, 'mc.title')} onBack={onBack} footer={footer}>
      {children}
    </Frame>
  );
  if (access === 'lost') {
    return frame(
      <>
        <Big>{t(language, 'mc.lost.title')}</Big>
        <Lead>{t(language, 'mc.lost.body')}</Lead>
        <Box>
          <Lead>{t(language, 'mc.lost.safe')}</Lead>
        </Box>
      </>,
      <Button label={t(language, 'mc.lost.go')} kind="primary" onPress={onStartOver} />,
    );
  }
  if (access === 'corrupt') {
    return frame(
      <Note kind="bad" title={t(language, 'mc.corrupt')}>
        {t(language, 'mc.corrupt.more')}
      </Note>,
      <>
        <Button label={t(language, 'mc.corrupt.retry')} kind="primary" disabled={asking} onPress={onOpen} />
        <Button label={t(language, 'mc.lost.go')} onPress={onStartOver} />
      </>,
    );
  }
  if (access === 'unknown-version') {
    return frame(<Note kind="bad">{t(language, 'mc.newer')}</Note>);
  }
  return frame(
    <>
      <Big>{t(language, 'mc.auth.title')}</Big>
      <Lead>{t(language, 'mc.auth.body')}</Lead>
    </>,
    <Button label={t(language, 'mc.auth.go')} kind="primary" disabled={asking} onPress={onOpen} />,
  );
};

const own = StyleSheet.create({
  none: { gap: Theme.space.md, paddingVertical: 22 },
  noneText: { color: Theme.colors.text, fontSize: 17, lineHeight: 25, fontWeight: '800', textAlign: 'center' },
  guide: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Theme.space.xs,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: '#4A4A52',
    backgroundColor: Theme.colors.surface,
  },
  guideText: { color: Theme.colors.text, fontSize: 15, fontWeight: '700' },
  ready: { color: Theme.colors.text, fontSize: 17, lineHeight: 25, fontWeight: '800' },
  step: { padding: Theme.space.md, gap: Theme.space.sm },
  stepTop: { flexDirection: 'row', alignItems: 'center', gap: Theme.space.sm },
  stepMore: { paddingLeft: 38, gap: Theme.space.sm },
  number: { width: 28, height: 28, borderRadius: 14, backgroundColor: Theme.colors.primaryBg, alignItems: 'center', justifyContent: 'center' },
  numberText: { color: Theme.colors.primary, fontSize: 15, fontWeight: '800' },
  stepTitle: { flex: 1, color: Theme.colors.text, fontSize: 16, fontWeight: '800' },
  example: { borderRadius: Theme.radius.sm, backgroundColor: Theme.colors.background, padding: Theme.space.sm },
  groupName: { color: Theme.colors.text, fontSize: 18, fontWeight: '800', marginBottom: 4 },
  groupBody: { padding: Theme.space.md, gap: Theme.space.md },
  receiver: { flexDirection: 'row', alignItems: 'center', gap: Theme.space.sm },
  sub: { color: Theme.colors.textMuted, fontSize: 14, lineHeight: 21 },
  left: { color: Theme.colors.primary, fontWeight: '700' },
});
