import { useState, type FormEvent } from 'react';
import { rpc } from './api';
import { AdminDialog } from './AdminDialog';
import type { Storefront } from './StorefrontCredentials';
import { ErrorState } from './ui';

export function NetworkEditor({
  store,
  networks,
  done,
  saved,
}: {
  store?: Storefront;
  networks: Storefront[];
  done: () => void;
  saved: () => void;
}) {
  const [name, setName] = useState(store?.name ?? '');
  const [slug, setSlug] = useState(store?.slug);
  const [origin, setOrigin] = useState(store?.frontendOrigin ?? '');
  const [sender, setSender] = useState(store?.emailFrom ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const networkSlug =
    slug ??
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 80)
      .replace(/^-|-$/g, '');

  const emailFrom = sender.trim() || null;
  const senderChanged = emailFrom !== (store?.emailFrom ?? null);
  const unchanged = (url: string) =>
    store &&
    name.trim() === store.name &&
    networkSlug === store.slug &&
    url === (store.frontendOrigin ?? '') &&
    !senderChanged;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2)
      return setError(
        new Error('Enter at least two characters for the network name.'),
      );
    if (networks.some((n) => n.slug === networkSlug && n.id !== store?.id))
      return setError(
        new Error('This slug is already in use. Choose a different slug.'),
      );
    const url = URL.parse(origin);
    if (origin && !url)
      return setError(new Error('Enter a valid storefront URL.'));
    if (
      url &&
      (url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash ||
        !(
          url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            ['127.0.0.1', 'localhost'].includes(url.hostname))
        ))
    )
      return setError(
        new Error(
          'Enter an HTTPS address without a path, or use HTTP on localhost.',
        ),
      );
    const frontendOrigin = url?.origin;
    if (unchanged(frontendOrigin ?? '')) return done();
    setBusy(true);
    setError(null);
    try {
      if (store) {
        await rpc.networks.update.mutate({
          networkId: store.id,
          settings: {
            emailFrom: senderChanged ? emailFrom : undefined,
            name: name.trim() !== store.name ? name.trim() : undefined,
            slug: networkSlug !== store.slug ? networkSlug : undefined,
            frontendOrigin:
              frontendOrigin !== store.frontendOrigin
                ? frontendOrigin
                : undefined,
          },
        });
      } else {
        await rpc.networks.create.mutate({
          name: name.trim(),
          slug: networkSlug,
          frontendOrigin,
          emailFrom: emailFrom ?? undefined,
        });
      }
      saved();
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  }

  return (
    <AdminDialog
      title={store ? 'Edit network' : 'Add network'}
      busy={busy}
      done={done}
    >
      <form className="network-form" onSubmit={submit}>
        <div className="network-identity">
          <label>
            Network name
            <input
              required
              minLength={2}
              maxLength={150}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Slug
            <input
              required
              minLength={2}
              maxLength={80}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              title="Use lowercase letters and numbers separated by single hyphens."
              value={networkSlug}
              onChange={(e) => setSlug(e.target.value)}
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
        </div>
        <label>
          Storefront URL
          <input
            type="url"
            required={!!store?.frontendOrigin}
            placeholder="https://example.com"
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
          />
        </label>
        <div>
          <label>
            Sender email
            <input
              type="email"
              name="emailFrom"
              maxLength={254}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Verified sending address"
              pattern=".+@.+[.][a-zA-Z]{2,}"
              title="Enter a complete email address, such as name@example.com."
              value={sender}
              onChange={(event) => setSender(event.target.value)}
            />
          </label>
          {senderChanged && !emailFrom && (
            <p className="muted" role="status">
              Clearing the sender stops invitations and account emails.
            </p>
          )}
        </div>
        {store && (
          <label>
            Network ID
            <input
              readOnly
              value={store.id}
              onFocus={(e) => e.target.select()}
            />
          </label>
        )}
        {error != null && <ErrorState error={error} />}
        <div className="inline-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={done}
          >
            Cancel
          </button>
          <button disabled={busy || unchanged(origin)}>
            {busy ? 'Saving…' : store ? 'Save changes' : 'Add network'}
          </button>
        </div>
      </form>
    </AdminDialog>
  );
}
