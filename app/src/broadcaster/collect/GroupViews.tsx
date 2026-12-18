// One group with its wallets, and the amounts to collect.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { sameAddress } from '../../core/address';
import { WBMB_DECIMALS } from '../../core/chain';
import { pickCollect } from '../../core/collect/plan';
import { CollectSet, MAX_SET_NAME, freeSlots } from '../../core/collect/setStore';
import { formatAmount, parseAmount } from '../../core/units';
import { Language, t } from '../../strings';
import { Theme } from '../../theme';
import { WalletView, settledWithoutAllowance, viewWallet } from '../../core/collect/walletView';
import { CollectDesk, isWaiting, Work } from './desk';
import { GroupLine, WalletStatus, groupLine, lineStatus, stopText } from './lines';
import { Addr, Amount, Button, Dialog, DialogTitle, Frame, Lead, LinkText, ListBox, Menu, Note, OfflineNote, Outline, Pair, Section, StopNote, Told, WalletIcon, WalletRow, Warm, bnbFull, bnbShort, movnFull, movnShort, styles } from './parts';

const TEN_WBMB = 10n * 10n ** BigInt(WBMB_DECIMALS);

const statusStyle = (s: WalletStatus) =>
  s === 'approved' ? styles.ok : s === 'other-waiting' || isWaiting(s as WalletView) ? styles.wait : styles.bad;

const Status: React.FC<{ language: Language; status: WalletStatus }> = ({ language, status }) => (
  <Text style={[styles.status, statusStyle(status)]}>{t(language, `mc.st.${status}`)}</Text>
);

// 1-2: joined to the collection wallet only while it is approved. last: the
// lowest one joined, where the line ends.
const TreeRow: React.FC<{
  language: Language;
  address: string;
  line: GroupLine | null; // null while it is read
  through: boolean;
  last: boolean;
  onPress: () => void;
}> = ({ language, address, line, through, last, onPress }) => {
  const joined = line?.approval === 'approved';
  const main = line && (line.approval ?? line.work!);
  const waits = line !== null && line.approval === null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [own.treeRow, pressed && styles.pressed]}>
      {through && <View style={[own.trunk, own.trunkDown]} />}
      {last && (
        <View style={own.trunkHalf}>
          <View style={own.trunkEnd} />
          <View style={styles.half} />
        </View>
      )}
      {joined && (
        <View style={own.branchAt}>
          <View style={own.branch} />
        </View>
      )}
      <View style={[own.state, line === null ? own.stateNone : joined ? own.stateOk : waits ? own.stateWait : own.stateBad]}>
        <Text style={[own.stateText, joined ? styles.ok : waits ? styles.wait : styles.bad]}>{line === null ? '' : joined ? '✓' : waits ? '…' : '!'}</Text>
      </View>
      <View style={own.treeMain}>
        <Addr address={address} style={own.treeAddr} />
        <View style={own.treeLine}>
          {main === null ? <Text style={styles.status}>{t(language, 'mc.home.reading')}</Text> : <Status language={language} status={main} />}
          <Text style={own.treeAmount}>
            {line === null || line.movn === null ? '—' : movnShort(line.movn)}
            {line !== null && line.movn !== null && <Text style={own.treeUnit}> MOVN</Text>}
          </Text>
        </View>
        {line !== null && line.approval !== null && line.work !== null && <Status language={language} status={line.work} />}
      </View>
      <Text style={own.open}>›</Text>
    </Pressable>
  );
};

export type GroupDialog = null | { kind: 'wallet' | 'remove'; wallet: string } | { kind: 'rename' } | { kind: 'menu' } | { kind: 'delete' };

type GroupProps = {
  language: Language;
  desk: CollectDesk;
  set: CollectSet;
  dialog: GroupDialog;
  asking: boolean;
  error: string | null;
  onDialog: (d: GroupDialog) => void;
  onBack: () => void;
  onRefresh: () => void;
  onAdd: () => void;
  onCollect: () => void;
  onAgain: (wallets: string[]) => void;
  onRemove: (wallet: string) => void;
  onRevoke: (wallets: string[]) => void;
  onDelete: () => void;
  told: { title: string; text: string } | null; // why nothing was taken off
  onRename: (name: string) => void;
  onAddress: (address: string) => void;
};

