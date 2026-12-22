import { useState, useCallback } from 'react';
import { AppShell } from './components/AppShell';
import { AssistantSidebar } from './components/AssistantSidebar';
import { useAppStore } from './store/useAppStore';
import type { PrefillJournalPlan, RouteId } from './types';
import { DashboardPage } from './pages/DashboardPage';
import { MarketAnalysisPage } from './pages/MarketAnalysisPage';
import { AnalysisHistoryPage } from './pages/AnalysisHistoryPage';
import { TradingJournalPage } from './pages/TradingJournalPage';
import { PerformanceAnalyticsPage } from './pages/PerformanceAnalyticsPage';
import { KnowledgeBasePage } from './pages/KnowledgeBasePage';
import { SettingsPage } from './pages/SettingsPage';

export default function App() {
  const {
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
  } = useAppStore();

  const [activeRoute, setActiveRoute] = useState<RouteId>('dashboard');
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [prefillPlan, setPrefillPlan] = useState<PrefillJournalPlan | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [refreshCounts, setRefreshCounts] = useState<Record<string, number>>({});

  const handleDataMutated = useCallback((domains: string[]) => {
    setRefreshCounts((prev) => {
      const next = { ...prev };
      for (const d of domains) {
        next[d] = (next[d] ?? 0) + 1;
      }
      return next;
    });
  }, []);

  const handleOpenAnalysis = useCallback((analysisId: string) => {
    setSelectedAnalysisId(analysisId);
    setActiveRoute('analysis-history');
  }, []);

  const handleOpenTrade = useCallback((tradeId: string) => {
    setSelectedTradeId(tradeId);
    setActiveRoute('trading-journal');
  }, []);

  const handleLogExecutionFromPlan = useCallback((plan: PrefillJournalPlan) => {
    setPrefillPlan(plan);
    setSelectedTradeId(null);
    setActiveRoute('trading-journal');
  }, []);

  const activeInstrumentLabel =
    instruments.length > 0
      ? instruments
          .slice(0, 2)
          .map((i) => i.instrument_id)
          .join(' / ')
      : settings.defaultInstrument;

  return (
    <AppShell
      activeRoute={activeRoute}
      onNavigate={(route) => {
        if (route !== 'trading-journal') setPrefillPlan(null);
        setActiveRoute(route);
      }}
      isDark={theme === 'dark'}
      onToggleTheme={toggleTheme}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebarCollapse={toggleSidebarCollapse}
      workspaceName={settings.workspaceName}
      activeInstrumentLabel={activeInstrumentLabel}
      timezone={settings.defaultTimezone}
      assistantOpen={assistantOpen}
      onToggleAssistant={() => setAssistantOpen((v) => !v)}
      rightPanel={
        <AssistantSidebar
          open={assistantOpen}
          onClose={() => setAssistantOpen(false)}
          activeRoute={activeRoute}
          geminiConfigured={integrations?.geminiConfigured ?? false}
          onNavigate={(route) => {
            if (route !== 'trading-journal') setPrefillPlan(null);
            setActiveRoute(route);
          }}
          onDataMutated={handleDataMutated}
        />
      }
    >
      {bootstrapError && (
        <div className="mx-gutter-lg mt-gutter-md px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm flex items-center justify-between gap-gutter-md">
          <span>Backend connection issue: {bootstrapError}</span>
          <button
            type="button"
            onClick={refreshBootstrap}
            className="px-gutter-sm py-gutter-xs rounded border border-current font-label text-label-sm whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {activeRoute === 'dashboard' && (
        <DashboardPage
          key={`dashboard-${refreshCounts.dashboard ?? 0}`}
          isDark={theme === 'dark'}
          onNavigate={setActiveRoute}
          onOpenAnalysis={handleOpenAnalysis}
          onOpenTrade={handleOpenTrade}
        />
      )}

      {activeRoute === 'market-analysis' && (
        <MarketAnalysisPage
          key={`analysis-${refreshCounts['economic-events'] ?? 0}`}
          instruments={instruments}
          defaultInstrument={settings.defaultInstrument}
          defaultTimezone={settings.defaultTimezone}
          geminiConfigured={integrations?.geminiConfigured ?? false}
          onOpenAnalysis={handleOpenAnalysis}
          onLogExecution={handleLogExecutionFromPlan}
          onNavigateSettings={() => setActiveRoute('settings')}
        />
      )}

      {activeRoute === 'analysis-history' && (
        <AnalysisHistoryPage
          key={`history-${refreshCounts.analysis ?? 0}`}
          instruments={instruments}
          selectedAnalysisId={selectedAnalysisId}
          onSelectAnalysis={setSelectedAnalysisId}
          onLogExecution={handleLogExecutionFromPlan}
          onStartNewAnalysis={() => setActiveRoute('market-analysis')}
        />
      )}

      {activeRoute === 'trading-journal' && (
        <TradingJournalPage
          key={`journal-${refreshCounts.journal ?? 0}`}
          instruments={instruments}
          defaultInstrument={settings.defaultInstrument}
          selectedTradeId={selectedTradeId}
          onSelectTrade={setSelectedTradeId}
          prefillPlan={prefillPlan}
          onClearPrefill={() => setPrefillPlan(null)}
          onOpenAnalysis={handleOpenAnalysis}
        />
      )}

      {activeRoute === 'performance' && (
        <PerformanceAnalyticsPage
          key={`perf-${refreshCounts.performance ?? 0}`}
          isDark={theme === 'dark'}
          onNavigate={setActiveRoute}
        />
      )}

      {activeRoute === 'knowledge-base' && (
        <KnowledgeBasePage
          key={`kb-${refreshCounts.knowledge ?? 0}`}
          geminiConfigured={integrations?.geminiConfigured ?? false}
          onNavigateSettings={() => setActiveRoute('settings')}
        />
      )}

      {activeRoute === 'settings' && (
        <SettingsPage
          instruments={instruments}
          theme={theme}
          onSetTheme={setTheme}
          onSettingsUpdated={refreshBootstrap}
        />
      )}
    </AppShell>
  );
}
