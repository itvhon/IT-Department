import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  LogIn,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import firebaseConfig from '../../../firebase-applet-config.json';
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
  const [isUnauthorizedDomain, setIsUnauthorizedDomain] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const visibleError = errorMsg || externalError;
  const currentHostname =
    typeof window !== 'undefined' ? window.location.hostname : '';
  const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

  const handleCopyDomain = () => {
    if (!currentHostname) return;
    navigator.clipboard?.writeText(currentHostname).catch(() => undefined);
    setCopiedDomain(true);
    window.setTimeout(() => setCopiedDomain(false), 1800);
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setIsUnauthorizedDomain(false);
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
        setIsUnauthorizedDomain(true);
        setErrorMsg(
          currentHostname
            ? `Domain "${currentHostname}" is not authorized for Google Sign-In in Firebase Auth.`
            : 'This domain is not authorized for Google Sign-In in Firebase Auth.'
        );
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
            className="flex flex-col gap-2.5 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-words">{visibleError}</span>
            </div>

            {isUnauthorizedDomain && currentHostname && (
              <div className="pl-6 space-y-2 border-t border-rose-200/80 dark:border-rose-800/80 pt-2">
                <p className="text-[11px] leading-relaxed text-rose-700 dark:text-rose-200">
                  Add this hostname under <strong>Authentication → Settings → Authorized domains</strong> in Firebase project{' '}
                  <span className="font-mono font-semibold">{firebaseConfig.projectId}</span>:
                </p>
                <div className="flex items-center gap-1.5">
                  <code className="flex-1 min-w-0 truncate px-2 py-1 rounded bg-white/80 dark:bg-stone-900 border border-rose-200 dark:border-rose-800 font-mono text-[11px] text-stone-900 dark:text-stone-100">
                    {currentHostname}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyDomain}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white dark:bg-stone-900 border border-rose-200 dark:border-rose-800 text-[11px] font-medium text-stone-800 dark:text-stone-200 hover:bg-rose-100/60 dark:hover:bg-stone-800 shrink-0"
                  >
                    {copiedDomain ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
                <a
                  href={firebaseAuthSettingsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800 dark:text-rose-200 underline hover:no-underline"
                >
                  <span>Open Firebase Authorized Domains</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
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