const RenameDialog: React.FC<{ language: Language; name: string; asking: boolean; error: string | null; onSave: (n: string) => void; onClose: () => void }> = ({
  language,
  name,
  asking,
  error,
  onSave,
  onClose,
}) => {
  const [text, setText] = useState(name);
  return (
    <Dialog onDismiss={onClose}>
      <DialogTitle>{t(language, 'mc.group.name')}</DialogTitle>
      <TextInput
        style={own.nameInput}
        value={text}
        // Counted in characters, as the stored rule counts them.
        onChangeText={v => setText([...v].slice(0, MAX_SET_NAME).join(''))}
        autoFocus
        selectionColor={Theme.colors.primary}
      />
      {error !== null && <Text style={own.error}>{error}</Text>}
      <Button label={t(language, 'mc.group.save')} kind="primary" disabled={asking || text.trim() === ''} onPress={() => onSave(text)} />
      <Button label={t(language, 'common.cancel')} onPress={onClose} />
    </Dialog>
  );
};

type TakeOffProps = { language: Language; asking: boolean; error: string | null; onConfirm: () => void; onClose: () => void };

// While the chain is read for it only [Cancel] is left.
const TakeOff: React.FC<TakeOffProps & { title: string; confirm: string; children?: React.ReactNode }> = ({
  language,
  asking,
  error,
  onConfirm,
  onClose,
  title,
  confirm,
  children,
}) => (
  <Dialog onDismiss={onClose}>
    <DialogTitle>{title}</DialogTitle>
    {children}
    {asking && <Lead>{t(language, 'mc.group.checking')}</Lead>}
    {error !== null && <Text style={own.error}>{error}</Text>}
    <Button label={confirm} kind="primary" disabled={asking} onPress={onConfirm} />
    <Button label={t(language, 'common.cancel')} onPress={onClose} />
  </Dialog>
);

export const RemoveDialog: React.FC<TakeOffProps & { wallet: string; last: boolean }> = ({ wallet, last, ...rest }) => (
  <TakeOff {...rest} title={t(rest.language, 'mc.group.removeTitle')} confirm={t(rest.language, 'mc.group.remove')}>
    <Addr address={wallet} />
    <Lead>{t(rest.language, 'mc.group.removeBody') + (last ? `\n${t(rest.language, 'mc.group.removeLast')}` : '')}</Lead>
  </TakeOff>
);

export const DeleteDialog: React.FC<TakeOffProps> = props => (
  <TakeOff {...props} title={t(props.language, 'mc.group.deleteTitle')} confirm={t(props.language, 'mc.group.delete')} />
);

