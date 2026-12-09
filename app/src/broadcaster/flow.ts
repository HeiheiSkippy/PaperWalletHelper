import { ethHex } from 'micro-eth-signer';
import { ERC20, createContract } from 'micro-eth-signer/abi.js';
import { normalizeAddress, sameAddress } from '../core/address';
import { FinalizeError, finalizeSigned } from '../core/btc/broadcast';
import { BuildError, Payment, Recipient, buildPsbt, checkPays, readRecipient } from '../core/btc/build';
import { Chain } from '../core/btc/chain';
import {
  Fetcher,
  HistoryEntry,
  Holdings,
  MempoolError,
  broadcastWatched,
  fetchBalance,
  fetchFeeRates,
  fetchHistory,
  fetchUtxos,
} from '../core/btc/mempool';
import { readTransaction } from '../core/btc/psbt';
import { MAX_GAS_PRICE } from '../core/chain';
import { attachSignature } from '../core/evm/broadcast';
import { BNB_DECIMALS, EvmAsset, EvmError, TOKENS, Token, buildSend, gasLimitFor, readSend } from '../core/evm/send';
import { EvmBatchView, readSendBatch } from '../core/evm/batch';
import { EvmBatchTx, QrPayload, evmBatchHash, evmTxHash, qrParts } from '../core/qr';
import { CallRequest, Client, RpcError } from '../core/rpc';
import { parseAmount } from '../core/units';
import { Loaded } from '../tx';
import { Wallet, btcAddress } from './wallets';

const erc20 = createContract(ERC20);

export type Asset = Chain | EvmAsset;

// The first asset is the send default. BMB leads so a slip sends the cheaper coin.
export const ASSETS: Record<Wallet['kind'], Asset[]> = {
  btc: ['BMB', 'BTC'],
  evm: ['BNB', 'WBMB', 'MOVN', 'USDT'],
};

export function decimalsOf(asset: Asset): number {
  if (asset === 'BTC' || asset === 'BMB') {
    return 8;
  }
  return asset === 'BNB' ? BNB_DECIMALS : TOKENS[asset].decimals;
}

export class SendError extends Error {
  // index: which payment, set only when there are several.
  constructor(readonly code: string, message: string, readonly index?: number) {
    super(message);
    this.name = 'SendError';
  }
}

export function errorIndex(e: unknown): number | undefined {
  return e instanceof SendError || e instanceof BuildError || e instanceof EvmError ? e.index : undefined;
}

export function errorCode(e: unknown): string {
  if (e instanceof SendError) {
    return e.code;
  }
  if (e instanceof BuildError || e instanceof FinalizeError) {
    return e.code;
  }
  if (e instanceof EvmError) {
    return e.code === 'not-tx' || e.code === 'not-allowed' || e.code === 'nonce' ? 'check' : e.code;
  }
  if (e instanceof MempoolError) {
    return e.code === 'network' || e.code === 'too-many-txs' || e.code === 'rejected' ? e.code : 'server';
  }
  if (e instanceof RpcError) {
    return e.code === 'unreachable' ? 'network' : e.code === 'node' ? 'node' : 'server';
  }
  return 'unknown';
}

export type Net = { fetcher: Fetcher; client: Client };

// BSC blocks come every second or so; nothing waits unconfirmed.
export async function balanceOf(net: Net, wallet: Wallet, asset: Asset): Promise<Holdings> {
  if (asset === 'BTC' || asset === 'BMB') {
    const own = btcAddress(wallet);
    return fetchBalance(net.fetcher, asset, own.address, own.script);
  }
  const spendable =
    asset === 'BNB'
      ? await net.client.bnbBalance(wallet.address)
      : await net.client.tokenBalance(TOKENS[asset].address, wallet.address);
  return { spendable, incoming: 0n, change: 0n };
}

export async function historyOf(
  net: Net,
  wallet: Wallet,
  chain: Chain,
): Promise<{ balance: Holdings; entries: HistoryEntry[] }> {
  const own = btcAddress(wallet);
  return fetchHistory(net.fetcher, chain, own.address, own.script);
}

