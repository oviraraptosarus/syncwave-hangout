import { CheckCircle2, Headphones, Mic, Volume2, X } from 'lucide-react';

interface AudioFixModalProps {
  open: boolean;
  onClose: () => void;
}

export function AudioFixModal({ open, onClose }: AudioFixModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-100">
            <Volume2 className="h-5 w-5 text-violet-400" />
            Fix Google Meet Killing Music Volume
          </h2>
          <button onClick={onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 text-sm text-zinc-300">
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-1.5">
            <p className="flex items-center gap-2 font-semibold text-zinc-100">
              <Headphones className="h-4 w-4 text-emerald-400" />
              1. Stop Bluetooth Hands-Free Muffling
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              When Google Meet uses your Bluetooth headset&apos;s mic, Windows forces the headset into low-quality
              Hands-Free (HFP) mode, crushing all music. In Google Meet{' '}
              <span className="text-zinc-200 font-medium">Settings → Audio → Microphone</span>, choose your{' '}
              <span className="text-zinc-200 font-medium">Laptop/Built-in Mic</span> (keep Bluetooth headphones as Speaker only).
            </p>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-1.5">
            <p className="flex items-center gap-2 font-semibold text-zinc-100">
              <Mic className="h-4 w-4 text-violet-400" />
              2. Disable Windows 80% Call Ducking
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Press <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-200">Win + R</code>, type{' '}
              <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-200">mmsys.cpl</code>, open the{' '}
              <span className="text-zinc-200 font-medium">Communications</span> tab, select{' '}
              <span className="text-zinc-200 font-medium">Do nothing</span>, and click Apply.
            </p>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-1.5">
            <p className="flex items-center gap-2 font-semibold text-zinc-100">
              <CheckCircle2 className="h-4 w-4 text-amber-400" />
              3. Zero Screen-Share Interruption
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              SyncWave&apos;s YouTube &amp; Spotify Sync modes never touch screen sharing, so your Google Meet screen share
              stays 100% uninterrupted.
            </p>
          </div>
        </div>

        <button
          onClick={onClose}
          className="w-full rounded-xl bg-violet-600 py-2.5 text-sm font-medium text-white hover:bg-violet-500"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
