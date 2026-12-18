// The batch QR, what was signed, and the run.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import AnimatedQr from '../../components/AnimatedQr';
import { sameAddress } from '../../core/address';
import type { Pending } from '../../core/collect/build';
import type { BundleView } from '../../core/collect/bundle';
import type { SignedTx } from '../../core/collect/executor';
import { TOKEN_GAS_LIMIT } from '../../core/collect/limits';
import type { Skipped } from '../../core/collect/plan';
import { Language, t } from '../../strings';
import { Theme } from '../../theme';
import type { Run } from './desk';
import { Line, LineState, runLines, runNotice, runSummary, unsure } from './lines';
import { Addr, Big, Box, Button, Dialog, DialogTitle, Frame, Lead, LinkText, ListBox, Mark, Note, Pair, WalletRow, bnbFull, keep, movnFull, movnShort, styles } from './parts';
import { receiverPays } from './RegisterViews';
import { LeftStatus, RevokeDone, RevokeReady, naming, revokeFee } from './RevokeViews';
import { shortGrouped } from '../HomeScreen';

const amountOf = (view: BundleView, wallet: string) =>
  view.items.find(i => i.kind === 'collect' && sameAddress(i.wallet, wallet))?.amount ?? 0n;
const totalOf = (view: BundleView) => view.items.reduce((sum, i) => sum + (i.kind === 'collect' ? i.amount : 0n), 0n);

// Every digit, to hold against the signer app; a long amount gets its own line.
const amountIn = (v: bigint) => {
  const text = <Text style={own.amount}>{movnFull(v)} MOVN</Text>;
  return movnFull(v).length > 12 ? { below: text } : { right: text };
};

const PaysRow: React.FC<{ language: Language; view: BundleView }> = ({ language, view }) => {
  const pays = receiverPays(view);
  return pays.topups === 0n ? null : (
    <View style={own.pays}>
      <Text style={styles.pairLabel}>{t(language, 'mc.reg.pays')}</Text>
      <Text style={own.paysAmount}>{t(language, 'mc.max', { amount: bnbFull(pays.topups + pays.fee) })}</Text>
    </View>
  );
};

// 4-1, 5-1: one card says who approves what to whom.
const ApprovalCard: React.FC<{ language: Language; view: BundleView; fill?: (wallet: string) => bigint | undefined }> = ({ language, view, fill }) => (
  <Box hl={fill !== undefined}>
    <Text style={own.head}>{t(language, 'mc.send.approve')}</Text>
    <Lead>{t(language, 'mc.send.register', { n: String(view.wallets.length) })}</Lead>
    <Pair mono label={t(language, 'mc.receiver')} value={shortGrouped(view.receiver!)} />
    {view.wallets.map((w, i) => {
      const name = <Text style={styles.name}>{t(language, 'mc.walletN', { n: String(i + 1) })}</Text>;
      const amount = fill?.(w);
      return (
        <View key={w} style={own.approver}>
          {fill ? (
            <>
              <View style={own.who}>
                {name}
                <Addr address={w} />
              </View>
              <View style={own.right}>
                <Text style={styles.pairLabel}>{t(language, 'mc.send.topup')}</Text>
                <Text style={own.amount}>{amount === undefined ? t(language, 'mc.send.noTopup') : `${bnbFull(amount)} BNB`}</Text>
              </View>
            </>
          ) : (
            <>
              {name}
              <Addr address={w} />
            </>
          )}
        </View>
      );
    })}
    <PaysRow language={language} view={view} />
  </Box>
);

// 4-1, 8-1: the wallets numbered as the signer app numbers them.
type QrProps = {
  language: Language;
  pending: Pending;
  toReceiver: boolean;
  fromReceiver: boolean;
  over?: React.ReactNode;
  onBack: () => void;
  onSigned: () => void;
};

