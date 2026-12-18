import { Transaction } from 'micro-eth-signer';
import { normalizeAddress, sameAddress } from '../address';
import { CHAIN_ID } from '../chain';
import type { EvmFinal } from '../evm/broadcast';
import type { EvmSignature } from '../evm/sign';
import { CollectBundle, CollectWork, collectBatchHash } from '../qr';
import { MAX_ALLOWANCE, MAX_GAS_PRICE, MIN_TOKEN_GAS_LIMIT, SET_SIZE, TOKEN_GAS_LIMIT, TOPUP_GAS_LIMIT, TOPUP_TARGET } from './limits';
import { MOVN_ADDRESS } from './plan';

// The allow table of a collect batch.
// It is a boundary of its own: readSend never learns approve or transferFrom.

const APPROVE = '095ea7b3';
const TRANSFER_FROM = '23b872dd';
const TRANSFER = 'a9059cbb';
const MAX_NONCE = 2n ** 64n - 1n; // EIP-2681

export type BundleErrorCode =
  | 'header'
  | 'wallets'
  | 'not-tx'
  | 'not-allowed'
  | 'gas-price'
  | 'gas-limit'
  | 'nonce'
  | 'amount'
  | 'structure'
  | 'order'
  | 'different'
  | 'signature';

// Why a batch is refused, precisely enough for the signer to say it.
export type RefusalReason =
  | 'header'
  | 'wallets'
  | 'not-tx'
  | 'not-legacy'
  | 'chain'
  | 'nonce'
  | 'gas-price'
  | 'gas-limit'
  | 'call-shape'
  | 'bad-recipient'
  | 'other-contract'
  | 'value-on-call'
  | 'transfer'
  | 'other-function'
  | 'topup-in-collect'
  | 'topup-sender'
  | 'topup-to'
  | 'topup-amount'
  | 'topup-zero'
  | 'approve-in-collect'
  | 'approve-sender'
  | 'approve-spender'
  | 'approve-amount'
  | 'revoke-spender'
  | 'revoke-amount'
  | 'collect-in-work'
  | 'collect-sender'
  | 'collect-to'
  | 'collect-owner'
  | 'collect-amount'
  | 'structure'
  | 'order'
  | 'different'
  | 'signature';

const REASON_OF: Record<BundleErrorCode, RefusalReason> = {
  header: 'header',
  wallets: 'wallets',
  'not-tx': 'not-tx',
  'not-allowed': 'other-function',
  'gas-price': 'gas-price',
  'gas-limit': 'gas-limit',
  nonce: 'nonce',
  amount: 'collect-amount',
  structure: 'structure',
  order: 'order',
  different: 'different',
  signature: 'signature',
};

export class BundleError extends Error {
  readonly reason: RefusalReason;
  // index: which transaction of the batch, counted from 0.
  constructor(readonly code: BundleErrorCode, message: string, readonly index?: number, reason?: RefusalReason) {
    super(message);
    this.name = 'BundleError';
    this.reason = reason ?? REASON_OF[code];
  }
}

function fail(code: BundleErrorCode, message: string, index?: number, reason?: RefusalReason): never {
  throw new BundleError(code, message, index, reason);
}

export type BundleTxKind = 'topup' | 'approve' | 'revoke' | 'collect';

// wallet is the 10mo wallet the transaction is for. amount is the BNB of a
// top-up, the MOVN of a collect, the allowance of an approve or revoke.
export type BundleItem = {
  kind: BundleTxKind;
  from: string;
  wallet: string;
  nonce: bigint;
  gasLimit: bigint;
  amount: bigint;
};

export type BundleView = {
  work: CollectWork;
  receiver: string | null;
  other: string | null;
  wallets: string[];
  gasPrice: bigint;
  items: BundleItem[];
  topupTotal: bigint;
  // Gas limit × gas price over all transactions. Top-ups are not fees: they
  // stay the user's, in the 10MO wallets.
  maxFee: bigint;
};

const isZero = (a: string) => /^0x0{40}$/i.test(a);

function address(a: string | null, what: string): string {
  const normal = a === null ? null : normalizeAddress(a);
  if (!normal || isZero(normal)) {
    fail('header', `bad ${what}`);
  }
  return normal;
}

type Raw = { nonce: bigint; gasPrice: bigint; gasLimit: bigint; to: string; value: bigint; data: string; chainId: bigint };

