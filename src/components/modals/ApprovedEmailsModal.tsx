import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  OPERATOR_DIRECTORY,
  sendOperatorPasswordReset,
} from '../../services/auth';
import { Modal } from '../ui/Modal';

interface ApprovedEmailsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ApprovedEmailsModal: React.FC<ApprovedEmailsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [sendingEmail, setSendingEmail] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const firebaseAuthConsoleUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/users`;

  const handleSendReset = async (email: string) => {
    setSendingEmail(email);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await sendOperatorPasswordReset(email);
      setStatusMsg(`Sent a Firebase password reset email to ${email}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Unable to send password reset email to ${email}.`
      );
    } finally {
      setSendingEmail(null);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Operator Accounts"
      subtitle="Email and password sign-in is managed directly through Firebase Authentication."
      maxWidthClass="max-w-xl"
      footer={
        <div className="flex items-center justify-between gap-3 w-full">
          <a
            href={firebaseAuthConsoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 transition-colors"
          >
            <span>Open Firebase Auth Users</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="p-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/60 text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
          To add new operator accounts, disable access, or change passwords directly, manage users inside Firebase Console under{' '}
          <strong className="text-stone-900 dark:text-stone-100">
            Authentication → Users
          </strong>
          .
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {statusMsg && (
          <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        <div className="divide-y divide-stone-200 dark:divide-stone-800 rounded-xl border border-stone-200 dark:border-stone-800 overflow-hidden bg-white dark:bg-stone-900">
          {OPERATOR_DIRECTORY.map((entry) => (
            <div
              key={entry.email}
              className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-stone-50/70 dark:hover:bg-stone-800/40 transition-colors"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-medium text-stone-900 dark:text-stone-100 break-all">
                    {entry.email}
                  </span>
                  {entry.isAdmin && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300">
                      <ShieldCheck className="w-3 h-3" />
                      Primary Admin
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                  {entry.label} · {entry.role}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleSendReset(entry.email)}
                disabled={sendingEmail === entry.email}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-md border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-50 shrink-0 transition-colors"
              >
                <Mail className="w-3 h-3" />
                <span>
                  {sendingEmail === entry.email ? 'Sending…' : 'Send Reset Email'}
                </span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
};
