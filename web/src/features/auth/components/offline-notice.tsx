import { WifiOff } from 'lucide-react';

import { useOnlineStatus } from '@/hooks/use-online-status';

/** Shown while the browser reports no network. Sign-in needs the network, so say so before a submit fails. */
export function OfflineNotice() {
  const online = useOnlineStatus();
  return (
    <div role="status" data-testid="offline-notice">
      {online ? null : (
        <p className="flex items-start gap-2 rounded-md border border-warn/50 px-3.5 py-3 text-ui-sm text-fg">
          <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warn" />
          <span>You are offline. Reconnect to sign in; nothing you typed is lost.</span>
        </p>
      )}
    </div>
  );
}
