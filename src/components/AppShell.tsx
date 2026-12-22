import { useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  CandlestickChart,
  History,
  BookMarked,
  TrendingUp,
  BookOpen,
  Settings,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Menu,
  X,
  Sparkles,
} from 'lucide-react';
import type { RouteId } from '../types';

interface NavItem {
  id: RouteId;
  label: string;
  pageTitle: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', pageTitle: 'Dashboard', icon: LayoutDashboard },
  {
    id: 'market-analysis',
    label: 'Market Analysis',
    pageTitle: 'Market Analysis Workspace',
    icon: CandlestickChart,
  },
  { id: 'analysis-history', label: 'Analysis History', pageTitle: 'Analysis History', icon: History },
  { id: 'trading-journal', label: 'Trading Journal', pageTitle: 'Trading Journal', icon: BookMarked },
  { id: 'performance', label: 'Performance', pageTitle: 'Performance Analytics', icon: TrendingUp },
  {
    id: 'knowledge-base',
    label: 'ICT Knowledge Base',
    pageTitle: 'ICT Knowledge Base',
    icon: BookOpen,
  },
  { id: 'settings', label: 'Settings', pageTitle: 'Settings', icon: Settings },
];

interface AppShellProps {
  activeRoute: RouteId;
  onNavigate: (route: RouteId) => void;
  isDark: boolean;
  onToggleTheme: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebarCollapse: () => void;
  workspaceName: string;
  activeInstrumentLabel: string;
  timezone: string;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
  rightPanel?: ReactNode;
  children: ReactNode;
}

export function AppShell({
  activeRoute,
  onNavigate,
  isDark,
  onToggleTheme,
  sidebarCollapsed,
  onToggleSidebarCollapse,
  workspaceName,
  activeInstrumentLabel,
  timezone,
  assistantOpen,
  onToggleAssistant,
  rightPanel,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeRoute) ?? NAV_ITEMS[0];
  const initials = workspaceName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || 'IR';

  const handleSelectRoute = (route: RouteId) => {
    onNavigate(route);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-light-background dark:bg-dark-background text-light-on-background dark:text-dark-on-background font-body antialiased">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-light-background/80 dark:bg-dark-background/80 backdrop-blur-[1px] lg:hidden"
          aria-hidden="true"
        />
      )}

      {/* Shared Left Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen shrink-0 flex flex-col justify-between border-r border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low transition-[transform,width] duration-200 ease-out ${
          sidebarCollapsed ? 'lg:w-16 w-64' : 'w-64'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        <div className="flex flex-col min-h-0">
          {/* Brand Header */}
          <div className="h-[56px] px-gutter-md flex items-center justify-between border-b border-light-outline-variant dark:border-dark-outline-variant shrink-0">
            <button
              type="button"
              onClick={() => handleSelectRoute('dashboard')}
              className="flex items-center gap-gutter-sm overflow-hidden text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline rounded-sm"
            >
              <span className="w-7 h-7 shrink-0 rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex items-center justify-center font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface">
                ICT
              </span>
              {!sidebarCollapsed && (
                <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface whitespace-nowrap">
                  ICT Intelligence
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation"
              className="lg:hidden p-gutter-xs rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="Primary" className="p-gutter-sm flex flex-col gap-gutter-xs overflow-y-auto">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeRoute;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectRoute(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  title={item.label}
                  className={`flex items-center gap-gutter-md px-gutter-md py-gutter-sm rounded font-label text-label-lg transition-colors duration-120 ease-out whitespace-nowrap w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline ${
                    sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''
                  } ${
                    isActive
                      ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                      : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className={sidebarCollapsed ? 'lg:hidden' : ''}>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant flex flex-col gap-gutter-xs shrink-0">
          <div
            className={`flex items-center gap-gutter-sm px-gutter-sm py-gutter-sm ${
              sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''
            }`}
          >
            <div className="w-8 h-8 shrink-0 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex items-center justify-center font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
              {initials}
            </div>
            <div className={`flex flex-col overflow-hidden ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface truncate">
                {workspaceName}
              </span>
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                PostgreSQL Workspace
              </span>
            </div>
          </div>
          <div
            className={`flex items-center gap-gutter-xs px-gutter-xs ${
              sidebarCollapsed ? 'lg:flex-col lg:px-0' : 'justify-between'
            }`}
          >
            <button
              type="button"
              onClick={onToggleTheme}
              title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className={`flex items-center gap-gutter-sm px-gutter-sm py-gutter-xs rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface font-label text-label-md whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline ${
                sidebarCollapsed ? 'lg:justify-center lg:px-1.5' : ''
              }`}
            >
              {isDark ? (
                <Sun className="w-[17px] h-[17px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Moon className="w-[17px] h-[17px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Theme</span>
            </button>
            <button
              type="button"
              onClick={onToggleSidebarCollapse}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:inline-flex items-center justify-center p-gutter-xs rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-[17px] h-[17px]" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-[17px] h-[17px]" strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="sticky top-0 z-20 min-h-[56px] px-gutter-lg border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex items-center justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-md min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface shrink-0"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <h1 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface truncate">
              {currentNav.pageTitle}
            </h1>
          </div>

          <div className="flex items-center gap-gutter-md shrink-0">
            <div className="hidden md:flex items-center gap-gutter-sm px-gutter-sm py-gutter-xs rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low whitespace-nowrap">
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                {timezone}
              </span>
              <span className="text-light-outline-variant dark:text-dark-outline-variant" aria-hidden="true">
                |
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {activeInstrumentLabel}
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex items-center justify-center w-8 h-8 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline"
            >
              {isDark ? (
                <Sun className="w-[17px] h-[17px]" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Moon className="w-[17px] h-[17px]" strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleAssistant}
              aria-pressed={assistantOpen}
              aria-label="Toggle workspace assistant"
              title="Workspace Assistant"
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded border transition-colors duration-120 shrink-0 font-label text-label-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline ${
                assistantOpen
                  ? 'border-light-primary dark:border-dark-primary bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                  : 'border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
              }`}
            >
              <Sparkles className="w-[15px] h-[15px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Assistant</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectRoute('market-analysis')}
              className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg transition-opacity duration-120 hover:opacity-90 whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-light-outline dark:focus-visible:ring-dark-outline"
            >
              <Plus className="w-[17px] h-[17px] shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="hidden sm:inline">New Analysis</span>
            </button>
          </div>
        </header>

        {/* Main Content Slot */}
        <div className="flex-1 flex flex-col min-w-0">{children}</div>
      </div>

      {/* Right Sidebar Assistant Slot */}
      {rightPanel}
    </div>
  );
}
