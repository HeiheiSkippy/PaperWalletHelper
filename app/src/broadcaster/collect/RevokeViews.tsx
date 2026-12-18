// Revoking approvals: who gave the
// approval, the approval being cut, and who holds it.
import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { sameAddress } from '../../core/address';
import type { BundleView } from '../../core/collect/bundle';
import type { SignedTx } from '../../core/collect/executor';
import { TOKEN_GAS_LIMIT } from '../../core/collect/limits';
import type { Skipped } from '../../core/collect/plan';
import type { WalletView } from '../../core/collect/walletView';
import { Language, t as translate } from '../../strings';
import { Theme } from '../../theme';
import { CollectDesk, Run, Work, isWaiting } from './desk';
import { notSigned, stopText } from './lines';
import { Addr, Big, Box, Button, Frame, Lead, LinkText, ListBox, Note, OfflineNote, Pair, Section, StopNote, WalletIcon, WalletRow, bnbFull, bnbShort, keep, styles } from './parts';
import { PaysBox } from './RegisterViews';

// The wallet giving up its approval may be a collection wallet itself: then it
// is called that, and has no number of its own.
export const naming = (fromReceiver: boolean): typeof translate =>
  fromReceiver
    ? (language, key, params) => {
        const text = translate(language, key, params)
          .replace(/10모\u00A0지갑( 1(?![\d개]))?/g, '집금\u00A0지갑')
          .replace(/10MO wallets?( 1(?!\d))?/g, 'collection wallet');
        return text[0].toUpperCase() + text.slice(1);
      }
    : translate;

type Why = Skipped[number]['why'];
const waits = (why: Why) => why === 'busy' || isWaiting(why as WalletView);
const has = (list: readonly string[], a: string) => list.some(x => sameAddress(x, a));

const t = translate;

// Android does not draw a dashed border on one side only. The long one is laid
// over its space, so the dashes do not stretch the row.
const Dashes: React.FC<{ grow?: boolean }> = ({ grow }) => (
  <View style={[own.dashes, grow ? own.grow : own.few]}>
    <View style={[own.dashList, grow && StyleSheet.absoluteFill]}>
      {Array.from({ length: grow ? 60 : 2 }, (_, i) => (
        <View key={i} style={own.dash} />
      ))}
    </View>
  </View>
);

type CutProps = {
  language: Language;
  wallets: readonly string[];
  // One wallet on its own is shown in full and not counted.
  single: boolean;
  numbers?: readonly number[]; // as the signer app numbers them
  status?: React.ReactNode; // of a single wallet
  under?: (wallet: string) => React.ReactNode;
  spender: string;
  toReceiver: boolean;
  fromReceiver: boolean;
  look?: 'cut' | 'none' | 'gone';
};

export const ApprovalCut: React.FC<CutProps> = ({ language, wallets, single, numbers, status, under, spender, toReceiver, fromReceiver, look = 'cut' }) => (
  <View style={[styles.card, own.cut]}>
    <View style={own.part}>
      <View style={own.side}>
        <WalletIcon receiver={fromReceiver} />
        {look === 'cut' ? <View style={[own.line, own.grow]} /> : <Dashes grow />}
      </View>
      <View style={own.main}>
        <View style={own.head}>
          <Text style={own.name}>{naming(fromReceiver)(language, single ? 'mc.wallet' : 'mc.walletCount', { n: String(wallets.length) })}</Text>
          {status}
        </View>
        {wallets.map((w, i) => (
          <View key={w} style={single ? undefined : own.wallet}>
            {single ? (
              <Text style={own.full}>{w}</Text>
            ) : (
              <View style={own.numbered}>
                {numbers && <Text style={own.number}>{numbers[i]}</Text>}
                <Addr address={w} style={styles.addrStrong} />
              </View>
            )}
            {under?.(w)}
          </View>
        ))}
      </View>
    </View>
    <View style={own.part}>
      <View style={own.side}>
        {look === 'cut' ? <View style={[own.line, own.short]} /> : <Dashes />}
        <Text style={[own.mark, look === 'none' && styles.faint, look === 'gone' && styles.ok]}>{look === 'gone' ? '✓' : '✕'}</Text>
        <Dashes />
      </View>
      <Text style={[own.what, look === 'none' && styles.faint, look === 'gone' && styles.ok]}>{t(language, `mc.rev.${look}`)}</Text>
    </View>
    <View style={own.part}>
      <View style={own.side}>
        <WalletIcon receiver={toReceiver} />
      </View>
      <View style={own.main}>
        <View style={own.head}>
          <Text style={own.name}>{t(language, toReceiver ? 'mc.receiver' : 'mc.rev.spender')}</Text>
          {toReceiver && <Text style={own.role}>{t(language, 'mc.rev.spender')}</Text>}
        </View>
        <Text style={own.full}>{spender}</Text>
      </View>
    </View>
  </View>
);

