import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../lib/api';
import type { AppSettingsRecord, Instrument, SettingsResponse } from '../types';

const THEME_KEY = 'ict_ui_theme_v2';
const SIDEBAR_KEY = 'ict_ui_sidebar_v2';

const FALLBACK_SETTINGS: AppSettingsRecord = {
  workspaceName: 'ICT Research Desk',
  defaultInstrument: 'NQ',
  defaultTimezone: 'America/New_York',
  analysisModel: 'gemini-helium',
  learningModel: 'gemini-helium',
  monthlyBudgetUsd: 25,
  budgetWarningPct: 80,
  customPricing: {},
};

export function useAppStore() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage errors
    }
    return 'dark';
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [settings, setSettings] = useState<AppSettingsRecord>(FALLBACK_SETTINGS);
  const [integrations, setIntegrations] = useState<SettingsResponse['integrations'] | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(sidebarCollapsed));
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  const refreshBootstrap = useCallback(async () => {
    setBootstrapError(null);
    try {
      const [instRes, settRes] = await Promise.all([
        apiFetch<Instrument[]>('/api/instruments'),
        apiFetch<SettingsResponse>('/api/settings'),
      ]);
      setInstruments(instRes);
      setSettings(settRes.settings);
      setIntegrations(settRes.integrations);
    } catch (err) {
      setBootstrapError(err instanceof Error ? err.message : 'Failed to connect to backend API.');
    }
  }, []);

  useEffect(() => {
    refreshBootstrap();
  }, [refreshBootstrap]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const toggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, []);

  return {
    theme,
    setTheme,
    toggleTheme,
    sidebarCollapsed,
    toggleSidebarCollapse,
    instruments,
    settings,
    integrations,
    bootstrapError,
    refreshBootstrap,
  };
}
