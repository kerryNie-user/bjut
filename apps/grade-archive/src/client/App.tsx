import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { LearningPage } from './pages/LearningPage';
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import { AppStartup } from "./components/AppStartup";
import { ToastProvider } from "./components/ToastProvider";
import { CoursesPage } from "./pages/CoursesPage";
import { DashboardPage } from "./pages/DashboardPage";
import { NetworkPage } from "./pages/NetworkPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TimetablePage } from './pages/TimetablePage';

const rememberedPages = new Set(['/', '/courses', '/timetable', '/learning', '/network', '/settings']);
function PageMemory() {
  const location = useLocation();
  const navigate = useNavigate();
  const initialized = useRef(false);
  useEffect(() => {
    try {
      if (!initialized.current) {
        initialized.current = true;
        const saved = localStorage.getItem('bjut:last-page');
        if (location.pathname === '/' && saved && saved !== '/' && rememberedPages.has(saved)) {
          navigate(saved, { replace: true });
          return;
        }
      }
      if (rememberedPages.has(location.pathname)) localStorage.setItem('bjut:last-page', location.pathname);
    } catch { /* Page navigation remains available when browser storage is disabled. */ }
  }, [location.pathname, navigate]);
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PageMemory />
      <ToastProvider>
        <AppStartup />
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="courses" element={<CoursesPage />} />
            <Route path="timetable" element={<TimetablePage />} />
            <Route path="learning" element={<LearningPage />} />
            <Route path="network" element={<NetworkPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/courses" replace />} />
          </Route>
        </Routes>
      </ToastProvider>
    </BrowserRouter>
  );
}
