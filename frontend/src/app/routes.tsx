import { lazy } from "react";
import { Navigate, Route, Routes } from "react-router";
import { RouteErrorBoundary } from "../components/RouteErrorBoundary";
import { LoginPage } from "../features/auth/LoginPage";
import { RequireAuth } from "../features/auth/RequireAuth";
import { AppShell } from "./AppShell";

const OverviewPage = lazy(() => import("../features/overview/OverviewPage"));
const PurchaseOrdersPage = lazy(() => import("../features/purchaseOrders/PurchaseOrdersPage"));
const RunsPage = lazy(() => import("../features/runs/RunsPage"));
const CycleDetailPage = lazy(() => import("../features/runs/CycleDetailPage"));
const PushRunDetailPage = lazy(() => import("../features/runs/PushRunDetailPage"));
const EntriesPage = lazy(() => import("../features/entries/EntriesPage"));
const SettingsPage = lazy(() => import("../features/settings/SettingsPage"));
const NotFoundPage = lazy(() => import("./NotFoundPage"));

export function AppRoutes() {
  return (
    <RouteErrorBoundary>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route index element={<OverviewPage />} />
            <Route path="purchase-orders" element={<PurchaseOrdersPage />} />
            <Route path="runs" element={<RunsPage />} />
            <Route path="runs/push/:runId" element={<PushRunDetailPage />} />
            <Route path="runs/:cycleId" element={<CycleDetailPage />} />
            <Route path="entries" element={<EntriesPage />} />
            <Route path="operations" element={<Navigate to="/settings" replace />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </RouteErrorBoundary>
  );
}
