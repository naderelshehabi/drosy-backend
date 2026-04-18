import { useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';

import { getSupabaseClient } from '../../lib/supabase-client';

interface AdminGateProps {
  children: ReactNode;
}

type GateState =
  | { kind: 'loading' }
  | { kind: 'missing-config' }
  | { kind: 'signed-out' }
  | { kind: 'forbidden'; session: Session }
  | { kind: 'allowed'; session: Session };

function hasAdminRole(session: Session) {
  const roles = session.user.app_metadata?.roles;

  if (Array.isArray(roles)) {
    return roles.includes('admin');
  }

  return roles === 'admin';
}

export default function AdminGate({ children }: AdminGateProps) {
  const [state, setState] = useState<GateState>({ kind: 'loading' });

  useEffect(() => {
    const client = getSupabaseClient();

    if (!client) {
      setState({ kind: 'missing-config' });
      return;
    }

    let cancelled = false;

    const sync = async () => {
      const { data } = await client.auth.getSession();
      const session = data.session;

      if (cancelled) {
        return;
      }

      if (!session) {
        setState({ kind: 'signed-out' });
        return;
      }

      setState(hasAdminRole(session) ? { kind: 'allowed', session } : { kind: 'forbidden', session });
    };

    void sync();

    const subscription = client.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        setState({ kind: 'signed-out' });
        return;
      }

      setState(hasAdminRole(session) ? { kind: 'allowed', session } : { kind: 'forbidden', session });
    });

    return () => {
      cancelled = true;
      subscription.data.subscription.unsubscribe();
    };
  }, []);

  const cardStyle = {
    border: '1px solid rgba(20, 33, 61, 0.08)',
    borderRadius: '18px',
    background: 'rgba(255, 255, 255, 0.92)',
    padding: '24px',
    boxShadow: '0 14px 40px rgba(20, 33, 61, 0.08)',
  } satisfies React.CSSProperties;

  if (state.kind === 'loading') {
    return <div style={cardStyle}>Checking admin session...</div>;
  }

  if (state.kind === 'missing-config') {
    return (
      <div style={cardStyle}>
        <h2>Supabase config missing</h2>
        <p>Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_PUBLISHABLE_KEY before using the admin UI.</p>
      </div>
    );
  }

  if (state.kind === 'signed-out') {
    return (
      <div style={cardStyle}>
        <h2>Admin sign-in required</h2>
        <p>Use Supabase Auth to sign in before creating or publishing config.</p>
        <button
          type="button"
          onClick={() => {
            const client = getSupabaseClient();
            void client?.auth.signInWithOAuth({ provider: 'google' });
          }}
          style={{ padding: '10px 14px', borderRadius: '10px', border: 'none', background: '#1d4ed8', color: '#fff' }}
        >
          Sign in with Google
        </button>
      </div>
    );
  }

  if (state.kind === 'forbidden') {
    return (
      <div style={cardStyle}>
        <h2>Admin access required</h2>
        <p>{state.session.user.email ?? 'Signed-in user'} is authenticated but does not have the admin role.</p>
      </div>
    );
  }

  return <>{children}</>;
}