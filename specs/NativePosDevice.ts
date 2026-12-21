import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/** Android-only helpers: raw printer output and PIN hashing, both off the UI thread. */
export interface Spec extends TurboModule {
  /** Sends raw bytes (0-255) to a network receipt printer, usually port 9100. */
  sendToPrinter(host: string, port: number, bytes: number[]): Promise<void>;
  /** PBKDF2-HMAC-SHA256, returned as lowercase hex. */
  pbkdf2Sha256(secret: string, saltHex: string, iterations: number, keyBytes: number): Promise<string>;
}

export default TurboModuleRegistry.get<Spec>('NativePosDevice');
