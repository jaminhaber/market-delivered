import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { authClient as adminClient, oauthClient, oauthPagePath } from './auth';
import { useAction } from './ui';

export function AuthForm({
  oauth = false,
  brand = 'Market Delivered',
}: {
  oauth?: boolean;
  brand?: string;
}) {
  const authClient = oauth ? oauthClient : adminClient;
  const params = new URLSearchParams(location.search);
  const authorization = new URLSearchParams(params);
  authorization.delete('token');
  authorization.delete('error');
  const search =
    params.has('token') || params.has('error')
      ? authorization.size
        ? '?' + authorization.toString()
        : ''
      : location.search;
  const returnTo = oauth
    ? params.has('client_id')
      ? oauthPagePath('authorize') + search
      : oauthPagePath('connect')
    : '/';
  const token = params.get('token') || '';
  const [mode, setMode] = useState<'signin' | 'forgot' | 'reset'>(
    token ? 'reset' : 'signin',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const visibilityAction = passwordVisible ? 'Hide' : 'Show';
  const VisibilityIcon = passwordVisible ? EyeOff : Eye;
  const [needsVerification, setNeedsVerification] = useState(false);
  const { act, busy, notice } = useAction();

  async function submit(event: FormEvent) {
    event.preventDefault();
    await act(
      async () => {
        const response =
          mode === 'signin'
            ? await authClient.signIn.email({ email, password })
            : mode === 'forgot'
              ? await authClient.requestPasswordReset({
                  email,
                  redirectTo:
                    location.origin +
                    (oauth ? oauthPagePath('login') + search : '/'),
                })
              : await authClient.resetPassword({
                  newPassword: password,
                  token,
                });
        if (response.error) {
          setNeedsVerification(response.error.code === 'EMAIL_NOT_VERIFIED');
          throw new Error(
            response.error.message || 'Unable to complete the request.',
          );
        }
        if (mode !== 'forgot') location.replace(returnTo);
      },
      mode === 'forgot'
        ? 'If that account exists, a reset link has been sent.'
        : 'Signed in.',
    );
  }

  function backToSignIn() {
    history.replaceState(null, '', returnTo);
    setPassword('');
    setPasswordVisible(false);
    setNeedsVerification(false);
    setMode('signin');
  }

  return (
    <section className="auth-panel">
      <h1>
        {mode === 'signin'
          ? oauth
            ? `Sign in to ${brand}`
            : 'Administrator sign in'
          : mode === 'forgot'
            ? 'Reset your password'
            : 'Choose a new password'}
      </h1>
      <p>
        {mode === 'forgot'
          ? 'Enter your account email and we’ll send you a password reset link.'
          : mode === 'reset'
            ? 'Choose a new password with 12 to 128 characters.'
            : oauth
              ? 'Connect your assistant using your existing account.'
              : 'Use your Market Delivered global administrator account.'}
      </p>
      {notice}
      {params.has('error') && (
        <p role="alert">
          This email link is invalid or expired. Request a new link.
        </p>
      )}
      <form className="auth-form" onSubmit={submit}>
        {mode !== 'reset' && (
          <label>
            Email
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
        )}
        {mode !== 'forgot' && (
          <div className="password-field">
            <label htmlFor="account-password">Password</label>
            <div className="password-input">
              <input
                id="account-password"
                type={passwordVisible ? 'text' : 'password'}
                required
                minLength={mode === 'reset' ? 12 : 1}
                maxLength={128}
                autoComplete={
                  mode === 'signin' ? 'current-password' : 'new-password'
                }
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                aria-controls="account-password"
                aria-label={`${visibilityAction} password`}
                onClick={() => setPasswordVisible((visible) => !visible)}
              >
                <VisibilityIcon
                  size={18}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                {visibilityAction}
              </button>
            </div>
          </div>
        )}
        <button type="submit" disabled={busy}>
          {mode === 'signin'
            ? 'Sign in'
            : mode === 'forgot'
              ? 'Send reset link'
              : 'Reset password'}
        </button>
      </form>
      <div className="auth-links">
        {mode === 'signin' ? (
          <button
            disabled={busy}
            onClick={() => {
              setPassword('');
              setMode('forgot');
            }}
          >
            Forgot password?
          </button>
        ) : (
          <button disabled={busy} onClick={backToSignIn}>
            Back to sign in
          </button>
        )}
        {mode === 'signin' && needsVerification && (
          <button
            disabled={busy || !email}
            onClick={() =>
              void act(async () => {
                const response = await authClient.sendVerificationEmail({
                  email,
                  callbackURL: location.origin + returnTo,
                });
                if (response.error) throw new Error(response.error.message);
              }, 'If your account needs verification, a new link has been sent.')
            }
          >
            Resend verification email
          </button>
        )}
      </div>
    </section>
  );
}