// Opened in the phone's browser; the app itself never contacts an explorer.
export function explorerUrl(wallet: Wallet, asset: Asset): string {
  if (asset === 'BTC') {
    return `https://mempool.space/address/${wallet.address}`;
  }
  if (asset === 'BMB') {
    return `https://blockchain.mobick.info/address/${wallet.address}`;
  }
  if (asset === 'BNB') {
    return `https://bscscan.com/address/${wallet.address}`;
  }
  return `https://bscscan.com/token/${TOKENS[asset].address}?a=${wallet.address}`;
}

// The chain's own record, for the user to check what the node reported.
export function txExplorerUrl(chain: Chain | 'BSC', txid: string): string {
  if (chain === 'BSC') {
    return `https://bscscan.com/tx/${txid}`;
  }
  return chain === 'BTC' ? `https://mempool.space/tx/${txid}` : `https://blockchain.mobick.info/tx/${txid}`;
}

export type FeeChoice = { fast: number; normal: number; slow: number };

export async function feeChoices(net: Net, chain: Chain): Promise<FeeChoice> {
  const rates = await fetchFeeRates(net.fetcher, chain);
  return { fast: rates.fastest, normal: rates.halfHour, slow: rates.hour };
}

export type Pending = { loaded: Loaded; parts: string[]; chain: Chain | 'BSC' };

export type PayText = { to: string; amount: string | 'all' };

export type SendRequest = {
  wallet: Wallet;
  asset: Asset;
  pays: PayText[];
  feeRate?: number;
};

function amountOf(asset: Asset, amount: string | 'all', index?: number): bigint | 'all' {
  if (amount === 'all') {
    return 'all';
  }
  const value = parseAmount(amount, decimalsOf(asset));
  if (value === null || value <= 0n) {
    throw new SendError('amount', 'amount is not a positive number', index);
  }
  return value;
}

function addressKey(text: string): string {
  try {
    return readRecipient(text).address;
  } catch {
    return text.trim();
  }
}

// For each address, the index of an earlier equal address, or -1.
export function repeatsOf(addresses: string[]): number[] {
  const keys = addresses.map(addressKey);
  return keys.map((k, i) => (k === '' || keys.indexOf(k) === i ? -1 : keys.indexOf(k)));
}

export async function buildPending(net: Net, req: SendRequest): Promise<Pending> {
  if (req.asset === 'BTC' || req.asset === 'BMB') {
    return buildBtc(net, req, req.asset);
  }
  return buildEvm(net, req, req.asset);
}

async function buildBtc(net: Net, req: SendRequest, chain: Chain): Promise<Pending> {
  const from = btcAddress(req.wallet);
  const multi = req.pays.length > 1;
  const pays: Payment[] = req.pays.map((p, i) => {
    const at = multi ? i : undefined;
    let to: Recipient;
    try {
      to = readRecipient(p.to);
    } catch (e) {
      throw e instanceof BuildError ? new BuildError(e.code, e.message, at) : e;
    }
    if (to.address === from.address) {
      throw new SendError('self', 'recipient is the sending wallet', at);
    }
    return { to, amount: amountOf(req.asset, p.amount, at) };
  });
  // Checked before the network call so a bad form never waits on the server.
  checkPays(pays);
  const utxos = await fetchUtxos(net.fetcher, chain, from.address, from.script);
  const built = buildPsbt({ chain, from, utxos, pays, feeRate: req.feeRate ?? 1 });
  return {
    loaded: { kind: 'btc', psbt: built.psbt, view: readTransaction(built.psbt) },
    parts: qrParts({ kind: 'psbt', psbt: built.psbt }),
    chain,
  };
}

