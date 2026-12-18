export const MAX_ALLOWANCE = BigInt('0x' + 'f'.repeat(64));
export const GWEI = 1_000_000_000n;
export const MAX_GAS_PRICE = 3n * GWEI;
export const TOKEN_GAS_LIMIT = 100_000n;
export const MIN_TOKEN_GAS_LIMIT = 70_000n;
export const TOPUP_GAS_LIMIT = 21_000n;
// 0.00005 BNB: what a top-up fills a wallet to, unless one call costs more.
export const TOPUP_FILL = 50_000_000_000_000n;
// 0.0003 BNB, the signer's cap on one top-up: one token call at the highest
// gas price it accepts.
export const TOPUP_TARGET = 300_000_000_000_000n;
export const SET_SIZE = 10;
