import type { SetupDecision } from '../types';

interface StatusBadgeProps {
  status: SetupDecision | string | null | undefined;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const normalized = (status || '').toUpperCase().replace(/\s+/g, '_');

  if (normalized === 'VALID_SETUP' || normalized === 'PASS') {
    return (
      <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-sm bg-light-bullish-container dark:bg-dark-bullish-container text-light-on-bullish-container dark:text-dark-on-bullish-container font-label text-label-sm whitespace-nowrap shrink-0">
        VALID SETUP
      </span>
    );
  }
  if (normalized === 'INSUFFICIENT_DATA') {
    return (
      <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-sm bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container font-label text-label-sm whitespace-nowrap shrink-0">
        INSUFFICIENT DATA
      </span>
    );
  }
  if (normalized === 'NO_TRADE') {
    return (
      <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm whitespace-nowrap shrink-0">
        NO TRADE
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm whitespace-nowrap shrink-0">
      {normalized || 'PENDING'}
    </span>
  );
}