// The node runs the transaction to estimate gas, so a refusal here means it
// would fail on chain and still cost the fee.
async function estimate(net: Net, req: CallRequest): Promise<bigint> {
  try {
    return await net.client.estimateGas(req);
  } catch (e) {
    if (e instanceof RpcError && e.code === 'node') {
      const insufficient = /insufficient funds/i.test(e.message);
      throw new SendError(insufficient ? 'insufficient' : 'will-fail', e.message);
    }
    throw e;
  }
}

export type Outcome = 'waiting' | 'ok' | 'failed';

// What the node reports; the cause of a failure is not guessed.
export async function evmOutcome(net: Net, hash: string): Promise<Outcome> {
  const receipt = await net.client.receipt(hash);
  if (receipt === null) {
    return 'waiting';
  }
  return receipt.ok ? 'ok' : 'failed';
}

async function buildEvm(net: Net, req: SendRequest, asset: EvmAsset): Promise<Pending> {
  if (req.pays.length !== 1) {
    throw new SendError('recipients', 'BSC sends take a single recipient');
  }
  const [pay] = req.pays;
  const from = req.wallet.address;
  const to = normalizeAddress(pay.to);
  if (!to) {
    throw new SendError('recipient', 'invalid recipient');
  }
  if (sameAddress(to, from)) {
    throw new SendError('self', 'recipient is the sending wallet');
  }
  const requested = amountOf(asset, pay.amount);
  const [nonce, gasPrice, bnb] = await Promise.all([
    net.client.nonce(from),
    net.client.gasPrice(),
    net.client.bnbBalance(from),
  ]);
  if (gasPrice <= 0n || gasPrice > MAX_GAS_PRICE) {
    throw new SendError('gas-price', `gas price ${gasPrice} is over the cap`);
  }

  let amount: bigint;
  let gasLimit: bigint;
  if (asset === 'BNB') {
    const probe = requested === 'all' || requested > bnb ? bnb : requested;
    gasLimit = gasLimitFor('BNB', await estimate(net, { from, to, value: probe }));
    const fee = gasLimit * gasPrice;
    amount = requested === 'all' ? bnb - fee : requested;
    if (amount <= 0n || amount + fee > bnb) {
      throw new SendError('insufficient', 'BNB balance does not cover the amount and gas');
    }
  } else {
    const token: Token = asset;
    const balance = await net.client.tokenBalance(TOKENS[token].address, from);
    amount = requested === 'all' ? balance : requested;
    if (amount <= 0n || amount > balance) {
      throw new SendError('insufficient', 'token balance does not cover the amount');
    }
    const data = ethHex.encode(erc20.transfer.encodeInput({ to, value: amount }));
    gasLimit = gasLimitFor(token, await estimate(net, { from, to: TOKENS[token].address, data }));
    if (gasLimit * gasPrice > bnb) {
      throw new SendError('no-gas', 'BNB balance does not cover the gas');
    }
  }

  const unsigned = buildSend({ asset, to, amount }, { nonce, gasPrice, gasLimit });
  return {
    loaded: { kind: 'evm', from, unsigned, view: readSend(unsigned) },
    parts: qrParts({ kind: 'evm-tx', from, unsigned }),
    chain: 'BSC',
  };
}

export type PendingBatch = { txs: EvmBatchTx[]; hash: Uint8Array; view: EvmBatchView; parts: string[] };

