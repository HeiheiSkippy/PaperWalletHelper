import { Address, NETWORK, OutScript, selectUTXO } from '@scure/btc-signer';
import { Chain, setChainLabel } from './chain';
import { PublicAddress } from './key';
import { Utxo } from './mempool';
import { MAX_FEE_RATE, readTransaction } from './psbt';

export type BuildErrorCode =
  | 'recipient'
  | 'recipients'
  | 'duplicate'
  | 'no-utxos'
  | 'insufficient'
  | 'dust-amount'
  | 'fee-rate'
  | 'check';

export class BuildError extends Error {
  // index: which payment, set only when there are several.
  constructor(readonly code: BuildErrorCode, message: string, readonly index?: number) {
    super(message);
    this.name = 'BuildError';
  }
}

export type Recipient = { address: string; script: Uint8Array; dust: bigint };

// Bitcoin Core dust limits at 3 sat/vB, by output type.
const DUST: Record<string, bigint> = { pkh: 546n, sh: 540n, wpkh: 294n, wsh: 330n, tr: 330n };

export function readRecipient(text: string): Recipient {
  let decoded: ReturnType<ReturnType<typeof Address>['decode']>;
  try {
    decoded = Address(NETWORK).decode(text.trim());
  } catch {
    throw new BuildError('recipient', 'not a BTC/BMB address');
  }
  const dust = DUST[decoded.type];
  if (dust === undefined) {
    throw new BuildError('recipient', `${decoded.type} addresses are not supported`);
  }
  return { address: Address(NETWORK).encode(decoded), script: OutScript.encode(decoded), dust };
}

export const MAX_PAYMENTS = 10;

export type Payment = { to: Recipient; amount: bigint | 'all' };

export type BuildRequest = {
  chain: Chain;
  from: PublicAddress;
  utxos: Utxo[];
  pays: Payment[];
  feeRate: number;
};

export type Built = { psbt: Uint8Array; send: bigint; change: bigint; fee: bigint };

export function checkPays(pays: Payment[]): void {
  if (pays.length === 0 || pays.length > MAX_PAYMENTS) {
    throw new BuildError('recipients', `${pays.length} recipients, allowed 1..${MAX_PAYMENTS}`);
  }
  const multi = pays.length > 1;
  pays.forEach((p, i) => {
    const at = multi ? i : undefined;
    if (p.amount === 'all') {
      if (multi) {
        throw new BuildError('recipients', 'sending everything takes a single recipient', at);
      }
    } else if (p.amount < p.to.dust) {
      throw new BuildError('dust-amount', `amount is below the ${p.to.dust} sat dust limit`, at);
    }
    if (pays.findIndex(q => q.to.address === p.to.address) !== i) {
      throw new BuildError('duplicate', 'the same recipient appears twice', at);
    }
  });
}

export function buildPsbt(req: BuildRequest): Built {
  const feeRate = Math.ceil(req.feeRate);
  if (!Number.isFinite(feeRate) || feeRate < 1 || feeRate > MAX_FEE_RATE) {
    throw new BuildError('fee-rate', `fee rate ${req.feeRate} is outside 1..${MAX_FEE_RATE}`);
  }
  const { pays } = req;
  checkPays(pays);
  const sendAll = pays[0].amount === 'all';
  if (req.utxos.length === 0) {
    throw new BuildError('no-utxos', 'no confirmed UTXOs');
  }

  const inputs = req.utxos.map(u => ({ txid: u.txid, index: u.index, nonWitnessUtxo: u.prevTx }));
  const outputs = sendAll ? [] : pays.map(p => ({ address: p.to.address, amount: p.amount as bigint }));
  let selected: ReturnType<typeof selectUTXO>;
  try {
    selected = selectUTXO(inputs, outputs, 'all', {
      changeAddress: sendAll ? pays[0].to.address : req.from.address,
      feePerByte: BigInt(feeRate),
      createTx: true,
      // Keep the order the user entered so both screens list payments the same way.
      // Change returns to the sending address, so sorting would hide nothing.
      bip69: false,
      network: NETWORK,
      proprietary: 'ignore',
    });
  } catch (e) {
    throw new BuildError('check', String((e as Error)?.message ?? e));
  }
  if (!selected || !selected.tx) {
    throw new BuildError('insufficient', 'balance does not cover the amount and fee');
  }
  if (sendAll && !selected.change) {
    throw new BuildError('insufficient', 'balance does not cover the fee');
  }

  setChainLabel(selected.tx, req.chain);
  const psbt = selected.tx.toPSBT(0);

  // Build only what the signer will accept.
  const view = readTransaction(psbt);
  if (view.blocked.length > 0 || view.from !== req.from.address) {
    throw new BuildError('check', `built PSBT is blocked: ${JSON.stringify(view.blocked)}`);
  }
  return { psbt, send: view.sendTotal, change: view.changeTotal, fee: view.fee };
}