const revokeTitle = (t: typeof translate, language: Language, count: number, single: boolean, toReceiver: boolean) =>
  single ? t(language, toReceiver ? 'mc.rev.oneTo' : 'mc.rev.one') : t(language, 'mc.rev.many', { n: String(count) });

const FeeBox: React.FC<{ language: Language; fee: bigint }> = ({ language, fee }) => (
  <Box>
    <Pair label={t(language, 'mc.amt.fee')} value={`${bnbFull(fee)} BNB`} />
  </Box>
);

// What the 10mo wallets pay for their own revokes.
export const revokeFee = (view: BundleView, wallets: readonly string[] = view.wallets) =>
  view.items.reduce((sum, i) => (i.kind === 'revoke' && has(wallets, i.wallet) ? sum + i.gasLimit * view.gasPrice : sum), 0n);

// A wallet that was left out, named as the group screen names its state; here
// having no approval is nothing to act on.
export const LeftStatus: React.FC<{ language: Language; why: Why }> = ({ language, why }) => (
  <Text style={[styles.status, why === 'needs-bnb' ? styles.bad : waits(why) ? styles.wait : styles.faint]}>{t(language, why === 'none' ? 'mc.rev.already' : `mc.st.${why}`)}</Text>
);

type ConfirmProps = {
  language: Language;
  desk: CollectDesk;
  note: string | null;
  asking: boolean;
  onRefresh: () => void;
  onLost: () => void;
  // Another approved address, where this one has none; null when it was not asked for.
  onRetype: (() => void) | null;
  onNext: (seen: Work['obs']) => void;
  onBack: () => void;
  onAddress: (address: string) => void;
};

