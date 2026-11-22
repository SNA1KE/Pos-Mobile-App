import { useRef, useEffect, useCallback } from 'react';

/**
 * Barcode scanner hook for keyboard-wedge scanners.
 * 
 * Scanners send barcode characters followed by a terminator (default: Enter).
 * This hook captures the input, waits for the terminator, then provides the
 * decoded barcode string to the caller.
 * 
 * The caller (TerminalScreen) is responsible for:
 * - Passing onBarcodeDetected callback
 * - Searching the catalog when a barcode is detected
 * - Adding the found product to cart
 */

export type ScannerConfig = {
  /** Terminator key code that signals end of barcode. Default: 13 (Enter). */
  terminatorKey?: number;
  /** Minimum barcode length in characters. */
  minLength?: number;
  /** Maximum barcode length in characters. */
  maxLength?: number;
  /** Debounce wait after terminator before firing callback (ms). */
  debounceMs?: number;
  /** Whether to auto-search catalog when barcode is detected. */
  autoSearch?: boolean;
  /** Whether to auto-add found variant to cart. */
  autoAddToCart?: boolean;
};

/**
 * Returns functions to connect to a TextInput's onChangeText,
 * plus the current scanning state and handlers.
 */
export function useScannerMobile(
  config: ScannerConfig = {},
  onBarcodeDetected?: (barcode: string) => void
) {
  const {
    terminatorKey = 13, // Enter key
    minLength = 1,
    maxLength = 64,
    debounceMs = 200,
  } = config;

  const inputRef = useRef<string>('');
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const onChangeText = useCallback(
    (text: string) => {
      const current = inputRef.current + text;

      // Check if this input contains a terminator
      if (text.includes(String.fromCharCode(terminatorKey))) {
        // Find the last terminator position
        const lastTermPos = current.lastIndexOf(String.fromCharCode(terminatorKey));
        const barcode = current.slice(0, lastTermPos).trim();

        // Clear the input buffer
        inputRef.current = '';

        // Validate barcode length
        if (barcode.length >= minLength && barcode.length <= maxLength) {
          // Store the barcode and call the callback
          if (onBarcodeDetected) {
            // Debounce before calling callback
            if (timeoutRef.current) {
              clearTimeout(timeoutRef.current);
            }
            timeoutRef.current = setTimeout(() => {
              inputRef.current = '';
              onBarcodeDetected(barcode);
            }, debounceMs);
          } else {
            // No callback - just keep the barcode in buffer briefly
            inputRef.current = barcode;
          }
        } else {
          inputRef.current = '';
        }
      } else {
        // No terminator yet - accumulate input
        const newLength = inputRef.current.length + text.length;
        inputRef.current = newLength > maxLength ? '' : current;

        // If we've accumulated too much without a terminator, reset
        if (inputRef.current.length > maxLength) {
          inputRef.current = '';
        }
      }
    },
    [terminatorKey, minLength, maxLength, debounceMs, onBarcodeDetected],
  );

  const isScanning = Boolean(inputRef.current && inputRef.current.length > 0);

  const reset = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
    inputRef.current = '';
  }, []);

  return {
    onChangeText,
    isScanning,
    reset,
  };
}

export default useScannerMobile;