import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Siren } from 'lucide-react';
import { useAppStore } from '../stores/appStore';
import { getTrustedContactNumber } from '../contracts/safety';
import { SosSheet } from './sos';

/**
 * Always-available SOS trigger. Opens the honest SOS sheet: explicit
 * user-initiated tel: actions, offline checklist, local check-in timer.
 */
export function SosButton() {
  const navigate = useNavigate();
  const emergencyContact = useAppStore((s) => s.settings.emergencyContact);
  const [open, setOpen] = useState(false);

  // settings.emergencyContact is a user-configured number. When it differs
  // from the regional emergency default, we treat it as a trusted contact.
  const trustedContact = getTrustedContactNumber(emergencyContact);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="sos-trigger relative flex h-11 items-center justify-center gap-1 rounded-full bg-usnee-danger/15 px-3 text-sm font-bold transition-transform duration-normal ease-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus focus-visible:ring-offset-2 focus-visible:ring-offset-usnee-bg active:scale-90 motion-reduce:transform-none"
        aria-label="SOS — экстренные действия"
        aria-haspopup="dialog"
      >
        <Siren className="h-5 w-5" aria-hidden="true" /> SOS
      </button>

      <SosSheet
        open={open}
        onClose={() => setOpen(false)}
        trustedContact={trustedContact}
        onOpenSafetyHub={() => {
          setOpen(false);
          navigate('/safety');
        }}
      />
    </>
  );
}