// 6-1 ~ 6-7
export const GroupView: React.FC<GroupProps> = ({
  language,
  desk,
  set,
  dialog,
  asking,
  error,
  onDialog,
  onBack,
  onRefresh,
  onAdd,
  onCollect,
  onAgain,
  onRemove,
  onRevoke,
  onDelete,
  told,
  onRename,
  onAddress,
}) => {
  const look = desk.look(set.id);
  const o = desk.overviewOf(set);
  // Balances from before the last transaction are not shown as they are now.
  const loading = look === null || look.state === 'loading' || o?.kind === 'behind';
  const obs = loading ? null : look.obs;
  const total = o?.kind === 'ok' ? o.total : null;
  const bnb = obs?.receiver.bnbLatest;
  const held = obs?.receiverMovnAtH;
  const close = () => onDialog(null);
  // The approvals as read, whatever else is said of a wallet (a blocked one
  // may still be revoked).
  const views = set.wallets.map(w => {
    const seen = obs?.wallets.find(x => sameAddress(x.obs.wallet, w));
    return { wallet: w, view: seen && !desk.busy([w]) ? viewWallet(seen.obs) : null };
  });
  const revocable = views.filter(v => v.view === 'approved' || v.view === 'limited').map(v => v.wallet);
  // The only approval left is revoked as that one wallet; a wallet that cannot
  // be told about now goes along, to be shown with its reason.
  const toRevoke = views.filter(v => v.view !== 'none').length === 1 ? revocable : set.wallets;
  const settled = (v: (typeof views)[number]) => v.view !== null && settledWithoutAllowance(v.view) && !desk.busy([set.receiver]);

  const lines = set.wallets.map(w => (loading ? null : groupLine(desk, set.receiver, obs, w)));
  const unapproved = set.wallets.filter((_, i) => obs?.gate.ok && lines[i] !== null && ['none', 'limited'].includes(lineStatus(lines[i]!)));
  const lowest = lines.map(l => l?.approval === 'approved').lastIndexOf(true);

  const detail = (wallet: string) => {
    const s = groupLine(desk, set.receiver, obs, wallet);
    const status = lineStatus(s);
    const why = status === 'approved' ? null : t(language, `mc.why.${status}`);
    const again = status === 'none' || status === 'limited';
    const leave = views.some(v => v.wallet === wallet && settled(v));
    const revoke = !loading && revocable.includes(wallet);
    return (
      <Dialog bottom onDismiss={close}>
        <View style={styles.sectionRow}>
          <DialogTitle>{t(language, 'mc.wallet')}</DialogTitle>
          {!loading && <Status language={language} status={status} />}
        </View>
        <Text style={own.full} selectable>
          {wallet}
        </Text>
        <Pair label="MOVN" value={s.movn === null ? '—' : movnFull(s.movn)} />
        <Pair label="WBMB" value={s.wbmb === null ? '—' : wbmbText(language, s.wbmb)} />
        <Pair label="BNB" value={s.bnb === null ? '—' : bnbFull(s.bnb)} />
        {why !== null && !loading && <Lead>{why}</Lead>}
        <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onAddress(wallet)} />
        {again && !loading && <Button label={t(language, 'mc.group.approve')} kind="primary" disabled={asking} onPress={() => onAgain([wallet])} />}
        {revoke && <Outline label={t(language, 'mc.step.revoke')} onPress={() => onRevoke([wallet])} />}
        {leave && <Button label={t(language, 'mc.group.remove')} disabled={asking} onPress={() => onDialog({ kind: 'remove', wallet })} />}
        {(!again || loading) && <Button label={t(language, 'mc.close')} onPress={close} />}
      </Dialog>
    );
  };

  const over =
    dialog === null ? null : dialog.kind === 'rename' ? (
      <RenameDialog language={language} name={set.name} asking={asking} error={error} onSave={onRename} onClose={close} />
    ) : dialog.kind === 'wallet' ? (
      detail(dialog.wallet)
    ) : dialog.kind === 'menu' ? (
      <Menu
        onDismiss={close}
        items={[
          { label: t(language, 'mc.group.rename'), onPress: () => onDialog({ kind: 'rename' }) },
          ...(freeSlots(set) > 0 ? [{ label: t(language, 'mc.group.add'), onPress: onAdd }] : []),
          ...(revocable.length > 0
            ? [{ label: t(language, 'mc.group.revokeAll'), onPress: () => onRevoke(toRevoke) }]
            : []),
          ...(views.every(settled) ? [{ label: t(language, 'mc.group.delete'), onPress: () => onDialog({ kind: 'delete' }) }] : []),
        ]}
      />
    ) : dialog.kind === 'delete' ? (
      <DeleteDialog language={language} asking={asking} error={error} onConfirm={onDelete} onClose={close} />
    ) : (
      <RemoveDialog
        language={language}
        wallet={dialog.wallet}
        last={set.wallets.length === 1}
        asking={asking}
        error={error}
        onConfirm={() => onRemove(dialog.wallet)}
        onClose={close}
      />
    );

  return (
    <Frame
      language={language}
      title={set.name}
      onBack={onBack}
      onRefresh={onRefresh}
      onMore={() => onDialog({ kind: 'menu' })}
      over={over}
      footer={<Button label={t(language, 'mc.home.collect')} kind="primary" disabled={total === null || total === 0n} onPress={onCollect} />}>
      {told && (
        <Note kind="bad" title={told.title}>
          {told.text}
        </Note>
      )}
      {(look?.state === 'failed' || o?.kind === 'unreadable') && (
        <OfflineNote language={language} some={look?.state !== 'failed'} />
      )}
      <View style={styles.group}>
        <Warm>
          <Amount label={t(language, 'mc.home.can')} amount={total} text={loading ? t(language, 'mc.home.reading') : '—'} />
        </Warm>
        <View style={own.receiverRow}>
          {lowest >= 0 && (
            <>
              <View style={[own.trunk, own.trunkFrom]} />
              <View style={own.arrow} />
            </>
          )}
          <WalletIcon receiver />
          <View style={styles.rowMain}>
            <Text style={own.part}>{t(language, 'mc.receiver')}</Text>
            <Text style={own.receiver} selectable>
              {set.receiver}
            </Text>
            <Text style={own.gas}>{t(language, 'mc.group.held', { amount: held?.ok ? movnShort(held.value) : '—' })}</Text>
            <Text style={own.gas}>{t(language, 'mc.group.gas', { amount: bnb?.ok ? bnbShort(bnb.value) : '—' })}</Text>
          </View>
        </View>
        {lowest < 0 && <View style={own.between} />}
        <View style={own.wallets}>
          {lowest >= 0 && <View style={[own.trunk, own.trunkDown]} />}
          <View style={styles.sectionRow}>
            <Text style={own.part}>{t(language, 'mc.group.wallets')}</Text>
            {unapproved.length > 1 && <LinkText label={t(language, 'mc.group.approveAll')} onPress={() => !asking && onAgain(unapproved)} />}
          </View>
        </View>
        {set.wallets.map((w, i) => (
          <TreeRow
            key={w}
            language={language}
            address={w}
            line={lines[i]}
            through={i < lowest}
            last={i === lowest}
            onPress={() => onDialog({ kind: 'wallet', wallet: w })}
          />
        ))}
      </View>
    </Frame>
  );
};

