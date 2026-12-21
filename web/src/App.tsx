import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { useAuth } from '@/auth/AuthContext';
import { AppShell } from '@/components/layout/AppShell';
import { CameraDialogsProvider } from '@/components/camera/CameraDialogs';
import { Loading } from '@/components/ui/primitives';
import { LoginPage } from '@/features/login/LoginPage';
import type { Permissions } from '@/lib/types';

// Code-splitting per halaman
const DashboardPage = lazy(() => import('@/features/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const DvrTablePage = lazy(() => import('@/features/dvr/DvrTablePage').then((m) => ({ default: m.DvrTablePage })));
const GalleryPage = lazy(() => import('@/features/gallery/GalleryPage').then((m) => ({ default: m.GalleryPage })));
const LivePage = lazy(() => import('@/features/live/LivePage').then((m) => ({ default: m.LivePage })));
const LayoutPdfPage = lazy(() => import('@/features/qnap/LayoutPdfPage').then((m) => ({ default: m.LayoutPdfPage })));
const UsersPage = lazy(() => import('@/features/users/UsersPage').then((m) => ({ default: m.UsersPage })));
const AccessPage = lazy(() => import('@/features/access/AccessPage').then((m) => ({ default: m.AccessPage })));
const RolesPage = lazy(() => import('@/features/roles/RolesPage').then((m) => ({ default: m.RolesPage })));
const LocationsPage = lazy(() => import('@/features/locations/LocationsPage').then((m) => ({ default: m.LocationsPage })));
const ActivityLogPage = lazy(() => import('@/features/logs/LogsPages').then((m) => ({ default: m.ActivityLogPage })));
const AcsPage = lazy(() => import('@/features/acs/AcsPage').then((m) => ({ default: m.AcsPage })));
const LobbyPage = lazy(() => import('@/features/lobby/LobbyPage').then((m) => ({ default: m.LobbyPage })));
const DowntimeLogPage = lazy(() => import('@/features/logs/LogsPages').then((m) => ({ default: m.DowntimeLogPage })));

function Guard({ allow, children }: { allow: (p: Permissions) => boolean; children: ReactNode }) {
  const { perms } = useAuth();
  if (!perms || !allow(perms)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function AuthedApp() {
  return (
    <CameraDialogsProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route
            path="*"
            element={
              <Suspense fallback={<Loading />}>
                <Routes>
                  <Route index element={<DashboardPage />} />
                  <Route path="dvr" element={<DvrTablePage />} />
                  <Route path="gallery" element={<GalleryPage />} />
                  <Route path="live" element={<LivePage />} />
                  <Route path="layout" element={<LayoutPdfPage />} />
                  <Route path="users" element={<Guard allow={(p) => p.canManageUsers}><UsersPage /></Guard>} />
                  <Route path="access" element={<Guard allow={(p) => p.canManageUsers}><AccessPage /></Guard>} />
                  <Route path="roles" element={<Guard allow={(p) => p.canManageUsers}><RolesPage /></Guard>} />
                  <Route path="locations" element={<Guard allow={(p) => p.canManageLocations}><LocationsPage /></Guard>} />
                  <Route path="logs" element={<ActivityLogPage />} />
                  <Route path="downtime" element={<DowntimeLogPage />} />
                  <Route path="acs" element={<Guard allow={(p) => p.role === 'superadmin'}><AcsPage /></Guard>} />
                  {/* Kompatibilitas link lama */}
                  <Route path="live.html" element={<Navigate to="/live" replace />} />
                  <Route path="index.html" element={<Navigate to="/" replace />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            }
          />
        </Route>
      </Routes>
    </CameraDialogsProvider>
  );
}

function Gate() {
  const { status } = useAuth();
  if (status === 'loading') return <Loading label="Menyiapkan konsol…" />;
  if (status === 'anonymous') return <LoginPage />;
  return <AuthedApp />;
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Layar TV lobby: di luar login & layout, auth pakai whitelist IP / ?key= (lihat server/routes/lobby.js) */}
        <Route path="/lobby" element={<Suspense fallback={null}><LobbyPage /></Suspense>} />
        <Route path="*" element={<Gate />} />
      </Routes>
    </BrowserRouter>
  );
}
