import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster, toast } from 'sonner';
import './index.css';
import { AuthProvider, useAuth } from './lib/auth';
import Layout from './components/Layout';
import { PageLoader } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Leads from './pages/Leads';
import LeadDetail from './pages/LeadDetail';
import Pipeline from './pages/Pipeline';
import Tasks from './pages/Tasks';
import Automations from './pages/Automations';
import Forms from './pages/Forms';
import PublicForm from './pages/PublicForm';
import SettingsPage from './pages/Settings';
import Inbox from './pages/Inbox';
import Campaigns from './pages/Campaigns';
import Integrations from './pages/Integrations';
import Signup from './pages/Signup';
import Billing from './pages/Billing';
import PlatformAdmin from './pages/PlatformAdmin';
import { ApiError } from './lib/api';

// Plan gates (402) get an actionable toast instead of a bare error.
function onApiError(e: Error) {
  if (e instanceof ApiError && e.status === 402) {
    const admin = !!document.querySelector('[data-role="ADMIN"]');
    toast.error(e.message, admin ? { action: { label: 'See plans', onClick: () => window.dispatchEvent(new CustomEvent('lo:navigate', { detail: '/billing' })) } } : { description: 'Ask your workspace admin to upgrade.' });
    return;
  }
  toast.error(e.message);
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  mutationCache: new MutationCache({ onError: onApiError }),
});

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <PageLoader />;
  if (!user) return <Navigate to="/login" replace />;
  return <Layout />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/f/:id" element={<PublicForm />} />
            <Route element={<Protected />}>
              <Route index element={<Dashboard />} />
              <Route path="leads" element={<Leads />} />
              <Route path="leads/:id" element={<LeadDetail />} />
              <Route path="pipeline" element={<Pipeline />} />
              <Route path="tasks" element={<Tasks />} />
              <Route path="automations" element={<Automations />} />
              <Route path="forms" element={<Forms />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="inbox" element={<Inbox />} />
              <Route path="campaigns" element={<Campaigns />} />
              <Route path="integrations" element={<Integrations />} />
              <Route path="billing" element={<Billing />} />
              <Route path="platform" element={<PlatformAdmin />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
      <Toaster richColors position="top-right" closeButton />
    </QueryClientProvider>
  </React.StrictMode>,
);
