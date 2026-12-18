import { addressesOfKey, BtcKeyError, readWifQr, wipe } from '../core/btc/key';
import { BtcBlock, BtcPsbtError, keyBlocks, readTransaction } from '../core/btc/psbt';
import { BtcSignError, signTransaction } from '../core/btc/sign';
import { EvmError, readSend } from '../core/evm/send';
import { signSend } from '../core/evm/sign';
import { sameAddress } from '../core/address';
import { KeyError, addressOfKey, readPrivateKeyQr, wipe as wipeKey } from '../core/key';
import { CollectBundle, QrPayload, evmTxHash, qrParts } from '../core/qr';
import { BundleError } from '../core/collect/bundle';
import { Refusal, explainRefusal } from '../core/collect/explain';
import { SignedBatch, SigningSession, startSigning } from '../core/collect/signSession';
import { CHAIN_ID } from '../core/chain';
import { Loaded } from '../tx';

export type { Loaded };

export type LoadResult = { ok: true; loaded: Loaded } | { ok: false; code: string };

export function load(payload: QrPayload): LoadResult {
  try {
    if (payload.kind === 'psbt') {
      return { ok: true, loaded: { kind: 'btc', psbt: payload.psbt, view: readTransaction(payload.psbt) } };
    }
    if (payload.kind === 'evm-tx') {
      return {
        ok: true,
        loaded: {
          kind: 'evm',
          from: payload.from,
          unsigned: payload.unsigned,
          view: readSend(payload.unsigned),
          request: payload.request,
        },
      };
    }
    return { ok: false, code: 'signed-qr' };
  } catch (e) {
    if (e instanceof BtcPsbtError) {
      return { ok: false, code: `btc.${e.code}` };
    }
    if (e instanceof EvmError) {
      return { ok: false, code: `evm.${e.code}` };
    }
    throw e;
  }
}

export type SignResult = { ok: true; parts: string[] } | { ok: false; code: string; blocked?: BtcBlock[] };

const HEX_KEY = /^\s*(0x)?[0-9a-fA-F]{64}\s*$/;
const WIF_KEY = /^\s*[5KLc][1-9A-HJ-NP-Za-km-z]{50,51}\s*$/;
// BIP39 words (English or Korean list), or SeedQR with 4 digits per word.
const MNEMONIC = /^\s*([a-zㄱ-ㆎ가-힣]+\s+){11,23}[a-zㄱ-ㆎ가-힣]+\s*$/;
const SEED_QR = /^\s*(\d{48}|\d{96})\s*$/;

export type KeyAddresses = { pkh: string | null; evm: string };

export type AddressesResult = { ok: true; addresses: KeyAddresses } | { ok: false; code: string };

const EVM_ADDRESS = /^\s*(0x)?[0-9a-fA-F]{40}\s*$/;

// A WIF key yields both addresses. A hex key yields only the EVM address,
// because BTC·BMB signing does not take hex keys.
export function addressesOfKeyQr(keyText: string): AddressesResult {
  if (MNEMONIC.test(keyText) || SEED_QR.test(keyText)) {
    return { ok: false, code: 'key.mnemonic' };
  }
  const hex = HEX_KEY.test(keyText) || EVM_ADDRESS.test(keyText);
  let key: Uint8Array;
  try {
    key = hex ? readPrivateKeyQr(keyText) : readWifQr(keyText);
  } catch (e) {
    if (e instanceof KeyError || e instanceof BtcKeyError) {
      return { ok: false, code: `key.${e.code}` };
    }
    throw e;
  }
  try {
    // Paper wallets in use print legacy 1… addresses, so bc1q is not offered.
    const pkh = hex ? null : addressesOfKey(key)[0].address;
    return { ok: true, addresses: { pkh, evm: addressOfKey(key) } };
  } finally {
    wipe(key);
  }
}

