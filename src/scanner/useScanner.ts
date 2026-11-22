import { useRef, useEffect, useCallback } from 'react';

export type ScannerConfig = {
  terminatorKey?: number;
  minLength?: number;
  maxLength?: number;
  debounceMs?: number;
};

export function useScanner(config: ScannerConfig = {}) {
  const {
    terminatorKey = 13,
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

      if (text.includes(String.fromCharCode(terminatorKey))) {
        const lastTermPos = current.lastIndexOf(String.fromCharCode(terminatorKey));
        const barcode = current.slice(0, lastTermPos).trim();

        inputRef.current = '';

        if (barcode.length >= minLength && barcode.length <= maxLength) {
          if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
          }
          timeoutRef.current = setTimeout(() => {
            inputRef.current = '';
          }, debounceMs);
        } else {
          inputRef.current = '';
        }
      } else {
        inputRef.current = current.length > maxLength ? '' : current;

        if (inputRef.current.length > maxLength) {
          inputRef.current = '';
        }
      }
    },
    [terminatorKey, minLength, maxLength, debounceMs],
  );

  const isScanning = Boolean(inputRef.current && inputRef.current.length > 0);

  return {
    onChangeText,
    isScanning,
    reset: () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      inputRef.current = '';
    },
  };
}

export default useScanner;