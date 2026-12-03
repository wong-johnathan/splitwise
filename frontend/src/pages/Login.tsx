import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { GoogleLogin, type CredentialResponse } from '@react-oauth/google';
import { useAuth } from '@/hooks/use-auth';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { ApiError } from '@/api/client';
import { Wallet, ReceiptText, Users, ArrowLeftRight } from 'lucide-react';

export default function Login() {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { googleLogin, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Only return to the app's known invitation route, never a caller-provided external URL.
  const returnTo = location.state?.returnTo;
  const destination = typeof returnTo === 'string' && /^\/join\/[A-Za-z0-9_-]{1,100}$/.test(returnTo) ? returnTo : '/dashboard';
  const [buttonWidth, setButtonWidth] = useState(() => Math.max(200, Math.min(300, window.innerWidth - 64)));

  useEffect(() => {
    const resize = () => setButtonWidth(Math.max(200, Math.min(300, window.innerWidth - 64)));
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (user) navigate(destination, { replace: true });
  }, [user, navigate, destination]);

  const handleGoogleSuccess = async (response: CredentialResponse) => {
    if (!response.credential) {
      setError('No credential received from Google');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await googleLogin(response.credential);
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Google sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-[100dvh] flex flex-col items-center justify-center bg-slate-50 px-4 py-8">
      <Card className="w-full max-w-md rounded-2xl shadow-sm">
        <CardHeader className="text-center px-4 sm:px-8 pt-8">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center mb-3">
            <Wallet className="h-8 w-8" aria-hidden="true" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">SplitEasy</h1>
          <CardDescription className="text-base">Split expenses with friends. Easily.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-center gap-4 px-4 sm:px-8 pb-8">
          <ul className="w-full rounded-xl border bg-slate-50 p-4 space-y-3 text-sm text-slate-700">
            <li className="flex items-center gap-3"><Users className="h-4 w-4 shrink-0" aria-hidden="true" /> Share expenses in groups</li>
            <li className="flex items-center gap-3"><ReceiptText className="h-4 w-4 shrink-0" aria-hidden="true" /> Choose how each bill is split</li>
            <li className="flex items-center gap-3"><ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden="true" /> Track balances and settle up</li>
          </ul>
          <p className="text-sm text-slate-600 text-center">{destination.startsWith('/join/') ? 'Sign in with your Google account to view your group invitation.' : 'Sign in with your Google account to get started.'}</p>
          {error && (
            <div role="alert" className="w-full p-3 text-sm text-red-700 bg-red-50 rounded-md border border-red-200 text-center">
              {error}
            </div>
          )}

          <div className="w-full flex justify-center" aria-busy={loading}>
            <GoogleLogin
              onSuccess={handleGoogleSuccess}
              onError={() => setError('Google sign-in failed. Please try again.')}
              theme="outline"
              size="large"
              text="signin_with"
              shape="rectangular"
              width={String(buttonWidth)}
            />
          </div>

          {loading && (
            <p role="status" className="text-sm text-slate-500">Signing in...</p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
