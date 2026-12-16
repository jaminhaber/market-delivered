import { useState } from 'react';
import { rpc } from './api';
import { AdminDialog } from './AdminDialog';
import { ErrorState } from './ui';

export type Storefront = Awaited<
  ReturnType<typeof rpc.storefronts.list.query>
>[number];
export type Action = Parameters<
  typeof rpc.storefronts.change.mutate
>[0]['action'];
type Selection = { store: Storefront; action: Action };
export const labels = {
  generate: 'Generate secret',
  reveal: 'Reveal once',
  rotate: 'Rotate secret',
  revoke: 'Revoke secret',
};
export function CredentialDialog({
  store,
  action,
  done,
  refresh,
}: Selection & { done: () => void; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [copyNotice, setCopyNotice] = useState('');
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof rpc.storefronts.change.mutate>>>();
  async function confirm() {
    setBusy(true);
    try {
      // Bypass the query/mutation cache. Only this dialog holds the response.
      setResult(
        await rpc.storefronts.change.mutate({
          networkId: store.id,
          revision: store.revision,
          action,
        }),
      );
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem
          : new Error('Unable to update the credential.'),
      );
    } finally {
      setBusy(false);
      refresh();
    }
  }
  async function copy(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopyNotice('Secret copied.');
    } catch {
      setCopyNotice('Select the secret and copy it manually.');
    }
  }
  return (
    <AdminDialog
      title={result ? store.name : labels[action] + ' · ' + store.name}
      busy={busy}
      done={done}
    >
      <p className="muted">{store.frontendOrigin || store.slug}</p>
      {error ? (
        <ErrorState error={error} />
      ) : result ? (
        result.secret ? (
          <>
            <p>
              Save this one-time secret on the {store.name} server and redeploy.
              Keep it out of browser code.
            </p>
            <label>
              Network ID
              <input
                readOnly
                value={store.id}
                onFocus={(event) => event.target.select()}
              />
            </label>
            <label>
              STOREFRONT_PROXY_SECRET
              <textarea
                readOnly
                autoComplete="off"
                spellCheck={false}
                rows={3}
                value={result.secret}
                onFocus={(event) => event.target.select()}
              />
            </label>
            {result.previousExpiresAt && (
              <p>
                The previous secret works until{' '}
                {new Date(result.previousExpiresAt).toLocaleString()}.
              </p>
            )}
            <button onClick={() => void copy(result.secret!)}>
              Copy secret
            </button>
            <span role="status"> {copyNotice}</span>
          </>
        ) : (
          <p role="status">Storefront secrets revoked.</p>
        )
      ) : (
        <>
          {action === 'revoke' ? (
            <p>
              All secrets will stop working within five seconds. Visitors will
              share request limits until you deploy a new secret.
            </p>
          ) : action === 'rotate' ? (
            <p>
              You’ll see the new secret once. The new and current secrets will
              both work for 15 minutes while you redeploy. If you suspect a
              leak, revoke all secrets first.
            </p>
          ) : (
            <p>
              You can only view this secret once. Have your server settings
              ready.
            </p>
          )}
        </>
      )}
      <div className="inline-actions">
        <button className="secondary" disabled={busy} onClick={done}>
          {result || error ? 'Close' : 'Cancel'}
        </button>
        {!result && !error && (
          <button
            className={action === 'revoke' ? 'destructive' : undefined}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? 'Working…' : labels[action]}
          </button>
        )}
      </div>
    </AdminDialog>
  );
}