const wbmbText = (language: Language, v: bigint) => {
  const amount = formatAmount(v, WBMB_DECIMALS);
  return v < TEN_WBMB ? t(language, 'mc.group.fewIn', { amount }) : amount;
};

// What the user typed, by lower-case address; a wallet not in it goes in full.
export type Typed = Readonly<Record<string, string>>;

// null for a text that is no amount. An empty field counts as 0.
export const typedAmount = (text: string): bigint | null => (text.trim() === '' ? 0n : parseAmount(text, 18));

type AmountsProps = {
  language: Language;
  desk: CollectDesk;
  name: string;
  typed: Typed;
  note: string | null;
  onTyped: (t: Typed) => void;
  onRefresh: () => void;
  onNext: (seen: Work['obs']) => void;
  onBack: () => void;
  onAddress: (address: string) => void;
};

// 7-1 ~ 7-4
export const AmountsView: React.FC<AmountsProps> = ({ language, desk, name, typed, note, onTyped, onRefresh, onNext, onBack, onAddress }) => {
  const work = desk.work!;
  const { obs, prepared } = work;
  const stop = prepared && !prepared.ok ? prepared.stop : null;
  // These say that the balances may be from before the last transaction.
  const old = stop !== null && (stop === 'receiver-unconfirmed' || stopText(stop) === 'mc.stop.stale');
  const { picks, skipped } = obs && !old ? pickCollect(obs.gate.ok ? obs.gate.value.blocked : [], obs.wallets, undefined, work.held) : { picks: [], skipped: [] };
  const rows = picks.map(p => {
    const text = typed[p.address.toLowerCase()];
    const amount = text === undefined ? p.amount : typedAmount(text);
    return { address: p.address, balance: p.amount, text: text ?? plain(p.amount), amount, over: amount !== null && amount > p.amount };
  });
  const wrong = rows.some(r => r.amount === null || r.over);
  const taken = rows.filter(r => r.amount !== null && r.amount > 0n);
  const total = rows.reduce((sum, r) => sum + (r.amount ?? 0n), 0n);
  const out = skipped.filter(s => s.why !== 'empty');
  const short = prepared && !prepared.ok ? prepared.short : undefined;
  const fee = prepared?.ok && prepared.pending ? prepared.pending.view.maxFee : short ? short.cost.fee : null;
  const bnb = obs?.receiver.bnbLatest;
  const busy = desk.workBusy();
  const says = stop === null ? null : stop === 'nothing' && rows.length > 0 ? 'mc.stop.zero' : stopText(stop);
  const offline = work.state === 'failed' || says === 'mc.offline';

  return (
    <Frame
      language={language}
      title={t(language, 'mc.amt.title')}
      onBack={onBack}
      onRefresh={onRefresh}
      steps={{ kind: 'collect', at: 0 }}
      footer={
        <>
          <View style={styles.sectionRow}>
            <Text style={styles.name}>{t(language, 'mc.amt.total')}</Text>
            <Text style={[own.total, own.shrink]} numberOfLines={1} adjustsFontSizeToFit>
              {obs && !old && !wrong ? `${movnFull(total)} MOVN` : '—'}
            </Text>
          </View>
          <Pair label={t(language, 'mc.amt.fee')} value={fee === null || wrong ? '—' : `${bnbFull(fee)} BNB`} />
          <Button label={t(language, 'mc.next')} kind="primary" disabled={wrong || !desk.canGoOn()} onPress={() => onNext(obs)} />
        </>
      }>
      <Text style={own.part}>{name}</Text>
      <Section>{t(language, 'mc.receiver')}</Section>
      <ListBox>
        <WalletRow
          address={work.receiver}
          under={<Text style={[own.balance, short && styles.bad]}>{t(language, 'mc.amt.bnb', { amount: bnb?.ok ? bnbShort(bnb.value) : '—' })}</Text>}
        />
      </ListBox>
      {note !== null && <Told text={note} />}
      {offline ? (
        <OfflineNote language={language} some={obs !== null} />
      ) : busy ? (
        <Note kind="warn" title={t(language, 'mc.stop.last')}>
          {t(language, 'mc.stop.lastLong')}
        </Note>
      ) : short ? (
        <Note kind="bad" title={t(language, 'mc.bnb.short')}>
          {`${t(language, 'mc.bnb.need', { amount: bnbFull(short.cost.topups + short.cost.fee) })}\n${t(language, 'mc.bnb.then')}`}
        </Note>
      ) : (
        says !== null && !wrong && <StopNote language={language} stop={says} receiver={work.receiver} onAddress={onAddress} />
      )}
      {work.state === 'loading' && <Lead>{t(language, 'mc.loading')}</Lead>}
      {rows.length > 0 && (
        <>
          <Section action={{ label: t(language, 'mc.amt.all'), onPress: () => onTyped({}) }}>
            {t(language, 'mc.amt.count', { n: String(taken.length) })}
          </Section>
          <ListBox>
            {rows.map(r => (
              <WalletRow
                key={r.address}
                address={r.address}
                under={
                  <>
                    <Text style={own.balance}>{t(language, 'mc.amt.balance', { amount: movnShort(r.balance) })}</Text>
                    {(r.amount === null || r.over) && <Text style={own.error}>{t(language, r.over ? 'mc.amt.over' : 'mc.amt.bad')}</Text>}
                  </>
                }
                {...{ [plain(r.balance).length > LONG ? 'below' : 'right']: (
                  <TextInput
                    style={[own.amount, plain(r.balance).length > LONG && own.amountWide, (r.amount === null || r.over) && own.amountBad]}
                    value={r.text}
                    onChangeText={v => onTyped({ ...typed, [r.address.toLowerCase()]: v.replace(',', '.') })}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    placeholderTextColor={Theme.colors.textFaint}
                    selectionColor={Theme.colors.primary}
                    accessibilityLabel={r.address}
                  />
                ) }}
              />
            ))}
          </ListBox>
        </>
      )}
      {out.length > 0 && (
        <>
          <Section>{t(language, 'mc.amt.skipped', { n: String(out.length) })}</Section>
          <ListBox>
            {out.map(x => {
              const s = groupLine(desk, work.receiver, obs, x.address);
              return (
                <WalletRow
                  key={x.address}
                  address={x.address}
                  under={<Status language={language} status={x.why === 'busy' && s.work === null ? 'other-waiting' : lineStatus(s)} />}
                  right={<Text style={[styles.amount, styles.amountDim]}>{s.movn === null ? '—' : `${movnShort(s.movn)} MOVN`}</Text>}
                />
              );
            })}
          </ListBox>
        </>
      )}
    </Frame>
  );
};

