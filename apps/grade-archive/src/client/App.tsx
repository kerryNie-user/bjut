import { onCampusLoginChange } from "./page-cache";
import { WebVpnProvider } from "./components/WebVpn";
import { LoadingPage } from "./components/LoadingPage";
import { ToastProvider } from "./components/ui";
import { clientStorage, example } from "./runtime";
import { LearningProvider } from "./hooks/useLearningStatus";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import { ChangeMonitor } from "./components/ChangeMonitor";
import { AppStartup } from "./components/AppStartup";
import { FirstRun } from "./components/FirstRun";
import { DashboardPage } from "./pages/DashboardPage";
import { CoursesPage } from "./pages/CoursesPage";
import { TimetablePage, type WeekSelection } from "./pages/TimetablePage";
import { isSchedule } from "./components/ScheduleViews";
// Both grids need to exist on the first animation frame. Only the data can be pending.
import { EnrollmentPage } from "./pages/EnrollmentPage";
import { EnrollmentProvider } from "./hooks/useEnrollment";
import { ExamsPage } from "./pages/ExamsPage";
import { MailPage } from "./pages/MailPage";

const rememberedPages = new Set(['/', '/courses', '/timetable', '/classrooms', '/enrollment', '/exams', '/learning', '/mail', '/network', '/settings']);

const LearningPage = lazy(async () => ({ default: (await import("./pages/LearningPage")).LearningPage }));
const SettingsPage = lazy(async () => ({ default: (await import("./pages/SettingsPage")).SettingsPage }));
const NetworkPage = lazy(async () => ({ default: (await import("./pages/NetworkPage")).NetworkPage }));
const ClassroomsPage = lazy(() => import("./pages/ClassroomsPage"));

function deferred(page: ReactNode) {
  return <Suspense fallback={<LoadingPage />}>{page}</Suspense>;
}

function AppRoutes() {
  const location = useLocation();
  const weekSelection = useRef<WeekSelection | null>(null);
  useEffect(() => {
    if (!isSchedule(location.pathname)) weekSelection.current = null;
  }, [location.pathname]);
  const navigate = useNavigate();
  const [revision, setRevision] = useState({ my: 0, network: 0 });
  useEffect(() => onCampusLoginChange(service => {
    setRevision(previous => ({ ...previous, [service]: previous[service] + 1 }));
  }), []);
  // Render the restored page on the very first frame, before replacing the URL.
  const [restore, setRestore] = useState(() => {
    if (location.pathname !== "/") return null;
    try {
      const saved = clientStorage().getItem("bjut:last-page");
      return saved && saved !== "/" && rememberedPages.has(saved) ? saved : null;
    } catch { return null; }
  });
  useEffect(() => {
    if (restore && location.pathname === "/") {
      navigate(restore, { replace: true });
      return;
    }
    if (restore) setRestore(null);
    try {
      if (rememberedPages.has(location.pathname)) clientStorage().setItem("bjut:last-page", location.pathname);
    } catch { /* Browser storage is optional. */ }
  }, [location.pathname, navigate, restore]);

  return (
    <Routes location={location.pathname === "/" && restore ? restore : location}>
      <Route element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="courses" element={<CoursesPage key={location.search} />} />
        <Route path="timetable" element={<TimetablePage selection={weekSelection} />} />
        <Route path="classrooms" element={deferred(<ClassroomsPage />)} />
        <Route path="enrollment" element={<EnrollmentPage />} />
        <Route path="exams" element={<ExamsPage key={location.search} />} />
        <Route path="learning" element={deferred(<LearningPage key={location.search} />)} />
        <Route path="mail" element={<MailPage key={revision.my} />} />
        <Route path="network" element={deferred(<NetworkPage key={revision.network} />)} />
        <Route path="settings" element={deferred(<SettingsPage hash={location.hash} />)} />
        <Route path="*" element={<Navigate to="/courses" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter basename={example ? "/example" : "/"}>
      <ToastProvider>
        <FirstRun>
          <WebVpnProvider>
            <AppStartup />
            <LearningProvider>
              {!example && <ChangeMonitor />}
              <EnrollmentProvider><AppRoutes /></EnrollmentProvider>
            </LearningProvider>
          </WebVpnProvider>
        </FirstRun>
      </ToastProvider>
    </BrowserRouter>
  );
}
