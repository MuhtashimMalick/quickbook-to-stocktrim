import { NavLink, Outlet, useLocation } from "react-router";
import { Brand } from "../components/Brand";
import { LiveRegion } from "../components/LiveRegion";
import { RouteErrorBoundary } from "../components/RouteErrorBoundary";
import { SessionEndNotice } from "../features/auth/SessionEndNotice";
import { SUPPORT_CONTACT } from "../lib/app";
import { StatusPills } from "./EnvironmentBar";
import { UserMenu } from "./UserMenu";

export const NAV = [
  { to: "/", label: "Overview", end: true },
  { to: "/purchase-orders", label: "Purchase orders", end: false },
  { to: "/runs", label: "History", end: false },
  { to: "/entries", label: "Issues", end: false },
  { to: "/settings", label: "Settings", end: false },
] as const;

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex h-control items-center rounded-sm px-3 font-medium motion-safe:transition-colors ${isActive ? "bg-subtle text-ink" : "text-ink-muted hover:bg-subtle hover:text-ink"}`;

export function AppShell() {
  const { pathname } = useLocation();
  const current = NAV.find((n) => (n.end ? pathname === n.to : pathname.startsWith(n.to)));

  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-20 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:shadow-overlay">
        Skip to main content
      </a>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-page flex-wrap items-center gap-x-8 px-4 sm:px-6">
          <div className="flex h-header items-center">
            <Brand />
          </div>
          <nav aria-label="Main" className="order-last -mx-1 flex w-full flex-wrap gap-1 px-1 pb-2 pt-1 md:order-none md:w-auto md:pb-1">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={linkClass}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex min-h-header flex-wrap items-center justify-end gap-2">
            <StatusPills />
            <UserMenu />
          </div>
        </div>
      </header>
      <SessionEndNotice />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-page flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <RouteErrorBoundary key={pathname}>
          <Outlet />
        </RouteErrorBoundary>
      </main>
      {SUPPORT_CONTACT && <footer className="mx-auto w-full max-w-page px-4 pb-6 text-sm text-ink-muted sm:px-6">Support: {SUPPORT_CONTACT}</footer>}
      <LiveRegion message={current ? `${current.label} page` : ""} />
    </div>
  );
}