// 3-1 ~ 3-9
export const RevokeConfirmView: React.FC<ConfirmProps> = ({ language, desk, note, asking, onRefresh, onLost, onRetype, onNext, onBack, onAddress }) => {
  // With a larger font the two buttons no longer fit side by side.
  const stacked = useWindowDimensions().fontScale > 1.1;
  const work = desk.work!;
  const { obs, prepared, toReceiver, fromReceiver, wallets } = work;
  const t = naming(fromReceiver);
  const skipped = prepared?.skipped ?? [];
  const left = wallets.flatMap(w => skipped.filter(s => sameAddress(s.address, w)));
  const taking = wallets.filter(w => !left.some(s => sameAddress(s.address, w)));
  const single = wallets.length === 1;
  const view = prepared?.ok && prepared.pending ? prepared.pending.view : null;
  const short = prepared && !prepared.ok ? prepared.short : undefined;
  // What one revoke may cost at most.
  const call = obs?.gasPrice.ok ? TOKEN_GAS_LIMIT * obs.gasPrice.value : null;
  const bnbOf = (w: string) => obs?.wallets.find(x => sameAddress(x.obs.wallet, w))?.bnbAtH;
  const needsFill = (w: string) => {
    const b = bnbOf(w);
    return work.topups === 'receiver' && call !== null && b?.ok === true && b.value < call;
  };
  const none = prepared !== null && taking.length === 0;
  const noApproval = none && left.every(s => s.why === 'none');
  const poor = single && left[0]?.why === 'needs-bnb';
  // A single wallet keeps its picture when the picture says why.
  const pictured = taking.length > 0 ? taking : single && (noApproval || poor) ? wallets : [];
  const stop = prepared && !prepared.ok && prepared.stop !== 'nothing' && !short ? stopText(prepared.stop) : null;
  const offline = work.state === 'failed' || stop === 'mc.offline' || (none && left.some(x => x.why === 'unreadable'));

  const title = noApproval ? t(language, 'mc.rev.nothing') : none && !poor ? t(language, 'mc.rev.noneNow') : revokeTitle(t, language, taking.length, single, toReceiver);
  const sub =
    none && !poor ? null : !toReceiver ? t(language, 'mc.rev.checkSpender') : work.topups === 'lost' && !single ? t(language, 'mc.rev.checkGas') : null;

  const bnbNote = (key: string, now: bigint, need: bigint) => (
    <Note kind="bad" title={t(language, key)}>
      {[t(language, 'mc.bnb.now', { amount: bnbShort(now) }), t(language, 'mc.bnb.need', { amount: bnbFull(need) }), t(language, 'mc.bnb.then')].join('\n')}
    </Note>
  );
  const why = (s: Skipped[number]): string | null => {
    switch (s.why) {
      case 'none':
        return null;
      case 'needs-bnb':
        return call === null ? null : t(language, 'mc.rev.needsBnb', { amount: bnbFull(call) });
      case 'unreadable':
        return t(language, 'mc.rev.unreadable');
      default:
        return t(language, `mc.why.${s.why}`);
    }
  };
  const bnb = bnbOf(wallets[0]);
  const next = (
    <Button label={t(language, 'mc.next')} kind="primary" disabled={asking || !desk.canGoOn()} onPress={() => onNext(obs)} style={stacked ? undefined : own.next} />
  );

  return (
    <Frame
      language={language}
      title={t(language, 'mc.step.revoke')}
      onBack={onBack}
      onRefresh={onRefresh}
      steps={{ kind: 'revoke', at: 0 }}
      footer={
        noApproval && onRetype !== null ? (
          <Button label={t(language, 'mc.rev.retype')} kind="primary" onPress={onRetype} />
        ) : (
          <>
            {short && <Lead>{t(language, 'mc.rev.leaked')}</Lead>}
            <View style={stacked ? own.stacked : styles.two}>
              {taking.some(needsFill) && <Button label={t(language, 'mc.rev.lost')} disabled={asking} onPress={onLost} style={stacked ? undefined : own.lost} />}
              {next}
            </View>
          </>
        )
      }>
      <View style={own.title}>
        <Big>{title}</Big>
        {sub !== null && <Lead>{sub}</Lead>}
      </View>
      {note !== null && <Note kind="warn" title={note} />}
      {offline ? (
        <OfflineNote language={language} some={obs !== null} />
      ) : desk.workBusy() ? (
        <StopNote language={language} stop="mc.stop.busy" receiver={work.receiver} onAddress={onAddress} />
      ) : (
        stop !== null && <StopNote language={language} stop={stop} receiver={work.receiver} onAddress={onAddress} />
      )}
      {short && bnbNote('mc.bnb.short', short.cost.have, short.cost.topups + short.cost.fee)}
      {pictured.length > 0 && (
        <ApprovalCut
          language={language}
          wallets={pictured}
          single={single}
          status={poor ? <LeftStatus language={language} why="needs-bnb" /> : undefined}
          under={w => (needsFill(w) && !noApproval ? <Text style={[styles.status, styles.wait]}>{t(language, 'mc.rev.willFill')}</Text> : null)}
          spender={work.receiver}
          toReceiver={toReceiver}
          fromReceiver={fromReceiver}
          look={noApproval ? 'none' : 'cut'}
        />
      )}
      {noApproval && onRetype !== null && (
        <Note kind="warn" title={t(language, 'mc.rev.notThere')}>
          {t(language, 'mc.rev.notThereDo')}
        </Note>
      )}
      {poor && bnb?.ok && call !== null && bnbNote('mc.rev.poor', bnb.value, call)}
      {work.state === 'loading' && <Lead>{t(language, 'mc.loading')}</Lead>}
      {left.length > 0 && !(single && pictured.length > 0) && (
        <>
          <Section>{t(language, 'mc.rev.left', { n: String(left.length) })}</Section>
          <ListBox>
            {left.map(s => {
              const text = why(s);
              return (
                <WalletRow
                  key={s.address}
                  address={s.address}
                  under={<LeftStatus language={language} why={s.why} />}
                  below={
                    text !== null && (
                      <View style={styles.advice}>
                        <Text style={styles.adviceText}>{keep(text)}</Text>
                        {waits(s.why) && <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onAddress(s.address)} />}
                      </View>
                    )
                  }
                />
              );
            })}
          </ListBox>
        </>
      )}
      {view && <PaysBox language={language} view={view} />}
      {view && <FeeBox language={language} fee={revokeFee(view)} />}
      {view && fromReceiver && <Lead>{translate(language, 'mc.rev.asWallet')}</Lead>}
    </Frame>
  );
};

