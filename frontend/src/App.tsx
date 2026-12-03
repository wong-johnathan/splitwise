import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { AuthProvider } from '@/hooks/use-auth';
import { ThemeProvider } from '@/hooks/use-theme';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { LoadingSpinner } from '@/components/ui/loading';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const NewGroup = lazy(() => import('./pages/NewGroup'));
const GroupDetail = lazy(() => import('./pages/GroupDetail'));
const NewExpense = lazy(() => import('./pages/NewExpense'));
const EditExpense = lazy(() => import('./pages/EditExpense'));
const SettleUp = lazy(() => import('./pages/SettleUp'));
const EditSettlement = lazy(() => import('./pages/EditSettlement'));
const ActivityLogs = lazy(() => import('./pages/ActivityLogs'));
const JoinGroup = lazy(() => import('./pages/JoinGroup'));
const Reminders = lazy(() => import('./pages/Reminders'));
const RecurringExpenses = lazy(() => import('./pages/RecurringExpenses'));

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';

export default function App() {
  return (
    <ThemeProvider>
    <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<LoadingSpinner className="min-h-screen" />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/join/:token" element={<ProtectedRoute><JoinGroup /></ProtectedRoute>} />
            <Route path="/reminders" element={<ProtectedRoute><Reminders /></ProtectedRoute>} />
            <Route path="/groups/:groupId/recurring" element={<ProtectedRoute><RecurringExpenses /></ProtectedRoute>} />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <Dashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/new"
              element={
                <ProtectedRoute>
                  <NewGroup />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:id"
              element={
                <ProtectedRoute>
                  <GroupDetail />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:id/expenses/new"
              element={
                <ProtectedRoute>
                  <NewExpense />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:groupId/expenses/:expenseId/edit"
              element={
                <ProtectedRoute>
                  <EditExpense />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:id/settle-up"
              element={
                <ProtectedRoute>
                  <SettleUp />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:groupId/payments/:paymentId/edit"
              element={
                <ProtectedRoute>
                  <EditSettlement />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:groupId/activity-logs"
              element={
                <ProtectedRoute>
                  <ActivityLogs />
                </ProtectedRoute>
              }
            />
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
          </Suspense>
        </AuthProvider>
      </BrowserRouter>
    </GoogleOAuthProvider>
    </ThemeProvider>
  );
}