function readRaw(unsigned: Uint8Array, i: number): Raw {
  let parsed: ReturnType<typeof Transaction.fromBytes>;
  try {
    parsed = Transaction.fromBytes(unsigned);
  } catch (e) {
    fail('not-tx', String((e as Error)?.message ?? e), i);
  }
  if (parsed.type !== 'legacy' || parsed.isSigned) {
    fail('not-allowed', 'only unsigned legacy transactions are accepted', i, 'not-legacy');
  }
  // The bytes signed are the re-encoded ones, so they must be the bytes shown.
  const again = parsed.toBytes({ includeSignature: false });
  if (again.length !== unsigned.length || again.some((b, k) => b !== unsigned[k])) {
    fail('not-tx', 'transaction is not in canonical form', i);
  }
  const raw = parsed.raw as Raw;
  if (raw.chainId !== CHAIN_ID) {
    fail('not-allowed', `chain ${raw.chainId} is not BSC`, i, 'chain');
  }
  if (raw.nonce < 0n || raw.nonce >= MAX_NONCE) {
    fail('nonce', 'nonce out of range', i);
  }
  if (raw.gasPrice <= 0n || raw.gasPrice > MAX_GAS_PRICE) {
    fail('gas-price', `gas price ${raw.gasPrice} wei is out of range`, i);
  }
  return raw;
}

// Exact ABI: a selector and whole 32-byte words; address words carry 12 zero bytes.
function words(data: string, count: number, i: number): string[] {
  if (data.length !== 8 + 64 * count) {
    fail('not-allowed', 'call data has the wrong length', i, 'call-shape');
  }
  return Array.from({ length: count }, (_, k) => data.slice(8 + 64 * k, 8 + 64 * (k + 1)));
}

function wordAddress(word: string, i: number): string {
  const a = normalizeAddress('0x' + word.slice(24));
  if (!/^0{24}/.test(word) || !a || isZero(a)) {
    fail('not-allowed', 'bad address argument', i, 'call-shape');
  }
  return a;
}

type Call =
  | { call: 'topup'; to: string; value: bigint }
  | { call: 'approve'; spender: string; amount: bigint }
  | { call: 'transferFrom'; owner: string; to: string; amount: bigint };

function readCall(raw: Raw, i: number): Call {
  const data = raw.data.replace(/^0x/, '').toLowerCase();
  if (data === '') {
    const to = normalizeAddress(raw.to);
    if (!to || isZero(to)) {
      fail('not-allowed', 'bad recipient', i, 'bad-recipient');
    }
    return { call: 'topup', to, value: raw.value };
  }
  if (!sameAddress(raw.to, MOVN_ADDRESS) || raw.value !== 0n) {
    fail('not-allowed', 'only MOVN calls without value are accepted', i, sameAddress(raw.to, MOVN_ADDRESS) ? 'value-on-call' : 'other-contract');
  }
  if (data.startsWith(APPROVE)) {
    const [spender, amount] = words(data, 2, i);
    return { call: 'approve', spender: wordAddress(spender, i), amount: BigInt('0x' + amount) };
  }
  if (data.startsWith(TRANSFER_FROM)) {
    const [owner, to, amount] = words(data, 3, i);
    return { call: 'transferFrom', owner: wordAddress(owner, i), to: wordAddress(to, i), amount: BigInt('0x' + amount) };
  }
  fail('not-allowed', 'only approve and transferFrom are accepted', i, data.startsWith(TRANSFER) ? 'transfer' : 'other-function');
}

function checkHeader(bundle: CollectBundle): { receiver: string | null; other: string | null; wallets: string[] } {
  const { work, wallets } = bundle.header;
  // The QR decoder already refuses other works; this boundary does not rely on it.
  if (work !== 'register' && work !== 'collect' && work !== 'revoke') {
    fail('header', 'unknown work');
  }
  const receiver = bundle.header.receiver === null ? null : address(bundle.header.receiver, 'receiver');
  const other = bundle.header.other === null ? null : address(bundle.header.other, 'revoke spender');
  if (work === 'revoke' ? other === null : receiver === null || other !== null) {
    fail('header', `header does not fit ${work}`);
  }
  if (wallets.length < 1 || wallets.length > SET_SIZE) {
    fail('wallets', `${wallets.length} wallets is out of range`);
  }
  const list = wallets.map(w => {
    const a = normalizeAddress(w);
    if (!a || isZero(a)) {
      fail('wallets', 'bad wallet address');
    }
    return a;
  });
  list.forEach((a, k) => {
    if (list.slice(0, k).some(b => sameAddress(a, b))) {
      fail('wallets', 'same wallet twice');
    }
    if ((receiver && sameAddress(a, receiver)) || (other && sameAddress(a, other))) {
      fail('wallets', 'a wallet is also the receiver or the revoke spender');
    }
  });
  return { receiver, other, wallets: list };
}

