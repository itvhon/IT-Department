import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  AllowedEmailEntry,
  addAllowedEmail,
  fetchAllowedEmails,
  removeAllowedEmail,
  setAllowedEmailPassword,
} from '../../services/auth';
import { Modal } from '../ui/Modal';

interface ApprovedEmailsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function formatAddedDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  return new Date(ts).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export const ApprovedEmailsModal: React.FC<ApprovedEmailsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [entries, setEntries] = useState<AllowedEmailEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState<string | null>(null);

  const [passwordTargetEmail, setPasswordTargetEmail] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const [emailInput, setEmailInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [initialPasswordInput, setInitialPasswordInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await fetchAllowedEmails();
      setEntries(Array.isArray(data.entries) ? data.entries : []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to load approved login emails from server.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setConfirmRemoveEmail(null);
      setPasswordTargetEmail(null);
      setResetPasswordInput('');
      setInitialPasswordInput('');
      setErrorMsg('');
      setStatusMsg('');
      return;
    }
    void loadList();
  }, [isOpen, loadList]);

  const handleAddEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = emailInput.trim().toLowerCase();
    if (!cleaned) {
      setErrorMsg('Please enter an email address to approve.');
      return;
    }
    if (initialPasswordInput && initialPasswordInput.length < 8) {
      setErrorMsg('Initial password must be at least 8 characters (or leave blank).');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    setStatusMsg('');
    setConfirmRemoveEmail(null);

    try {
      const res = await addAllowedEmail(
        cleaned,
        labelInput.trim(),
        initialPasswordInput
      );
      setEntries(Array.isArray(res.entries) ? res.entries : []);
      setEmailInput('');
      setLabelInput('');
      setInitialPasswordInput('');
      setStatusMsg(
        initialPasswordInput
          ? `Approved ${cleaned} with an assigned password.`
          : `Approved ${cleaned}. The operator can set their password using Activate Account on sign-in.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to add approved email.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveResetPassword = async (targetEmail: string) => {
    if (resetPasswordInput.length < 8) {
      setErrorMsg('Password must be at least 8 characters long.');
      return;
    }
    setSavingPassword(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await setAllowedEmailPassword(targetEmail, resetPasswordInput);
      setEntries(Array.isArray(res.entries) ? res.entries : []);
      setPasswordTargetEmail(null);
      setResetPasswordInput('');
      setStatusMsg(`Updated password for ${targetEmail}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update operator password.'
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRemove = async (targetEmail: string) => {
    if (confirmRemoveEmail !== targetEmail) {
      setConfirmRemoveEmail(targetEmail);
      return;
    }

    setRemovingEmail(targetEmail);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await removeAllowedEmail(targetEmail);
      setEntries(Array.isArray(res.entries) ? res.entries : []);
      setConfirmRemoveEmail(null);
      setStatusMsg(`Removed ${targetEmail} from approved login emails.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to remove approved email.'
      );
    } finally {
      setRemovingEmail(null);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Approved Login Accounts"
      subtitle="Only approved email and password accounts listed below can sign in to TRISTELLAR IT CMMS."
      maxWidthClass="max-w-xl"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-50 dark:hover:bg-stone-800 transition-colors"
        >
          Close
        </button>
      }
    >
      <div className="space-y-5">
        <form
          onSubmit={handleAddEmail}
          className="p-4 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/60 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-900 dark:text-stone-100">
            <UserPlus className="w-4 h-4 text-orange-600 dark:text-orange-400" />
            <span>Add Approved Operator Account</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="approved-email-input"
                className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1"
              >
                Email Address <span className="text-rose-600">*</span>
              </label>
              <input
                id="approved-email-input"
                type="email"
                value={emailInput}
                onChange={(e) => {
                  setEmailInput(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="operator@company.com"
                disabled={submitting}
                autoFocus
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
            <div>
              <label
                htmlFor="approved-label-input"
                className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1"
              >
                Operator Name / Note <span className="text-stone-400">(optional)</span>
              </label>
              <input
                id="approved-label-input"
                type="text"
                maxLength={80}
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder="e.g. Tarlac Branch IT"
                disabled={submitting}
                className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="approved-password-input"
              className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1"
            >
              Initial Password <span className="text-stone-400">(optional — min 8 chars, or leave blank for self-activation)</span>
            </label>
            <input
              id="approved-password-input"
              type="password"
              value={initialPasswordInput}
              onChange={(e) => {
                setInitialPasswordInput(e.target.value);
                if (errorMsg) setErrorMsg('');
              }}
              placeholder="Leave blank or set initial password"
              disabled={submitting}
              className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-stone-500 dark:text-stone-400">
              Changes take effect immediately on login and all API checks.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-60 transition-colors shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{submitting ? 'Saving…' : 'Approve Email'}</span>
            </button>
          </div>
        </form>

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

        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-stone-700 dark:text-stone-300">
              Approved Accounts ({entries.length})
            </h3>
            <button
              type="button"
              onClick={() => void loadList()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-stone-800 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          <div className="divide-y divide-stone-200 dark:divide-stone-800 rounded-xl border border-stone-200 dark:border-stone-800 overflow-hidden bg-white dark:bg-stone-900">
            {loading && entries.length === 0 ? (
              <div className="p-4 text-xs text-stone-500 dark:text-stone-400">
                Loading approved accounts…
              </div>
            ) : entries.length === 0 ? (
              <div className="p-4 text-xs text-stone-500 dark:text-stone-400">
                No approved accounts found.
              </div>
            ) : (
              entries.map((entry) => {
                const isConfirming = confirmRemoveEmail === entry.email;
                const isRemoving = removingEmail === entry.email;
                const isEditingPw = passwordTargetEmail === entry.email;
                return (
                  <div
                    key={entry.email}
                    className="px-3.5 py-2.5 hover:bg-stone-50/70 dark:hover:bg-stone-800/40 transition-colors space-y-2"
                  >
                    <div className="flex items-center justify-between gap-3">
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
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium rounded border ${
                              entry.hasPassword
                                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {entry.hasPassword ? 'Password set' : 'Pending activation'}
                          </span>
                        </div>
                        <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 truncate">
                          {entry.label ? `${entry.label} · ` : ''}
                          Added {formatAddedDate(entry.addedAt)}
                          {entry.addedBy && entry.addedBy !== 'System'
                            ? ` by ${entry.addedBy}`
                            : ''}
                        </p>
                      </div>

                      {entry.isAdmin ? (
                        <span
                          title="Primary administrator cannot be removed"
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-stone-400 dark:text-stone-500 shrink-0"
                        >
                          <Lock className="w-3 h-3" />
                          <span>Locked</span>
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditingPw) {
                                setPasswordTargetEmail(null);
                                setResetPasswordInput('');
                              } else {
                                setPasswordTargetEmail(entry.email);
                                setResetPasswordInput('');
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>{entry.hasPassword ? 'Reset PW' : 'Set PW'}</span>
                          </button>

                          {isConfirming && (
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveEmail(null)}
                              className="px-2 py-1 text-[11px] font-medium rounded-md border border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
                            >
                              Cancel
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleRemove(entry.email)}
                            disabled={isRemoving}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors disabled:opacity-50 ${
                              isConfirming
                                ? 'bg-rose-600 text-white hover:bg-rose-700'
                                : 'border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                            }`}
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>
                              {isRemoving
                                ? 'Removing…'
                                : isConfirming
                                ? 'Confirm'
                                : 'Remove'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    {isEditingPw && (
                      <div className="flex flex-wrap items-center gap-2 pt-1.5 pl-1 border-t border-stone-100 dark:border-stone-800">
                        <input
                          type="password"
                          value={resetPasswordInput}
                          onChange={(e) => setResetPasswordInput(e.target.value)}
                          placeholder="New password (min 8 chars)"
                          disabled={savingPassword}
                          className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs rounded-md border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveResetPassword(entry.email)}
                          disabled={savingPassword}
                          className="px-3 py-1.5 text-[11px] font-semibold rounded-md bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-60"
                        >
                          {savingPassword ? 'Saving…' : 'Save Password'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
