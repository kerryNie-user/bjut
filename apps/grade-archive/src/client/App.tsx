import { lazy, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import { AppStartup } from "./components/AppStartup";
import { ToastProvider } from "./components/ToastProvider";
const LearningPage = lazy(() => import("./pages/LearningPage").then(module => ({ default: module.LearningPage })));
const CoursesPage = lazy(() => import("./pages/CoursesPage").then(module => ({ default: module.CoursesPage })));
const DashboardPage = lazy(() => import("./pages/DashboardPage").then(module => ({ default: module.DashboardPage })));
const NetworkPage = lazy(() => import("./pages/NetworkPage").then(module => ({ default: module.NetworkPage })));
const MailPage = lazy(() => import("./pages/MailPage").then(module => ({ default: module.MailPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then(module => ({ default: module.SettingsPage })));
const TimetablePage = lazy(() => import("./pages/TimetablePage").then(module => ({ default: module.TimetablePage })));
const ExamsPage = lazy(() => import("./pages/ExamsPage").then(module => ({ default: module.ExamsPage })));

const rememberedPages = new Set(['/', '/courses', '/timetable', '/exams', '/learning', '/mail', '/network', '/settings']);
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
            <Route path="exams" element={<ExamsPage />} />
            <Route path="learning" element={<LearningPage />} />
            <Route path="mail" element={<MailPage />} />
            <Route path="network" element={<NetworkPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/courses" replace />} />
          </Route>
        </Routes>
      </ToastProvider>
    </BrowserRouter>
  );
}