export const QrView: React.FC<QrProps> = ({ language, pending, toReceiver, fromReceiver, over, onBack, onSigned }) => {
  const t = naming(fromReceiver);
  const { view } = pending;
  const kind = view.work;
  return (
    <Frame
      language={language}
      title={t(language, 'bc.qr.title')}
      onBack={onBack}
      over={over}
      steps={{ kind, at: 1 }}
      footer={<Button label={t(language, 'bc.qr.loadSigned')} kind="primary" onPress={onSigned} />}>
      <Lead>{t(language, 'mc.qr.lead')}</Lead>
      <AnimatedQr language={language} parts={pending.parts as string[]} />
      {kind === 'register' ? (
        <ApprovalCard language={language} view={view} />
      ) : (
        <>
          <Box>
            <Text style={own.head}>{t(language, `mc.qr.${kind}`)}</Text>
            {kind === 'revoke' ? (
              <>
                <Pair label={t(language, 'mc.rev.spender')} value={toReceiver ? t(language, 'mc.receiver') : ''} />
                <Text style={own.full}>{view.other}</Text>
              </>
            ) : (
              <Pair mono label={t(language, 'mc.receiver')} value={shortGrouped(view.receiver!)} />
            )}
            <Pair label={t(language, 'mc.wallet')} value={t(language, 'mc.qr.count', { n: String(view.wallets.length) })} />
            {kind === 'revoke' && <PaysRow language={language} view={view} />}
            {kind === 'revoke' && <Pair label={t(language, 'mc.amt.fee')} value={`${bnbFull(revokeFee(view))} BNB`} />}
            {kind === 'collect' && (
              <>
                <Pair label={t(language, 'mc.amt.total')} value={`${movnFull(totalOf(view))} MOVN`} />
                <Pair label={t(language, 'mc.amt.fee')} value={`${bnbFull(view.maxFee)} BNB`} />
              </>
            )}
          </Box>
          <ListBox>
            {view.wallets.map((w, i) => (
              <WalletRow
                key={w}
                name={t(language, 'mc.walletN', { n: String(i + 1) })}
                address={w}
                {...(kind === 'collect' ? amountIn(amountOf(view, w)) : {})}
              />
            ))}
          </ListBox>
        </>
      )}
    </Frame>
  );
};

type ReadyProps = {
  language: Language;
  pending: Pending;
  signed: readonly SignedTx[];
  toReceiver: boolean;
  fromReceiver: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSend: () => void;
};

// 5-1, 5-5, 9-1
export const ReadyView: React.FC<ReadyProps> = ({ language, pending, signed, toReceiver, fromReceiver, busy, error, onBack, onSend }) => {
  const { view } = pending;
  const kind = view.work;
  const fill = (w: string) => view.items.find(i => i.kind === 'topup' && sameAddress(i.wallet, w))?.amount;
  return (
    <Frame
      language={language}
      title={t(language, 'bc.final.title')}
      onBack={onBack}
      steps={{ kind, at: 2 }}
      footer={
        <>
          {error !== null && <Text style={own.error}>{error}</Text>}
          <Button label={t(language, 'bc.final.send')} kind="primary" disabled={busy} onPress={onSend} />
        </>
      }>
      {kind === 'revoke' ? (
        <RevokeReady language={language} view={view} signed={signed} toReceiver={toReceiver} fromReceiver={fromReceiver} />
      ) : kind === 'register' ? (
        <ApprovalCard language={language} view={view} fill={fill} />
      ) : (
        <Box hl>
          <Text style={styles.pairLabel}>{t(language, 'mc.send.collect')}</Text>
          <Text style={styles.big} numberOfLines={1} adjustsFontSizeToFit>
            {movnFull(totalOf(view))} MOVN
          </Text>
          <Pair mono label={t(language, 'mc.receiver')} value={shortGrouped(view.receiver!)} />
          <Pair label={t(language, 'mc.amt.fee')} value={`${bnbFull(view.maxFee)} BNB`} />
        </Box>
      )}
      {kind === 'collect' && (
        <ListBox>
          {view.wallets.map((w, i) => (
            <WalletRow key={w} name={t(language, 'mc.walletN', { n: String(i + 1) })} address={w} {...amountIn(amountOf(view, w))} />
          ))}
        </ListBox>
      )}
    </Frame>
  );
};