export function verifyBundle(bundle: CollectBundle): BundleView {
  const { work } = bundle.header;
  const { receiver, other, wallets } = checkHeader(bundle);
  const { txs } = bundle;
  const limit = work === 'collect' ? SET_SIZE : 2 * SET_SIZE;
  if (txs.length < 1 || txs.length > limit) {
    fail('structure', `${txs.length} transactions is out of range`);
  }
  const indexOf = (a: string) => wallets.findIndex(w => sameAddress(w, a));
  const items: BundleItem[] = [];
  let gasPrice: bigint | null = null;
  txs.forEach(({ from, unsigned }, i) => {
    const sender = normalizeAddress(from);
    if (!sender) {
      fail('not-allowed', 'bad sender', i, 'not-tx');
    }
    const raw = readRaw(unsigned, i);
    if (gasPrice !== null && raw.gasPrice !== gasPrice) {
      fail('gas-price', 'gas price differs within the batch', i);
    }
    gasPrice = raw.gasPrice;
    const c = readCall(raw, i);
    const fromReceiver = receiver !== null && sameAddress(sender, receiver);
    const tokenLimit = () => {
      if (raw.gasLimit < MIN_TOKEN_GAS_LIMIT || raw.gasLimit > TOKEN_GAS_LIMIT) {
        fail('gas-limit', `gas limit ${raw.gasLimit} is out of range`, i);
      }
    };
    const item = (kind: BundleTxKind, wallet: string, amount: bigint): BundleItem => ({
      kind,
      from: sender,
      wallet,
      nonce: raw.nonce,
      gasLimit: raw.gasLimit,
      amount,
    });
    if (c.call === 'topup') {
      if (work === 'collect' || !fromReceiver || indexOf(c.to) < 0) {
        fail('not-allowed', 'a top-up goes from the receiver to a listed wallet', i,
          work === 'collect' ? 'topup-in-collect' : !fromReceiver ? 'topup-sender' : 'topup-to');
      }
      if (c.value <= 0n || c.value > TOPUP_TARGET) {
        fail('amount', `top-up ${c.value} is out of range`, i, c.value <= 0n ? 'topup-zero' : 'topup-amount');
      }
      if (raw.gasLimit !== TOPUP_GAS_LIMIT) {
        fail('gas-limit', 'a top-up uses exactly 21,000 gas', i);
      }
      items.push(item('topup', wallets[indexOf(c.to)], c.value));
    } else if (c.call === 'approve') {
      if (work === 'collect' || indexOf(sender) < 0) {
        fail('not-allowed', 'an approve is sent by a listed wallet', i, work === 'collect' ? 'approve-in-collect' : 'approve-sender');
      }
      if (work === 'register' && !(sameAddress(c.spender, receiver as string) && c.amount === MAX_ALLOWANCE)) {
        fail('not-allowed', 'register approves the receiver without limit', i,
          sameAddress(c.spender, receiver as string) ? 'approve-amount' : 'approve-spender');
      }
      if (work === 'revoke' && !(sameAddress(c.spender, other as string) && c.amount === 0n)) {
        fail('not-allowed', 'revoke sets the named spender to zero', i,
          sameAddress(c.spender, other as string) ? 'revoke-amount' : 'revoke-spender');
      }
      tokenLimit();
      items.push(item(work === 'register' ? 'approve' : 'revoke', sender, c.amount));
    } else {
      if (work !== 'collect' || !fromReceiver || !sameAddress(c.to, receiver as string) || indexOf(c.owner) < 0) {
        fail('not-allowed', 'collect moves MOVN from a listed wallet to the receiver', i,
          work !== 'collect'
            ? 'collect-in-work'
            : !fromReceiver
              ? 'collect-sender'
              : !sameAddress(c.to, receiver as string)
                ? 'collect-to'
                : 'collect-owner');
      }
      if (c.amount <= 0n) {
        fail('amount', 'collect amount must be above zero', i, 'collect-amount');
      }
      tokenLimit();
      items.push(item('collect', wallets[indexOf(c.owner)], c.amount));
    }
  });

  // Top-ups first, then one main transaction per wallet, both in list order.
  const topups = items.filter(t => t.kind === 'topup');
  const main = items.filter(t => t.kind !== 'topup');
  if (items.slice(0, topups.length).some(t => t.kind !== 'topup')) {
    fail('order', 'top-ups come before the other transactions');
  }
  topups.forEach((t, k) => {
    if (k > 0 && indexOf(t.wallet) <= indexOf(topups[k - 1].wallet)) {
      fail('order', 'top-ups follow the wallet list, one per wallet');
    }
  });
  if (main.length !== wallets.length || main.some((t, k) => !sameAddress(t.wallet, wallets[k]))) {
    fail('structure', 'each wallet has exactly one transaction, in list order');
  }
  if (work === 'revoke' && (receiver !== null) !== topups.length > 0) {
    fail('header', 'a revoke names the receiver only for top-ups');
  }
  // A top-up means the receiver's key is read, so the revoke is the set's own.
  if (work === 'revoke' && receiver !== null && !sameAddress(receiver, other as string)) {
    fail('header', 'a revoke with top-ups revokes the receiver itself');
  }

  // Each sender's nonces go up by one in batch order.
  const last = new Map<string, bigint>();
  items.forEach((t, i) => {
    const key = t.from.toLowerCase();
    const before = last.get(key);
    if (before !== undefined && t.nonce !== before + 1n) {
      fail('nonce', 'nonces of a wallet must follow one another', i);
    }
    last.set(key, t.nonce);
  });

  const price = gasPrice as unknown as bigint;
  const topupTotal = topups.reduce((sum, t) => sum + t.amount, 0n);
  return {
    work,
    receiver,
    other,
    wallets,
    gasPrice: price,
    items,
    topupTotal,
    maxFee: items.reduce((sum, t) => sum + t.gasLimit * price, 0n),
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Nothing is returned unless the batch passes again and every signature
// recovers to the wallet that sends that transaction. A revoke may come
// without the signatures of wallets the user left out; their final is
// null and must not be sent.
export function attachBundle(
  bundle: CollectBundle,
  signed: { batchHash: Uint8Array; signatures: (EvmSignature | null)[] },
): { view: BundleView; finals: (EvmFinal | null)[] } {
  const view = verifyBundle(bundle);
  if (!sameBytes(signed.batchHash, collectBatchHash(bundle))) {
    fail('different', 'signatures are for another batch');
  }
  if (signed.signatures.length !== bundle.txs.length) {
    fail('different', 'signature count does not match');
  }
  signed.signatures.forEach((s, i) => {
    if (s === null && view.items[i].kind !== 'revoke') {
      fail('different', 'only a revoke may be left unsigned', i);
    }
  });
  if (!view.items.some((t, i) => t.kind !== 'topup' && signed.signatures[i] !== null)) {
    fail('different', 'no wallet signed');
  }
  const finals = bundle.txs.map(({ unsigned }, i) => {
    const signature = signed.signatures[i];
    if (signature === null) {
      return null;
    }
    // Only the three signature values are taken, so nothing else of the
    // transaction can be replaced on the way.
    const { r, s, yParity } = signature;
    let ok = false;
    let final: EvmFinal | null = null;
    try {
      const tx = Transaction.fromBytes(unsigned);
      // strict: false keeps the nonce range verifyBundle accepted.
      const withSig = new Transaction('legacy', { ...(tx.raw as object), r, s, yParity } as never, {
        allowSignatureFields: true,
        strict: false,
      });
      ok =
        withSig.verifySignature() &&
        sameAddress(withSig.sender, view.items[i].from) &&
        sameBytes(withSig.toBytes({ includeSignature: false }), unsigned);
      final = { raw: withSig.toHex(), hash: withSig.hash };
    } catch (e) {
      fail('signature', String((e as Error)?.message ?? e), i);
    }
    if (!ok || final === null) {
      fail('signature', 'signature does not belong to the sending wallet', i);
    }
    return final;
  });
  return { view, finals };
}
