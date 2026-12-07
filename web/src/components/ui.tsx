import type { ReactNode } from 'react';

export function Card({
  title,
  action,
  children,
  dimmed = false,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  dimmed?: boolean;
}) {
  return (
    <section
      className={`rounded-lg border border-line bg-surface p-4 transition-opacity ${dimmed ? 'opacity-50' : ''}`}
      aria-busy={dimmed}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const BANNER = {
  warning: { icon: '⚠', label: 'Warning', bar: 'border-l-warning' },
  error: { icon: '✕', label: 'Error', bar: 'border-l-critical' },
  info: { icon: 'ℹ', label: 'Note', bar: 'border-l-accent' },
} as const;

/** A status message: icon and label carry the meaning, the coloured bar only reinforces it. */
export function Banner({ tone, children }: { tone: keyof typeof BANNER; children: ReactNode }) {
  const { icon, label, bar } = BANNER[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-md border border-l-4 border-line ${bar} bg-surface px-3 py-2 text-sm`}
    >
      <span aria-hidden="true" className="mr-2">
        {icon}
      </span>
      <span className="font-semibold">{label}: </span>
      {children}
    </div>
  );
}

export function Button({
  children,
  onClick,
  disabled = false,
  variant = 'secondary',
  pressed,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary';
  pressed?: boolean;
}) {
  const style =
    variant === 'primary'
      ? 'bg-accent text-white border-transparent'
      : pressed === true
        ? 'bg-ink text-surface border-transparent'
        : 'bg-surface text-ink border-line hover:bg-page';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      className={`rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${style}`}
    >
      {children}
    </button>
  );
}
