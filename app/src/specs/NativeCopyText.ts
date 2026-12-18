import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// Online app only.
export interface Spec extends TurboModule {
  copy(text: string): void;
  // What was copied after this time (ms), cut short; empty when nothing was, when
  // it is no text, or when the app is not in front.
  paste(after: number): string;
}

let cached: Spec | null = null;

export function copyText(): Spec {
  if (cached === null) {
    cached = TurboModuleRegistry.getEnforcing<Spec>('CopyText');
  }
  return cached;
}
