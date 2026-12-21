import {DatabaseZap, WifiOff} from 'lucide-react';
import type {ConnectionIssue} from '../hooks/useOnlineStatus.ts';

interface ConnectionLostBadgeProps {
  issue: ConnectionIssue;
  variant?: 'banner' | 'inline';
  testId?: string;
}

export function ConnectionLostBadge({
  issue,
  variant = 'banner',
  testId,
}: ConnectionLostBadgeProps) {
  if (issue === 'none') {
    return null;
  }

  const isDatabase = issue === 'database';
  const Icon = isDatabase ? DatabaseZap : WifiOff;
  const label = isDatabase ? 'DB' : 'Net';
  const fullLabel = isDatabase ? 'Source database connection lost' : 'Internet connection lost';

  if (variant === 'inline') {
    return (
      <span
        role="status"
        aria-label={fullLabel}
        title={fullLabel}
        data-testid={testId}
        className={`inline-flex shrink-0 items-center gap-1 font-bold ${
          isDatabase ? 'text-rose-700' : 'text-[#B45309]'
        }`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-label={fullLabel}
      title={fullLabel}
      data-testid={testId}
      className={`flex shrink-0 items-center justify-center gap-1.5 border-b px-3 py-1 text-xs font-bold ${
        isDatabase
          ? 'border-rose-300 bg-rose-50 text-rose-800'
          : 'border-amber-300 bg-amber-50 text-amber-900'
      }`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
