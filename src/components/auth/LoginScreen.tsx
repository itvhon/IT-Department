import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Mail,
  Moon,
  Server,
  ShieldCheck,
  Sun,
  UserCheck,
} from 'lucide-react';
import {
  AuthUser,
  getAuthStatus,
  registerApprovedAccount,
  setupAdminPassword,
  signInWithEmailPassword,
} from '../../services/auth';
import {
  getSavedApiBaseUrl,
  isKnownStaticHost,
  saveApiBaseUrl,
} from '../../services/apiOrigin';

interface LoginScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLoginSuccess: (user: AuthUser) => void;
  externalError?: string;
  onClearExternalError?: () => void;
}

type AuthMode = 'login' | 'activate' | 'setup-admin';

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onLoginSuccess,
  externalError = '',
  onClearExternalError,
}) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [adminEmail, setAdminEmail] = useState('aspalacios.ttc@gmail.com');
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [serverUnreachable, setServerUnreachable] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [backendUrlInput, setBackendUrlInput] = useState(() => getSavedApiBaseUrl());
  const [showBackendConfig, setShowBackendConfig] = useState(() => isKnownStaticHost());

  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const checkServerAuthStatus = useCallback(async () => {
    setCheckingStatus(true);
    setServerUnreachable(false);
    try {
      const status = await getAuthStatus();
      setAdminEmail(status.adminEmail || 'aspalacios.ttc@gmail.com');
      setNeedsAdminSetup(status.needsAdminSetup);
      if (status.needsAdminSetup) {
        setMode('setup-admin');
        setEmail(status.adminEmail || 'aspalacios.ttc@gmail.com');
      } else {
        setMode((prev) => (prev === 'setup-admin' ? 'login' : prev));
      }
    } catch {
      setServerUnreachable(true);
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void checkServerAuthStatus();
  }, [checkServerAuthStatus]);

  const visibleError = errorMsg || externalError;

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = saveApiBaseUrl(backendUrlInput);
    setBackendUrlInput(saved);
    setErrorMsg('');
    void checkServerAuthStatus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    onClearExternalError?.();

    if (mode === 'setup-admin') {
      if (password.length < 8) {
        setErrorMsg('Admin password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
      setIsSubmitting(true);
      try {
        const user = await setupAdminPassword(
          password,
          displayName.trim() || 'Primary IT Administrator'
        );
        onLoginSuccess(user);
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to complete admin setup.'
        );
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const cleanedEmail = email.trim().toLowerCase();
    if (!cleanedEmail) {
      setErrorMsg('Please enter your approved email address.');
      return;
    }

    if (mode === 'activate') {
      if (password.length < 8) {
        setErrorMsg('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
      setIsSubmitting(true);
      try {
        const user = await registerApprovedAccount(
          cleanedEmail,
          password,
          displayName.trim()
        );
        onLoginSuccess(user);
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to activate account.'
        );
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!password) {
      setErrorMsg('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    try {
      const user = await signInWithEmailPassword(cleanedEmail, password);
      onLoginSuccess(user);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to sign in. Please check your email and password.';
      setErrorMsg(message);
      if (code === 'ACCOUNT_ACTIVATION_REQUIRED') {
        setMode('activate');
        setConfirmPassword('');
      } else if (code === 'ADMIN_SETUP_REQUIRED') {
        setNeedsAdminSetup(true);
        setMode('setup-admin');
        setConfirmPassword('');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const logoUrl = `${import.meta.env.BASE_URL}assets/aistudio/TTC.Logo.Tagline_MKT_Ver7824_3b47c9b8.png`;

  return (
    <div className="min-h-[100dvh] w-full flex flex-col items-center px-4 py-6 sm:p-6 bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
      <div className="w-full max-w-md my-auto bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 sm:p-8 shadow-sm space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-2 min-w-0">
            <div className="inline-flex items-center rounded-lg bg-white px-2 py-1 dark:bg-white/95">
              <img
                src={logoUrl}
                alt="TriStellar — Bigas ng Bayan"
                className="h-9 sm:h-11 w-auto max-w-[210px] object-contain"
              />
            </div>
            <h1 className="font-bold text-sm sm:text-base">TRISTELLAR IT DEPT.</h1>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              IT Operations, Assets &amp; Preventive Maintenance
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle theme"
            className="p-2.5 rounded-lg border border-stone-200 dark:border-stone-800 hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </div>

        <div className="p-3.5 rounded-xl bg-stone-50 dark:bg-stone-950/70 border border-stone-200 dark:border-stone-800 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-900 dark:text-stone-100">
            <ShieldCheck className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
            <span>
              {mode === 'setup-admin'
                ? 'First-Time Primary Admin Setup'
                : mode === 'activate'
                ? 'Activate Approved Operator Account'
                : 'Approved Operator Sign-In'}
            </span>
          </div>
          <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
            {mode === 'setup-admin'
              ? `Set the initial password for the primary administrator (${adminEmail}) to unlock the workspace.`
              : mode === 'activate'
              ? 'Enter an email already approved by the IT Administrator and create your password.'
              : 'Sign in with your approved operator email and password.'}
          </p>
        </div>

        {!checkingStatus && !needsAdminSetup && (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-stone-100 dark:bg-stone-950 border border-stone-200 dark:border-stone-800">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
                setConfirmPassword('');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                mode === 'login'
                  ? 'bg-white dark:bg-stone-800 text-stone-900 dark:text-stone-100 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('activate');
                setErrorMsg('');
                setConfirmPassword('');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                mode === 'activate'
                  ? 'bg-white dark:bg-stone-800 text-stone-900 dark:text-stone-100 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              Activate Account
            </button>
          </div>
        )}

        {visibleError && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{visibleError}</span>
          </div>
        )}

        {serverUnreachable && (
          <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 space-y-2">
            <p>
              Could not reach the authentication server. If you are opening this app from a static mirror, connect your Hosted Backend Server URL below.
            </p>
            <button
              type="button"
              onClick={() => setShowBackendConfig((v) => !v)}
              className="font-semibold underline hover:no-underline"
            >
              {showBackendConfig ? 'Hide Server URL Settings' : 'Configure Backend Server URL'}
            </button>
          </div>
        )}

        {showBackendConfig && (
          <form
            onSubmit={handleSaveBackendUrl}
            className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950/60 space-y-2"
          >
            <label
              htmlFor="login-backend-url"
              className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-700 dark:text-stone-300"
            >
              <Server className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
              <span>Hosted Backend Server URL</span>
            </label>
            <div className="flex gap-2">
              <input
                id="login-backend-url"
                type="url"
                value={backendUrlInput}
                onChange={(e) => setBackendUrlInput(e.target.value)}
                placeholder="https://your-server.run.app"
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 hover:opacity-90 shrink-0"
              >
                Save
              </button>
            </div>
          </form>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="login-email-input"
              className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
            >
              Email Address
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="login-email-input"
                type="email"
                autoComplete="email"
                required
                readOnly={mode === 'setup-admin'}
                value={mode === 'setup-admin' ? adminEmail : email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="vhon@tristellar.com"
                disabled={isSubmitting}
                className="w-full pl-9 pr-3 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 read-only:bg-stone-100 dark:read-only:bg-stone-800/60 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
          </div>

          {(mode === 'setup-admin' || mode === 'activate') && (
            <div>
              <label
                htmlFor="login-name-input"
                className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
              >
                Display Name <span className="text-stone-400">(optional)</span>
              </label>
              <input
                id="login-name-input"
                type="text"
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={
                  mode === 'setup-admin' ? 'Primary IT Administrator' : 'e.g. Vhon'
                }
                disabled={isSubmitting}
                className="w-full px-3 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="login-password-input"
              className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
            >
              {mode === 'setup-admin'
                ? 'Create Admin Password (min 8 characters)'
                : mode === 'activate'
                ? 'Create Password (min 8 characters)'
                : 'Password'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="login-password-input"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                minLength={mode === 'login' ? 1 : 8}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder={mode === 'login' ? 'Enter your password' : 'At least 8 characters'}
                disabled={isSubmitting}
                className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {(mode === 'setup-admin' || mode === 'activate') && (
            <div>
              <label
                htmlFor="login-confirm-password-input"
                className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
              >
                Confirm Password
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-confirm-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (errorMsg) setErrorMsg('');
                  }}
                  placeholder="Re-enter password"
                  disabled={isSubmitting}
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-xl border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || checkingStatus}
            className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-60 transition-colors shadow-xs"
          >
            {mode === 'activate' || mode === 'setup-admin' ? (
              <UserCheck className="w-4 h-4" />
            ) : (
              <LogIn className="w-4 h-4" />
            )}
            <span>
              {checkingStatus
                ? 'Checking server…'
                : isSubmitting
                ? 'Signing in…'
                : mode === 'setup-admin'
                ? 'Claim Admin Access & Sign In'
                : mode === 'activate'
                ? 'Set Password & Sign In'
                : 'Sign In'}
            </span>
          </button>

          {mode === 'setup-admin' && !checkingStatus && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
              }}
              className="w-full text-center text-xs text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200"
            >
              Already have a password configured? Sign in instead
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
