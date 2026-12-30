import { Navigate, Route, Routes } from 'react-router';
import { LoadError, Loading } from './components/Box';
import { Shell } from './components/Shell';
import { useAuth } from './lib/auth';
import { Alerts } from './pages/Alerts';
import { Attendance } from './pages/Attendance';
import { Chats } from './pages/Chats';
import { Deals } from './pages/Deals';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Questions } from './pages/Questions';
import { Report } from './pages/Report';
import { Reps } from './pages/Reps';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';

export function App() {
  const { status, error, retry } = useAuth();
  if (status === 'loading') return <div className="flex min-h-dvh p-6"><Loading text="جاري التحميل" /></div>;
  if (status === 'error') return <main className="flex min-h-dvh"><LoadError message={error} onRetry={retry} /></main>;
  if (status === 'guest') return <Login />;
  return (
    <Routes>
      <Route path="report" element={<Report />} />
      <Route element={<Shell />}>
        <Route index element={<Overview />} />
        <Route path="chats" element={<Chats />} />
        <Route path="reps" element={<Reps />} />
        <Route path="deals" element={<Deals />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="questions" element={<Questions />} />
        <Route path="attendance" element={<Attendance />} />
        <Route path="reports" element={<Reports />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
