import { sameAddress } from '../core/address';
import type { BundleView } from '../core/collect/bundle';
import type { Refusal } from '../core/collect/explain';
import type { KeyNeed, SigningSession } from '../core/collect/signSession';
import type { CollectBundle, CollectWork } from '../core/qr';
import { CollectKeyStep, finishKeys, finishWithout, loadCollect, readCollectKey } from './flow';

// Right after a key is taken the camera still sees it; only that key shown
// again after this is told it was already read.
export const ALREADY_QUIET_MS = 2000;

export type HolderKey =
  | { kind: 'ignore' }
  | { kind: 'more' }
  | { kind: 'last' }
  | { kind: 'keep' }
  | { kind: 'say'; code: string }
  | { kind: 'ended'; code: string }
  // wallets: how many were signed for; left: the numbers of those left out.
  | { kind: 'done'; parts: string[]; work: CollectWork; wallets: number; left: number[] };

// The signer app's one signing session and every way it ends. A generation
// number ties each screen event to the session it was made for: an event
// from before a drop, or before [Sign], changes nothing.
export class CollectHolder {
  private session: SigningSession | null = null;
  private gen = 0;
  private reading = false;
  private last: { address: string; at: number } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  generation(): number {
    return this.gen;
  }

  active(): boolean {
    return this.session !== null;
  }

  needs(): KeyNeed[] {
    return this.session?.needs() ?? [];
  }

  drop(): void {
    this.session?.discard();
    this.session = null;
    this.reading = false;
    this.last = null;
    this.gen++;
  }

  open(bundle: CollectBundle): { ok: true; gen: number; view: BundleView } | { ok: false; refusal: Refusal } {
    this.drop();
    const opened = loadCollect(bundle);
    if (!opened.ok) {
      return opened;
    }
    this.session = opened.session;
    return { ok: true, gen: this.gen, view: opened.session.view };
  }

  startKeys(gen: number): boolean {
    if (gen !== this.gen || this.session === null) {
      return false;
    }
    this.reading = true;
    return true;
  }

  // While a question is open no key is taken.
  pause(): void {
    this.reading = false;
  }

  resume(gen: number): void {
    if (gen === this.gen && this.session !== null) {
      this.reading = true;
    }
  }

  key(gen: number, text: string): HolderKey {
    const s = this.session;
    if (gen !== this.gen || !this.reading || s === null) {
      return { kind: 'ignore' };
    }
    let step;
    try {
      step = readCollectKey(s, text);
    } catch {
      this.drop();
      return { kind: 'ended', code: 'collect.key.failed' };
    }
    switch (step.kind) {
      case 'done':
        return this.done(s, step);
      case 'last':
        this.reading = false;
        return { kind: 'last' };
      case 'more':
        this.last = { address: step.address, at: this.now() };
        return { kind: 'more' };
      case 'ended':
        this.drop();
        return { kind: 'ended', code: step.code };
      case 'refused':
        if (
          step.code === 'collect.key.already' &&
          this.last !== null &&
          step.address !== undefined &&
          sameAddress(this.last.address, step.address) &&
          this.now() - this.last.at < ALREADY_QUIET_MS
        ) {
          return { kind: 'keep' };
        }
        return { kind: 'say', code: step.code };
    }
  }

  private done(s: SigningSession, step: Extract<CollectKeyStep, { kind: 'done' }>): HolderKey {
    const { work, wallets } = s.view;
    this.session = null;
    this.drop();
    return { kind: 'done', parts: step.parts, work, wallets: wallets.length - step.left.length, left: step.left };
  }

  // After 'last'; with a key still missing nothing changes.
  finish(gen: number): HolderKey {
    const s = this.session;
    if (gen !== this.gen || s === null || s.needs().some(n => !n.done)) {
      return { kind: 'ignore' };
    }
    try {
      const step = finishKeys(s);
      if (step.kind === 'done') {
        return this.done(s, step);
      }
    } catch {
      // Ends below like any other failure.
    }
    this.drop();
    return { kind: 'ended', code: 'collect.key.failed' };
  }

  leavable(): string[] {
    return this.session?.leavable() ?? [];
  }

  // wallets: what the question showed.
  finishWithout(gen: number, wallets: string[]): HolderKey {
    const s = this.session;
    if (gen !== this.gen || s === null) {
      return { kind: 'ignore' };
    }
    let step;
    try {
      step = finishWithout(s, wallets);
    } catch {
      step = { kind: 'ended' as const, code: 'collect.key.failed' };
    }
    if (step === null) {
      return { kind: 'ignore' };
    }
    if (step.kind === 'done') {
      return this.done(s, step);
    }
    this.drop();
    return { kind: 'ended', code: 'collect.key.failed' };
  }
}

// The transaction QR scan: each opening gets its own number, and only events
// of the open scan with that number are taken.
export class ScanGate {
  private gen = 0;
  private isOpen = false;

  open(): number {
    this.gen++;
    this.isOpen = true;
    return this.gen;
  }

  close(): void {
    this.gen++;
    this.isOpen = false;
  }

  takes(gen: number): boolean {
    return this.isOpen && gen === this.gen;
  }
}
