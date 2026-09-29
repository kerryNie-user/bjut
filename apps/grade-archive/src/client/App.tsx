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

export function App() {
  return (
    <BrowserRouter>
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
