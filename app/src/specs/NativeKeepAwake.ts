import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  // Keeps the screen on while the app is in front.
  set(on: boolean): void;
}

let cached: Spec | null = null;

export function keepAwake(): Spec {
  if (cached === null) {
    cached = TurboModuleRegistry.getEnforcing<Spec>('KeepAwake');
  }
  return cached;
}
