import { ToastProvider } from "./components/ui";
import { clientStorage, example } from "./runtime";
import { LearningProvider } from "./hooks/useLearningStatus";
import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import { ChangeMonitor } from "./components/ChangeMonitor";
import { AppStartup } from "./components/AppStartup";
import { FirstRun } from "./components/FirstRun";
import { DashboardPage } from "./pages/DashboardPage";
import { CoursesPage } from "./pages/CoursesPage";
import { TimetablePage } from "./pages/TimetablePage";
import { ExamsPage } from "./pages/ExamsPage";
import { LearningPage } from "./pages/LearningPage";
import { MailPage } from "./pages/MailPage";
import { NetworkPage } from "./pages/NetworkPage";
import { SettingsPage } from "./pages/SettingsPage";

const rememberedPages = new Set(['/', '/courses', '/timetable', '/exams', '/learning', '/mail', '/network', '/settings']);

function AppRoutes() {
  const location = useLocation();
  const navigate = useNavigate();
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
        <Route path="timetable" element={<TimetablePage />} />
        <Route path="exams" element={<ExamsPage key={location.search} />} />
        <Route path="learning" element={<LearningPage key={location.search} />} />
        <Route path="mail" element={<MailPage />} />
        <Route path="network" element={<NetworkPage />} />
        <Route path="settings" element={<SettingsPage />} />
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
          <AppStartup />
          <LearningProvider>
            {!example && <ChangeMonitor />}
            <AppRoutes />
          </LearningProvider>
        </FirstRun>
      </ToastProvider>
    </BrowserRouter>
  );
}