// 5-1, 5-14, 5-16: what was signed, as it is about to be sent.
export const RevokeReady: React.FC<{ language: Language; view: BundleView; signed: readonly SignedTx[]; toReceiver: boolean; fromReceiver: boolean }> = ({
  language,
  view,
  signed,
  toReceiver,
  fromReceiver,
}) => {
  const t = naming(fromReceiver);
  const out = notSigned(view, signed);
  const going = view.wallets.filter(w => !has(out, w));
  const single = view.wallets.length === 1;
  const number = (w: string) => view.wallets.indexOf(w) + 1;
  const fill = (w: string) => {
    const amount = view.items.find(i => i.kind === 'topup' && sameAddress(i.wallet, w))?.amount;
    return amount === undefined ? null : <Text style={styles.status}>{`${t(language, 'mc.send.topup')} ${bnbFull(amount)} BNB`}</Text>;
  };
  return (
    <>
      <View style={own.title}>
        <Big>{revokeTitle(t, language, going.length, single, toReceiver)}</Big>
        {!toReceiver && <Lead>{t(language, 'mc.rev.checkSpender')}</Lead>}
      </View>
      <ApprovalCut
        language={language}
        wallets={going}
        single={single}
        numbers={going.map(number)}
        under={fill}
        spender={view.other!}
        toReceiver={toReceiver}
        fromReceiver={fromReceiver}
      />
      <PaysBox language={language} view={view} />
      <FeeBox language={language} fee={revokeFee(view, going)} />
      {out.length > 0 && (
        <>
          <Section>{t(language, 'mc.rev.stay', { n: String(out.length) })}</Section>
          <ListBox>
            {out.map(w => (
              <WalletRow
                key={w}
                name={t(language, 'mc.walletN', { n: String(number(w)) })}
                address={w}
                under={fill(w)}
                right={<Text style={[styles.status, styles.wait]}>{t(language, 'mc.line.not-signed')}</Text>}
              />
            ))}
          </ListBox>
        </>
      )}
    </>
  );
};

// 5-3, 5-4, 5-17
export const RevokeDone: React.FC<{ language: Language; run: Run; offer: 'group' | 'wallet' | null }> = ({ language, run, offer }) => (
  <>
    <View style={styles.finish}>
      <View style={styles.tick}>
        <Text style={styles.tickText}>✓</Text>
      </View>
      <Text style={[styles.finishText, styles.half]}>{keep(t(language, run.toReceiver ? 'mc.rev.doneTo' : 'mc.rev.done'))}</Text>
    </View>
    <ApprovalCut
      language={language}
      wallets={run.wallets}
      single={run.wallets.length === 1}
      numbers={run.wallets.map((_, i) => i + 1)}
      spender={run.receiver}
      toReceiver={run.toReceiver}
      fromReceiver={run.fromReceiver}
      look="gone"
    />
    {!run.toReceiver && <Lead>{t(language, 'mc.rev.onlyThis')}</Lead>}
    {offer !== null && <Lead>{t(language, offer === 'group' ? 'mc.rev.offerGroup' : 'mc.rev.offerWallet')}</Lead>}
  </>
);

const own = StyleSheet.create({
  title: { gap: Theme.space.xs },
  cut: { gap: 0, paddingVertical: 18 },
  part: { flexDirection: 'row', gap: 14 },
  side: { width: 32, alignItems: 'center' },
  main: { flex: 1, gap: 3 },
  head: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Theme.space.sm },
  name: { flexShrink: 1, color: Theme.colors.text, fontSize: 16, fontWeight: '800' },
  role: { color: Theme.colors.textMuted, fontSize: 13, fontWeight: '700' },
  full: { color: Theme.colors.text, fontSize: 13, lineHeight: 20, fontFamily: 'monospace', fontWeight: '700' },
  wallet: { minHeight: 26, paddingVertical: 3, justifyContent: 'center', gap: 2 },
  numbered: { flexDirection: 'row', alignItems: 'center', gap: Theme.space.sm },
  number: { minWidth: 12, color: Theme.colors.text, fontSize: 13, fontWeight: '800' },
  line: { width: 2, backgroundColor: Theme.colors.primary },
  short: { height: 14 },
  grow: { flex: 1 },
  dashes: { width: 2, overflow: 'hidden' },
  few: { height: 14 },
  dashList: { gap: 4, paddingVertical: 1 },
  dash: { width: 2, height: 4, backgroundColor: '#6A6A72' },
  mark: { color: Theme.colors.primary, fontSize: 20, lineHeight: 28, fontWeight: '900' },
  what: { alignSelf: 'center', color: Theme.colors.primary, fontSize: 15, fontWeight: '800' },
  lost: { flex: 2, paddingHorizontal: Theme.space.sm },
  next: { flex: 1 },
  stacked: { gap: Theme.space.sm },
});
