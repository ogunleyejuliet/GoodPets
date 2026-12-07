'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';

export type ToastVariant = 'success' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

export interface ShowToastOptions {
  variant?: ToastVariant;
  durationMs?: number;
  action?: ToastAction;
}

interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
  durationMs: number;
  action?: ToastAction;
}

interface ToastContextValue {
  showToast: (message: string, options?: ShowToastOptions) => string;
  dismissToast: (id: string) => void;
}

const DEFAULT_DURATION_MS = 4500;
const ACTION_DURATION_MS = 7000;
const MAX_VISIBLE_TOASTS = 3;

const ToastContext = createContext<ToastContextValue>({
  showToast: () => '',
  dismissToast: () => {},
});

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

function SnackbarItem({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef<number>(Date.now());
  const remainingRef = useRef<number>(toast.durationMs);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    clearTimer();
    if (remainingRef.current <= 0) {
      onDismiss(toast.id);
      return;
    }
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      onDismiss(toast.id);
    }, remainingRef.current);
  }, [clearTimer, onDismiss, toast.id]);

  const pauseTimer = useCallback(() => {
    if (timerRef.current !== null) {
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
      clearTimer();
    }
  }, [clearTimer]);

  useEffect(() => {
    startTimer();
    return () => clearTimer();
  }, [startTimer, clearTimer]);

  const badgeClass =
    toast.variant === 'warning'
      ? 'bg-warning-container text-on-warning-container'
      : toast.variant === 'info'
      ? 'bg-primary-container text-on-primary-container'
      : 'bg-success-container text-on-success-container';

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={pauseTimer}
      onMouseLeave={startTimer}
      onFocus={pauseTimer}
      onBlur={startTimer}
      className="pointer-events-auto rounded-2xl bg-inverse-surface text-inverse-on-surface shadow-medium px-4 py-3.5 flex items-start gap-3 transition-all"
    >
      <span
        className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold ${badgeClass}`}
        aria-hidden="true"
      >
        {toast.variant === 'warning' ? '!' : toast.variant === 'info' ? 'i' : '✓'}
      </span>

      <div className="flex-1 min-w-0 space-y-1.5">
        <p className="text-xs sm:text-sm font-medium leading-relaxed text-inverse-on-surface">
          {toast.message}
        </p>

        {toast.action && (
          <div>
            {toast.action.href ? (
              <Link
                href={toast.action.href}
                onClick={() => onDismiss(toast.id)}
                className="inline-flex items-center text-xs font-bold text-inverse-primary hover:underline"
              >
                {toast.action.label}
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const handler = toast.action?.onClick;
                  onDismiss(toast.id);
                  if (handler) handler();
                }}
                className="inline-flex items-center text-xs font-bold text-inverse-primary hover:underline cursor-pointer"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="w-6 h-6 rounded-full inline-flex items-center justify-center text-inverse-on-surface opacity-75 hover:opacity-100 shrink-0 cursor-pointer text-sm leading-none"
      >
        ×
      </button>
    </div>
  );
}

export default function ToastProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, options: ShowToastOptions = {}): string => {
      const trimmed = message.trim();
      if (!trimmed) return '';

      seqRef.current += 1;
      const id = `toast_${Date.now()}_${seqRef.current}`;
      const durationMs =
        options.durationMs ??
        (options.action ? ACTION_DURATION_MS : DEFAULT_DURATION_MS);

      const nextToast: ToastItem = {
        id,
        message: trimmed,
        variant: options.variant ?? 'success',
        durationMs,
        action: options.action,
      };

      setToasts((prev) => [...prev.slice(-(MAX_VISIBLE_TOASTS - 1)), nextToast]);
      return id;
    },
    []
  );

  return (
    <ToastContext.Provider value={{ showToast, dismissToast }}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-label="Notifications"
          className="fixed bottom-5 inset-x-4 sm:inset-x-auto sm:right-6 sm:bottom-6 z-50 flex flex-col gap-2.5 sm:w-full sm:max-w-md pointer-events-none"
        >
          {toasts.map((toast) => (
            <SnackbarItem key={toast.id} toast={toast} onDismiss={dismissToast} />
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
