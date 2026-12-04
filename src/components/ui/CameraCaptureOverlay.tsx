import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  RefreshCw,
  SwitchCamera,
  Upload,
  X,
} from 'lucide-react';
import type { AgentChatAttachment } from '../../types/cmms';
import {
  captureVideoFrameAsAttachment,
  prepareImageAttachmentFromFile,
} from '../../utils/chatImages';

interface CameraCaptureOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (attachment: AgentChatAttachment) => void;
}

export const CameraCaptureOverlay: React.FC<CameraCaptureOverlayProps> = ({
  isOpen,
  onClose,
  onCapture,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [starting, setStarting] = useState(false);
  const [streamReady, setStreamReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStreamReady(false);
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopStream();
      setCameraError(null);
      setStarting(true);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStarting(false);
        setCameraError(
          'Live camera preview is not supported in this browser. Use "Device Camera / File" below.'
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
          setStreamReady(true);
        }
      } catch (err) {
        const name =
          err && typeof err === 'object' && 'name' in err
            ? String((err as { name?: unknown }).name || '')
            : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera access was denied. Allow camera permissions or use "Device Camera / File" below.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera device was detected. You can still attach a photo using "Device Camera / File" below.'
          );
        } else {
          setCameraError(
            err instanceof Error
              ? err.message
              : 'Unable to start camera preview. Use "Device Camera / File" below.'
          );
        }
      } finally {
        setStarting(false);
      }
    },
    [stopStream]
  );

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      setCameraError(null);
      return;
    }

    let cancelled = false;
    const init = async () => {
      if (cancelled) return;
      await startCamera(facingMode);
    };
    void init();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', handleKey, true);
      stopStream();
    };
  }, [isOpen, facingMode, startCamera, stopStream, onClose]);

  if (!isOpen) return null;

  const handleCaptureClick = () => {
    if (!videoRef.current || !streamReady) return;
    try {
      const attachment = captureVideoFrameAsAttachment(videoRef.current);
      stopStream();
      onCapture(attachment);
      onClose();
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Unable to capture photo from camera.'
      );
    }
  };

  const handleFallbackFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const attachment = await prepareImageAttachmentFromFile(file);
      stopStream();
      onCapture(attachment);
      onClose();
    } catch (err) {
      setCameraError(
        err instanceof Error ? err.message : 'Unable to process selected photo.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-stone-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Capture photo for agent chat"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-orange-400" />
            <div>
              <h3 className="text-sm font-semibold text-white">Capture Photo</h3>
              <p className="text-[11px] text-slate-400">
                Snap an asset tag, error screen, hardware part, or ticket receipt
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera capture"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative bg-black aspect-[4/3] w-full flex items-center justify-center overflow-hidden">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className={`w-full h-full object-contain ${
              cameraError ? 'hidden' : 'block'
            }`}
          />
          {starting && !cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/80 text-xs text-slate-300">
              <RefreshCw className="w-5 h-5 animate-spin text-orange-400" />
              <span>Starting camera...</span>
            </div>
          )}
          {cameraError && (
            <div className="p-6 text-center space-y-3 max-w-sm">
              <AlertCircle className="w-7 h-7 text-amber-400 mx-auto" />
              <p className="text-xs text-slate-200 leading-relaxed">{cameraError}</p>
              <button
                type="button"
                onClick={() => void startCamera(facingMode)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Camera</span>
              </button>
            </div>
          )}
        </div>

        <input
          ref={fallbackInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleFallbackFile(e)}
        />

        <div className="px-4 py-3 border-t border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setFacingMode((prev) =>
                  prev === 'environment' ? 'user' : 'environment'
                )
              }
              disabled={starting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50 transition-colors"
            >
              <SwitchCamera className="w-3.5 h-3.5" />
              <span>Flip</span>
            </button>

            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Device Camera / File</span>
            </button>
          </div>

          <button
            type="button"
            disabled={!streamReady || starting}
            onClick={handleCaptureClick}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Snap Photo</span>
          </button>
        </div>
      </div>
    </div>
  );
};