// Reads the key QR for the loaded transaction, signs, and wipes the key.
export function signLoaded(loaded: Loaded, keyText: string): SignResult {
  if (MNEMONIC.test(keyText) || SEED_QR.test(keyText)) {
    return { ok: false, code: 'key.mnemonic' };
  }
  if (loaded.kind === 'btc') {
    if (HEX_KEY.test(keyText)) {
      return { ok: false, code: 'key.evm-for-btc' };
    }
    let key: Uint8Array;
    try {
      key = readWifQr(keyText);
    } catch (e) {
      if (e instanceof BtcKeyError) {
        return { ok: false, code: `key.${e.code}` };
      }
      throw e;
    }
    if (keyBlocks(loaded.view, addressesOfKey(key)).length > 0) {
      wipe(key);
      return { ok: false, code: 'key.not-this-key' };
    }
    try {
      return { ok: true, parts: qrParts({ kind: 'psbt', psbt: signTransaction(loaded.psbt, key) }) };
    } catch (e) {
      if (e instanceof BtcSignError) {
        return { ok: false, code: `btc.${e.code}`, blocked: e.blocked };
      }
      throw e;
    }
  }

  // A WIF key is accepted too: Show public address gives its EVM address.
  let key: Uint8Array;
  try {
    key = WIF_KEY.test(keyText) ? readWifQr(keyText) : readPrivateKeyQr(keyText);
  } catch (e) {
    if (e instanceof KeyError || e instanceof BtcKeyError) {
      return { ok: false, code: `key.${e.code}` };
    }
    throw e;
  }
  if (!sameAddress(addressOfKey(key), loaded.from)) {
    wipeKey(key);
    return { ok: false, code: 'key.not-this-key' };
  }
  try {
    const { signature } = signSend(loaded.unsigned, key);
    if (loaded.request) {
      return {
        ok: true,
        parts: qrParts({ kind: 'eth-sig', requestId: loaded.request.id, chainId: CHAIN_ID, signature }),
      };
    }
    return {
      ok: true,
      parts: qrParts({ kind: 'evm-sig', txHash: evmTxHash(loaded.unsigned), signature }),
    };
  } catch (e) {
    if (e instanceof EvmError) {
      return { ok: false, code: `evm.${e.code}` };
    }
    throw e;
  }
}

// MOVN collection: a batch QR opens a signing session that
// takes several keys; a batch outside the allow table opens nothing.
export type CollectLoad = { ok: true; session: SigningSession } | { ok: false; refusal: Refusal };

export function loadCollect(bundle: CollectBundle): CollectLoad {
  try {
    return { ok: true, session: startSigning(bundle) };
  } catch (e) {
    if (e instanceof BundleError) {
      return { ok: false, refusal: explainRefusal(bundle, e) };
    }
    throw e;
  }
}

// One key QR read into the session. The text is read into key bytes here and
// goes no further; the session wipes the bytes.
export type CollectKeyStep =
  | { kind: 'more'; address: string }
  // Every key is in; finishKeys gives the result.
  | { kind: 'last' }
  // left: the numbers, from 1, of the wallets left unsigned.
  | { kind: 'done'; parts: string[]; count: number; left: number[] }
  | { kind: 'refused'; code: string; address?: string }
  | { kind: 'ended'; code: string };

export function readCollectKey(session: SigningSession, keyText: string): CollectKeyStep {
  if (session.ended()) {
    return { kind: 'ended', code: 'collect.key.ended' };
  }
  if (MNEMONIC.test(keyText) || SEED_QR.test(keyText)) {
    return { kind: 'refused', code: 'key.mnemonic' };
  }
  let key: Uint8Array;
  try {
    key = WIF_KEY.test(keyText) ? readWifQr(keyText) : readPrivateKeyQr(keyText);
  } catch (e) {
    if (e instanceof KeyError || e instanceof BtcKeyError) {
      return { kind: 'refused', code: `key.${e.code}` };
    }
    throw e;
  }
  const r = session.addKey(key);
  if (!r.ok) {
    if (r.code === 'ended' || r.code === 'failed') {
      return { kind: 'ended', code: `collect.key.${r.code}` };
    }
    if (r.code === 'already') {
      return { kind: 'refused', code: 'collect.key.already', address: r.address };
    }
    return { kind: 'refused', code: r.code === 'bad-key' ? 'key.range' : `collect.key.${r.code}` };
  }
  return session.needs().some(n => !n.done) ? { kind: 'more', address: r.address } : { kind: 'last' };
}

// Apart from the last key because it checks every signature again, which takes
// seconds on an old phone: the screen says so first.
export function finishKeys(session: SigningSession): CollectKeyStep {
  const signed = session.result();
  return signed ? doneStep(signed, []) : { kind: 'ended', code: 'collect.key.failed' };
}

function doneStep(signed: SignedBatch, left: number[]): CollectKeyStep {
  return {
    kind: 'done',
    parts: qrParts({ kind: 'evm-sigs', ...signed }),
    count: signed.signatures.filter(s => s !== null).length,
    left,
  };
}

// The user goes on without the wallets the question named. null: they are not
// the ones still unread, and nothing changed.
export function finishWithout(session: SigningSession, wallets: string[]): CollectKeyStep | null {
  const signed = session.resultWithout(wallets);
  if (signed) {
    const left = session.view.wallets.flatMap((w, i) => (wallets.some(a => sameAddress(a, w)) ? [i + 1] : []));
    return doneStep(signed, left);
  }
  return session.ended() ? { kind: 'ended', code: 'collect.key.failed' } : null;
}
