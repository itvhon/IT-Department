import React, { useState } from 'react';
import {
  AlertCircle,
  LogIn,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { AuthUser, signInWithGoogle } from '../../services/auth';

interface LoginScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLoginSuccess: (user: AuthUser) => void;
  externalError?: string;
  onClearExternalError?: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onLoginSuccess,
  externalError = '',
  onClearExternalError,
}) => {
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const visibleError = errorMsg || externalError;

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    onClearExternalError?.();
    setIsSubmitting(true);
    try {
      const user = await signInWithGoogle();
      onLoginSuccess(user);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Google sign-in popup was closed before completing.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg('Sign-in popup was blocked by your browser. Allow popups for this site and retry.');
      } else if (code === 'auth/unauthorized-domain') {
        setErrorMsg('This domain is not authorized for Google Sign-In in Firebase Auth.');
      } else {
        setErrorMsg(
          error instanceof Error
            ? error.message
            : 'Unable to sign in with Google. Please try again.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const logoUrl = `${import.meta.env.BASE_URL}assets/aistudio/TTC.Logo.Tagline_MKT_Ver7824_3b47c9b8.png`;

  return (
    <div className="min-h-[100dvh] w-full flex flex-col items-center px-4 py-6 sm:p-6 bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
      <div className="w-full max-w-md my-auto bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 sm:p-8 shadow-sm space-y-6">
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
            <span>Approved Operator Authentication</span>
          </div>
          <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
            Sign in with an approved Google account to access your CMMS assets, preventive maintenance schedules, notes, and live sync.
          </p>
        </div>

        {visibleError && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{visibleError}</span>
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={isSubmitting}
          className="w-full min-h-[46px] inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-semibold bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-60 transition-colors shadow-xs"
        >
          <LogIn className="w-4 h-4" />
          <span>{isSubmitting ? 'Connecting with Google…' : 'Continue with Google'}</span>
        </button>
      </div>
    </div>
  );
};
