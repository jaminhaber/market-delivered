import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ArrowLeft, LogOut, Plug, Sprout } from 'lucide-react';
import { api } from './api';
import { signOut } from './auth';
import { AuthForm } from './Account';
import { OAuthPage } from './OAuthConsent';
import { GlobalAdmin } from './GlobalAdmin';
import { McpSetupInstructions } from './McpSetupInstructions';
import { ErrorState, Loading, Panel } from './ui';

export function App() {
  return location.pathname.startsWith('/oauth/') ? <OAuthPage /> : <AdminApp />;
}

function AdminApp() {
  const me = useQuery(api.me.queryOptions());
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<unknown>(null);
  const params = new URLSearchParams(location.search);
  const accountLink = params.has('token') || params.has('error');

  const assistant = params.get('view') === 'assistant';

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
    } catch (error) {
      setSignOutError(error);
      setSigningOut(false);
    }
  }

  return (
    <>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <header className="site-header">
        <a className="brand" href="/" aria-label="Market Delivered home">
          <Sprout size={22} aria-hidden="true" />
          Market Delivered
        </a>
        {me.data && (
          <div className="account-controls">
            {me.data.globalAdmin && !accountLink && (
              <a
                className="header-link"
                href={assistant ? '/' : '?view=assistant'}
              >
                {assistant ? <ArrowLeft size={16} /> : <Plug size={16} />}
                {assistant ? 'Networks' : 'Assistant setup'}
              </a>
            )}
            <span className="account-name">{me.data.name}</span>
            <button
              className="quiet"
              aria-label={signingOut ? 'Signing out…' : 'Sign out'}
              title="Sign out"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        )}
      </header>
      <main id="content">
        {signOutError != null && <ErrorState error={signOutError} />}
        {me.isPending ? (
          <Loading />
        ) : me.isError ? (
          <ErrorState error={me.error} />
        ) : accountLink || !me.data ? (
          <div className="account-page">
            <AuthForm />
          </div>
        ) : !me.data.globalAdmin ? (
          <div className="account-page">
            <Panel title="Global administrator access required">
              <p>
                This dashboard is for Market Delivered global administrators.
                Sign out to use a different account.
              </p>
            </Panel>
          </div>
        ) : assistant ? (
          <section className="assistant-setup">
            <h1>Assistant setup</h1>
            <McpSetupInstructions />
            <a href="/oauth/connect">Manage assistant connections</a>
          </section>
        ) : (
          <GlobalAdmin />
        )}
      </main>
    </>
  );
}