// Several BSC recipients: one transaction each, consecutive nonces, one gas
// price, balances checked against the totals.
export async function buildEvmBatch(net: Net, req: SendRequest): Promise<PendingBatch> {
  const asset = req.asset;
  if (asset === 'BTC' || asset === 'BMB') {
    throw new SendError('recipients', 'not a BSC send');
  }
  if (req.pays.length < 2) {
    throw new SendError('recipients', 'a batch takes two or more recipients');
  }
  const from = req.wallet.address;
  const pays = req.pays.map((p, i) => {
    const to = normalizeAddress(p.to);
    if (!to) {
      throw new SendError('recipient', 'invalid recipient', i);
    }
    if (sameAddress(to, from)) {
      throw new SendError('self', 'recipient is the sending wallet', i);
    }
    const amount = amountOf(asset, p.amount, i);
    if (amount === 'all') {
      throw new SendError('amount', 'all is for a single recipient', i);
    }
    return { to, amount };
  });
  pays.forEach((p, i) => {
    if (pays.slice(0, i).some(q => sameAddress(q.to, p.to))) {
      throw new SendError('duplicate', 'same recipient twice', i);
    }
  });
  const [nonce, gasPrice, bnb] = await Promise.all([
    net.client.nonce(from),
    net.client.gasPrice(),
    net.client.bnbBalance(from),
  ]);
  if (gasPrice <= 0n || gasPrice > MAX_GAS_PRICE) {
    throw new SendError('gas-price', `gas price ${gasPrice} is over the cap`);
  }
  const limits: bigint[] = [];
  for (const [i, p] of pays.entries()) {
    const call =
      asset === 'BNB'
        ? { from, to: p.to, value: p.amount }
        : { from, to: TOKENS[asset].address, data: ethHex.encode(erc20.transfer.encodeInput({ to: p.to, value: p.amount })) };
    try {
      limits.push(gasLimitFor(asset, await estimate(net, call)));
    } catch (e) {
      if (e instanceof SendError || e instanceof EvmError) {
        throw new SendError(e.code, e.message, i);
      }
      throw e;
    }
  }
  const total = pays.reduce((sum, p) => sum + p.amount, 0n);
  const gas = limits.reduce((sum, l) => sum + l * gasPrice, 0n);
  if (asset === 'BNB') {
    if (total + gas > bnb) {
      throw new SendError('insufficient', 'BNB balance does not cover the amounts and gas');
    }
  } else {
    const balance = await net.client.tokenBalance(TOKENS[asset].address, from);
    if (total > balance) {
      throw new SendError('insufficient', 'token balance does not cover the amounts');
    }
    if (gas > bnb) {
      throw new SendError('no-gas', 'BNB balance does not cover the gas');
    }
  }
  const txs = pays.map((p, i) => ({
    from,
    unsigned: buildSend({ asset, to: p.to, amount: p.amount }, { nonce: nonce + BigInt(i), gasPrice, gasLimit: limits[i] }),
  }));
  return {
    txs,
    hash: evmBatchHash(txs),
    view: readSendBatch(txs),
    parts: qrParts({ kind: 'evm-batch', purpose: 'send', txs }),
  };
}

export type Signed = { kind: 'btc'; chain: Chain; raw: Uint8Array; txid: string } | { kind: 'evm'; raw: string; hash: string };

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function readSigned(pending: Pending, payload: QrPayload): Signed {
  const { loaded } = pending;
  if (loaded.kind === 'btc') {
    if (payload.kind !== 'psbt') {
      throw new SendError('not-signed-qr', 'not a signed PSBT');
    }
    const { raw, txid } = finalizeSigned(loaded.psbt, payload.psbt);
    return { kind: 'btc', chain: pending.chain as Chain, raw, txid };
  }
  if (payload.kind !== 'evm-sig') {
    throw new SendError('not-signed-qr', 'not an EVM signature');
  }
  if (!sameBytes(payload.txHash, evmTxHash(loaded.unsigned))) {
    throw new SendError('different', 'signature is for another transaction');
  }
  const { raw, hash } = attachSignature(loaded.unsigned, payload.signature, loaded.from);
  return { kind: 'evm', raw, hash };
}

// 'unknown': the server never confirmed it, but it may still have gone out.
export async function broadcast(
  net: Net,
  signed: Signed,
  onSlow?: () => void,
  onLate?: (outcome: 'sent' | MempoolError) => void,
): Promise<{ txid: string; result: 'sent' | 'unknown' }> {
  if (signed.kind === 'btc') {
    const result = await broadcastWatched(net.fetcher, signed.chain, signed.raw, signed.txid, { onSlow, onLate });
    return { txid: signed.txid, result };
  }
  return { txid: await net.client.send(signed.raw, signed.hash), result: 'sent' };
}
