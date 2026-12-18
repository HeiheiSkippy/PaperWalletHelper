import { normalizeAddress } from '../address';

// 5.4: BscScan's token approval checker for one address. Built only from a
// well-formed 20-byte address; the app never opens it on its own.
export function approvalCheckerUrl(address: string): string | null {
  const a = normalizeAddress(address.trim());
  return a ? `https://bscscan.com/tokenapprovalchecker?search=${a}` : null;
}
