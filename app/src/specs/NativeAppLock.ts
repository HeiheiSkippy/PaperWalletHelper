import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  isDeviceSecure(): boolean;
  openSecuritySettings(): void;
  unlock(title: string): Promise<void>;
}

let cached: Spec | null = null;

export function appLock(): Spec {
  if (cached === null) {
    cached = TurboModuleRegistry.getEnforcing<Spec>('AppLock');
  }
  return cached;
}