const MARKS: Record<LineState, Mark> = {
  waiting: 'none',
  topup: 'spin',
  sending: 'spin',
  confirming: 'spin',
  ok: 'ok',
  failed: 'bad',
  check: 'ask',
  unsent: 'none',
  'not-signed': 'none',
};

type RunProps = {
  language: Language;
  run: Run;
  groupName: string | null; // of the group this registration made
  fromHistory: boolean; // where a revoke was started, and goes back to
  asking: boolean; // the question whether to stop
  onAsk: (open: boolean) => void;
  onBack: () => void;
  onResume: () => void;
  onEnd: () => void;
  onTx: (hash: string) => void;
  onAddress: (address: string) => void;
  onAgain: () => void;
  onClose: () => void;
  // Once a revoke is complete: what may be taken off, its button, its question.
  offer: 'group' | 'wallet' | null;
  onOffer: () => void;
  over?: React.ReactNode;
};

// 5-2 ~ 5-10, 9-2 ~ 9-9
export const RunView: React.FC<RunProps> = props => {
  const { language, run, groupName, fromHistory, asking, onAsk, onBack, onResume, onEnd, onTx, onAddress, onAgain, onClose, offer, onOffer, over } = props;
  const reg = run.kind === 'register';
  const rev = run.kind === 'revoke';
  const suffix = rev ? 'Revoke' : reg ? 'Register' : 'Collect';
  // Where the user goes on from here: the group, or the list of approvals.
  const place = fromHistory ? 'List' : 'Group';
  const t = naming(run.fromReceiver);
  const lines = runLines(run);
  const sum = runSummary(run);
  // Of a revoke, those that were signed for.
  const total = lines.length - sum.notSigned;
  const movn = lines.reduce((s, l) => s + l.amount, 0n);

  const statusText = (l: Line) => {
    switch (l.state) {
      case 'confirming':
      case 'ok':
      case 'failed':
        return t(language, l.cause === 'again' ? 'mc.line.again' : `mc.line.${l.state}${suffix}`);
      case 'check':
        return t(language, run.finished && (reg || rev) ? 'mc.line.check' : 'mc.line.checkRunning');
      default:
        return t(language, `mc.line.${l.state}`);
    }
  };
  const tone = (l: Line) =>
    l.state === 'ok' ? styles.ok : l.state === 'failed' ? styles.bad : ['waiting', 'unsent', 'not-signed'].includes(l.state) ? styles.faint : styles.wait;

  // A top-up that went out although the revoke of its wallet did not go through.
  const fillText = (l: Line) => {
    const amount = run.items.find(i => i.kind === 'topup' && sameAddress(i.wallet, l.wallet))?.amount;
    return amount === undefined || (l.fill !== 'ok' && l.fill !== 'check')
      ? null
      : t(language, l.fill === 'ok' ? 'mc.do.filled' : 'mc.do.fillUnclear', { amount: bnbFull(amount) });
  };
  // The cause and what to do, once nothing more will change by waiting here.
  const advice = (l: Line): { title: string | null; text: string } => {
    if (rev) {
      const cause = l.cause ?? 'unknown';
      const named = l.state === 'failed' && cause !== 'again';
      const text =
        l.state === 'unsent'
          ? null
          : l.state === 'not-signed'
            ? t(language, 'mc.do.notSigned')
            : l.state === 'check'
              ? t(language, `mc.do.${cause === 'taken' ? 'taken' : 'check'}Revoke${place}`)
              : t(language, `mc.do.${cause}Revoke`);
      return {
        title: named ? t(language, 'mc.cause', { cause: t(language, `mc.cause.${cause}`) }) : null,
        text: [text, l.state === 'check' ? null : fillText(l)].filter(x => x !== null).join('\n'),
      };
    }
    if (l.state === 'check') {
      return { title: null, text: t(language, `mc.do.${l.cause === 'taken' ? 'taken' : 'check'}${suffix}`) };
    }
    const cause = l.cause ?? 'unknown';
    return {
      title: t(language, 'mc.cause', { cause: t(language, `mc.cause.${cause}`) }),
      text: t(language, cause === 'topup' ? 'mc.do.topup' : `mc.do.${cause}${suffix}`),
    };
  };
  const toSay = lines.filter(
    l => run.finished && (['failed', 'check', 'not-signed'].includes(l.state) || (rev && l.state === 'unsent' && fillText(l) !== null)),
  );
  const explorer = (l: Line) =>
    l.hash !== null && (l.state === 'check' || l.cause === 'unknown') ? (
      <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onTx(l.hash!)} />
    ) : null;

  const list = (
    <ListBox>
      {lines.map(l => {
        const a = (reg || rev) && toSay.includes(l) ? advice(l) : null;
        const status = <Text style={[styles.status, tone(l)]}>{statusText(l)}</Text>;
        return (
          <WalletRow
            key={l.wallet}
            name={t(language, 'mc.walletN', { n: String(l.n) })}
            address={l.wallet}
            mark={MARKS[l.state]}
            onPress={l.hash === null ? undefined : () => onTx(l.hash!)}
            right={
              reg || rev ? (
                status
              ) : (
                <View style={own.right}>
                  <Text style={own.amount}>{movnShort(l.amount)} MOVN</Text>
                  {status}
                </View>
              )
            }
            below={
              a && (
                <View style={styles.advice}>
                  {a.title !== null && <Text style={[styles.adviceTitle, styles.bad]}>{a.title}</Text>}
                  <Text style={styles.adviceText}>{keep(a.text)}</Text>
                  {explorer(l)}
                </View>
              )
            }
          />
        );
      })}
      {run.finished && run.skipped.map(s => <LeftRow key={s.address} language={language} left={s} gasPrice={run.gasPrice} />)}
    </ListBox>
  );

  if (!run.finished) {
    const notice = runNotice(run);
    const paused = notice?.kind === 'left-screen';
    // Also when all is sent but the approvals cannot be read: the run would not
    // end by itself.
    const canEnd = notice !== null || lines.some(l => l.state === 'check') || (rev && run.unread && run.view().settled);
    const says =
      notice === null
        ? null
        : notice.kind === 'unclear'
          ? t(language, 'mc.run.unclear', { n: String(notice.n) })
          : notice.kind === 'unread'
            ? notice.n === null
              ? t(language, 'mc.run.unreadReceiver')
              : t(language, 'mc.run.unreadWallet', { n: String(notice.n) })
            : t(language, `mc.run.${notice.kind === 'left-screen' ? 'left' : notice.kind}`);
    return (
      <Frame
        language={language}
        title={t(language, paused ? 'mc.run.paused' : 'mc.run.title')}
        onBack={onBack}
        steps={{ kind: run.kind, at: 2 }}
        footer={
          canEnd ? (
            <>
              {paused && <Button label={t(language, 'mc.run.resume')} kind="primary" onPress={onResume} />}
              <Button label={t(language, 'mc.run.end')} onPress={onEnd} />
            </>
          ) : undefined
        }
        over={
          asking && (
            <Dialog onDismiss={() => onAsk(false)}>
              <DialogTitle>{t(language, 'mc.run.endTitle')}</DialogTitle>
              <Lead>{t(language, `mc.run.end${suffix}`, { n: String(lines.filter(l => ['waiting', 'topup'].includes(l.state)).length) })}</Lead>
              <Button label={t(language, 'mc.run.endNo')} kind="primary" onPress={() => onAsk(false)} />
              <Button label={t(language, 'mc.run.end')} onPress={onEnd} />
            </Dialog>
          )
        }>
        {says !== null ? (
          <Note kind="warn" title={says} />
        ) : (
          <>
            <Box hl>
              <Big>{t(language, `mc.run.count${suffix}`, { total: String(total), n: String(sum.ok) })}</Big>
              <View style={own.track}>
                <View style={[own.fill, { width: `${(sum.ok / total) * 100}%` }]} />
              </View>
            </Box>
            <Lead>{t(language, 'mc.run.wait')}</Lead>
          </>
        )}
        {list}
      </Frame>
    );
  }

  const taken =
    sum.taken === undefined ? null : sum.taken === null ? t(language, 'mc.res.takenReceiver') : t(language, rev ? 'mc.res.takenWalletRevoke' : 'mc.res.takenWallet', { n: String(sum.taken) });
  // An unknown outcome holds the collection wallet (7-4), so a new collect is not
  // offered. A revoke is started anew from the group.
  const again = !rev && sum.again.length > 0 && (reg || sum.check === 0);
  const headline = (): { title: string; text: string | null } => {
    if (rev) {
      if (sum.unsent > 0) {
        return {
          title:
            sum.ok + sum.check + sum.unsure === 0
              ? t(language, 'mc.res.revokedNone')
              : t(language, 'mc.res.revokedOf', { total: String(lines.length + run.skipped.length), n: String(sum.ok) }),
          text: t(language, `mc.res.revokeLater${place}`),
        };
      }
      const not = sum.failed + sum.notSigned + sum.leftOut;
      const unclear = sum.check + sum.unsure;
      const parts = [
        sum.ok > 0 ? t(language, 'mc.res.revoked', { n: String(sum.ok) }) : unclear === 0 ? t(language, 'mc.res.revokedNone') : null,
        sum.ok + unclear > 0 && not > 0 ? t(language, 'mc.res.notRevoked', { n: String(not) }) : null,
        unclear > 0
          ? t(language, lines.length + run.skipped.length === 1 ? 'mc.res.revokeUnclear' : 'mc.res.unclear', { n: String(unclear) })
          : null,
      ];
      return { title: parts.filter(p => p !== null).join('\n'), text: null };
    }
    if (reg) {
      if (sum.unsent > 0) {
        return {
          title: t(language, 'mc.res.registeredOf', { total: String(total), n: String(sum.ok) }),
          text: t(language, 'mc.res.registerAgain'),
        };
      }
      const parts = [
        sum.ok > 0 ? t(language, 'mc.res.registered', { n: String(sum.ok) }) : sum.check === 0 ? t(language, 'mc.res.registeredNone') : null,
        sum.ok > 0 && sum.failed > 0 ? t(language, 'mc.res.notRegistered', { n: String(sum.failed) }) : null,
        sum.check > 0 ? t(language, 'mc.res.registerUnclear', { n: String(sum.check) }) : null,
      ];
      return { title: parts.filter(p => p !== null).join('\n'), text: null };
    }
    return {
      title: t(language, 'mc.res.collectedOf', { total: String(total), n: String(sum.ok) }),
      text: sum.failed + sum.unsent > 0 ? t(language, 'mc.res.stays') : null,
    };
  };
  const head = headline();
  return (
    <Frame
      language={language}
      title={t(language, sum.complete ? `mc.run.done${suffix}` : 'mc.run.result')}
      steps={{ kind: run.kind, at: 2 }}
      footer={
        again ? (
          <>
            <Button label={t(language, reg ? 'mc.group.again' : 'mc.res.collectAgain')} kind="primary" onPress={onAgain} />
            <Button label={t(language, 'mc.later')} onPress={onClose} />
          </>
        ) : (
          <>
            <Button label={t(language, rev && sum.complete && run.toReceiver ? 'mc.close' : 'mc.ok')} kind="primary" onPress={onClose} />
            {offer !== null && <Button label={t(language, offer === 'group' ? 'mc.group.delete' : 'mc.group.remove')} onPress={onOffer} />}
          </>
        )
      }
      over={over}>
      {run.view().crashed && <Note kind="bad" title={t(language, 'mc.run.crashed')} />}
      {sum.complete && rev ? (
        <RevokeDone language={language} run={run} offer={offer} />
      ) : sum.complete ? (
        <View style={styles.finish}>
          <View style={styles.tick}>
            <Text style={styles.tickText}>✓</Text>
          </View>
          <View style={styles.rowMain}>
            <Text style={styles.finishText}>
              {keep(
                reg
                  ? t(language, total > 1 ? 'mc.res.registeredAll' : 'mc.res.registered', { n: String(total) })
                  : t(language, 'mc.res.collected', { amount: movnShort(movn) }),
              )}
            </Text>
            {groupName !== null && <Text style={styles.noteText}>{keep(t(language, 'mc.res.savedAs', { name: groupName }))}</Text>}
          </View>
        </View>
      ) : (
        <>
          {taken !== null && (
            <Note kind="bad" title={taken}>
              {typeof sum.taken === 'number' && (
                <>
                  <Text style={styles.noteText}>{keep(t(language, rev ? 'mc.res.takenWalletDoRevoke' : 'mc.res.takenWalletDo'))}</Text>
                  <LinkText label={`${t(language, 'mc.explorer')} ›`} onPress={() => onAddress(run.wallets[sum.taken! - 1])} />
                </>
              )}
            </Note>
          )}
          {(taken === null || sum.ok > 0) && (
            <Note kind="warn" title={head.title}>
              {head.text}
            </Note>
          )}
        </>
      )}
      {!reg &&
        !rev &&
        toSay.map(l => {
          const a = advice(l);
          return (
            <Note
              key={l.wallet}
              kind="plain"
              title={undefined}>
              <Text style={[styles.adviceTitle, l.state === 'failed' ? styles.bad : styles.wait]}>
                {t(language, l.state === 'failed' ? 'mc.res.lineFailed' : 'mc.res.lineUnclear', { n: String(l.n) })}
              </Text>
              {a.title !== null && <Text style={styles.adviceText}>{a.title}</Text>}
              <Text style={styles.adviceText}>{keep(a.text)}</Text>
              {explorer(l)}
            </Note>
          );
        })}
      {!(sum.complete && rev) && list}
      {sum.complete && reg && <Lead>{t(language, 'mc.res.nowCollect')}</Lead>}
    </Frame>
  );
};