// Every digit and no grouping commas: the field shows exactly what is sent.
const plain = (v: bigint) => formatAmount(v, 18).replace(/,/g, '');
// A balance with more digits than fit beside the address gets a wide field.
const LONG = 10;

const own = StyleSheet.create({
  part: { color: Theme.colors.text, fontSize: 16, fontWeight: '800' },
  receiverRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingTop: Theme.space.md, paddingHorizontal: Theme.space.md, paddingBottom: 4 },
  receiver: { color: '#D8D8DC', fontSize: 13.5, lineHeight: 20, fontFamily: 'monospace', fontWeight: '600' },
  gas: { color: Theme.colors.textMuted, fontSize: 14 },
  between: { height: 1, marginTop: Theme.space.sm, backgroundColor: Theme.colors.border },
  wallets: { paddingLeft: 60, paddingRight: Theme.space.md, paddingTop: 12, paddingBottom: 6 },
  // The line runs down the middle of the collection wallet's icon.
  trunk: { position: 'absolute', left: 31, width: 2, backgroundColor: Theme.colors.primary },
  trunkFrom: { top: 60, bottom: 0 },
  trunkDown: { top: 0, bottom: 0 },
  trunkHalf: { position: 'absolute', left: 31, width: 2, top: 0, bottom: 0 },
  trunkEnd: { flex: 1, backgroundColor: Theme.colors.primary },
  arrow: {
    position: 'absolute',
    left: 25,
    top: 50,
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderBottomWidth: 12,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: Theme.colors.primary,
  },
  branchAt: { position: 'absolute', left: 31, width: 15, top: 0, bottom: 0, justifyContent: 'center' },
  branch: { height: 2, backgroundColor: Theme.colors.primary },
  treeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingLeft: 46, paddingRight: 12 },
  treeMain: { flex: 1, gap: 4 },
  treeAddr: { color: Theme.colors.text, fontSize: 13 },
  treeLine: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: Theme.space.xs },
  treeAmount: { marginLeft: 'auto', color: Theme.colors.text, fontSize: 16.5, fontWeight: '800' },
  treeUnit: { color: Theme.colors.textMuted, fontSize: 12, fontWeight: '700' },
  open: { color: Theme.colors.text, fontSize: 22, lineHeight: 26 },
  state: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  stateOk: { backgroundColor: '#15401A' },
  stateBad: { backgroundColor: '#431A1A', borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#7A4040' },
  stateWait: { backgroundColor: '#3A2608', borderWidth: 1.5, borderStyle: 'dashed', borderColor: Theme.colors.primaryDim },
  stateNone: { borderWidth: 2, borderColor: Theme.colors.border },
  stateText: { fontSize: 14, lineHeight: 18, fontWeight: '900' },
  total: { color: Theme.colors.text, fontSize: 20, fontWeight: '900' },
  full: { color: Theme.colors.text, fontSize: 14, lineHeight: 21, fontFamily: 'monospace', fontWeight: '700' },
  nameInput: {
    minHeight: 50,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.background,
    paddingHorizontal: Theme.space.md,
    color: Theme.colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  error: { color: Theme.colors.dangerText, fontSize: 13, lineHeight: 19, fontWeight: '700' },
  balance: { color: Theme.colors.textMuted, fontSize: 13 },
  amount: {
    width: 116,
    minHeight: 42,
    borderRadius: Theme.radius.sm,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.background,
    paddingHorizontal: Theme.space.sm,
    paddingVertical: 0,
    color: Theme.colors.text,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
  },
  amountWide: { width: '100%' },
  shrink: { flexShrink: 1, textAlign: 'right' },
  amountBad: { borderColor: Theme.colors.dangerText },
});
