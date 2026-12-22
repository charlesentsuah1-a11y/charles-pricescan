import {DatabaseZap, RefreshCw, Wifi, WifiOff} from 'lucide-react';
import type {ConnectionIssue, ConnectionMode} from '../hooks/useOnlineStatus.ts';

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

interface ConnectionModePillProps {
  mode: ConnectionMode;
  pendingCount?: number;
  lastSyncAt?: string | null;
}

export function ConnectionModePill({
  mode,
  pendingCount = 0,
  lastSyncAt,
}: ConnectionModePillProps) {
  const label =
    mode === 'online' ? 'Online' : mode === 'reconnecting' ? 'Syncing' : 'Offline';
  const colorClass =
    mode === 'online'
      ? 'bg-emerald-600/90 text-white border-emerald-300/60'
      : mode === 'reconnecting'
        ? 'bg-sky-600/90 text-white border-sky-300/60'
        : 'bg-amber-500 text-slate-950 border-amber-200';
  const Icon = mode === 'online' ? Wifi : mode === 'reconnecting' ? RefreshCw : WifiOff;
  const tooltipParts = [
    mode === 'online'
      ? 'Online Mode — connected to server'
      : mode === 'reconnecting'
        ? 'Reconnecting to online server'
        : 'Offline Mode — working with local database',
  ];
  if (pendingCount > 0) {
    tooltipParts.push(`${pendingCount} pending sync item(s)`);
  }
  if (lastSyncAt) {
    const parsed = new Date(lastSyncAt);
    if (!Number.isNaN(parsed.getTime())) {
      tooltipParts.push(`Last sync: ${parsed.toLocaleString()}`);
    }
  }
  return (
    <span
      role="status"
      title={tooltipParts.join(' · ')}
      aria-label={tooltipParts.join('. ')}
      data-testid="connection-mode-pill"
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-bold whitespace-nowrap ${colorClass}`}
    >
      <Icon
        className={`h-3 w-3 shrink-0 ${mode === 'reconnecting' ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span className="hidden sm:inline">{label}</span>
      {pendingCount > 0 && (
        <span className="ml-0.5 rounded-full bg-black/20 px-1 font-mono font-extrabold">
          {pendingCount}
        </span>
      )}
    </span>
  );
}