// A wallet left out before signing, with what to do (5-6).
const LeftRow: React.FC<{ language: Language; left: Skipped[number]; gasPrice: bigint }> = ({ language, left, gasPrice }) => (
  <WalletRow
    name={t(language, 'mc.wallet')}
    address={left.address}
    mark={unsure(left.why) ? 'ask' : 'bad'}
    right={<LeftStatus language={language} why={left.why} />}
    below={
      <View style={styles.advice}>
        <Text style={styles.adviceText}>
          {keep(
            left.why === 'needs-bnb'
              ? t(language, 'mc.do.needsBnb', { amount: bnbFull(TOKEN_GAS_LIMIT * gasPrice) })
              : t(language, left.why === 'unreadable' ? 'mc.do.nodeRevoke' : 'mc.do.waitRevoke'),
          )}
        </Text>
      </View>
    }
  />
);

const own = StyleSheet.create({
  full: { color: Theme.colors.text, fontSize: 13, lineHeight: 20, fontFamily: 'monospace', fontWeight: '700' },
  head: { color: Theme.colors.primary, fontSize: 17, fontWeight: '800' },
  amount: { flexShrink: 1, color: Theme.colors.text, fontSize: 13, fontWeight: '700', textAlign: 'right' },
  pays: { borderTopWidth: 1, borderTopColor: Theme.colors.border, paddingTop: Theme.space.sm, gap: 3 },
  paysAmount: { color: Theme.colors.text, fontSize: 15, fontWeight: '700', textAlign: 'right' },
  approver: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: Theme.space.sm,
    borderTopWidth: 1,
    borderTopColor: Theme.colors.border,
    paddingTop: Theme.space.sm,
  },
  who: { gap: 3 },
  right: { flexShrink: 1, maxWidth: '45%', alignItems: 'flex-end', gap: 3 },
  error: { color: Theme.colors.dangerText, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  track: { height: 6, borderRadius: 3, backgroundColor: Theme.colors.border, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, backgroundColor: Theme.colors.primary },
});
