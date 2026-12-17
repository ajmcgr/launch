import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DigestFrequencySelect, type DigestFrequency } from '@/components/DigestFrequencySelect';
import ContinueWithRocket from '@/components/ContinueWithRocket';
import { authReturnPath } from '@/lib/authReturnPath';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { getFunnelAttribution, trackFunnelEvent } from '@/lib/funnelTracking';
import { z } from 'zod';

const authSchema = z.object({
  email: z.string().email('Invalid email address').max(255, 'Email too long'),
  password: z.string().min(6, 'Password must be at least 6 characters').max(100, 'Password too long'),
});

const Auth = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [isSignUp, setIsSignUp] = useState(
    searchParams.get('mode') === 'signup' || searchParams.get('signup') === 'true'
  );
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [isResetPassword, setIsResetPassword] = useState(searchParams.get('mode') === 'reset');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [digestFrequency, setDigestFrequency] = useState<DigestFrequency>('daily');

  // Sync isSignUp state with URL parameter
  useEffect(() => {
    setIsSignUp(searchParams.get('mode') === 'signup' || searchParams.get('signup') === 'true');
    setIsResetPassword(searchParams.get('mode') === 'reset');
  }, [searchParams]);

  // Surface OAuth errors (e.g. expired state) instead of dead-ending the user
  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const oauthError = searchParams.get('error') || hashParams.get('error');
    if (!oauthError) return;
    const description =
      searchParams.get('error_description') || hashParams.get('error_description') || '';
    const friendly = /expired|state/i.test(description)
      ? 'That sign-in attempt expired. Please try again from this browser.'
      : decodeURIComponent(description.replace(/\+/g, ' ')) || 'Sign-in failed. Please try again.';
    toast.error(friendly);
    // Clean the URL so a refresh doesn't re-show the error
    window.history.replaceState(null, '', window.location.pathname + window.location.search.replace(/[?&]error(_description)?=[^&]*/g, '').replace(/\?$/, ''));
  }, [searchParams]);

  useEffect(() => {
    const returnTo = authReturnPath(searchParams.get('returnTo'));

    // Check if user is already logged in
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session && !isResetPassword) {
        if (returnTo) {
          navigate(returnTo);
        } else {
          navigate(isSignUp ? '/submit' : '/');
        }
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsResetPassword(true);
      } else if (session && event === 'SIGNED_IN' && !isResetPassword) {
        if (returnTo) {
          navigate(returnTo);
        } else {
          navigate(isSignUp ? '/submit' : '/');
        }
      }
    });

    return () => subscription.unsubscribe();
  }, [navigate, isSignUp, isResetPassword, searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      // Validate input
      const validation = authSchema.safeParse({ email, password });
      if (!validation.success) {
        const errors = validation.error.errors.map(e => e.message).join(', ');
        toast.error(errors);
        setLoading(false);
        return;
      }

      if (isSignUp) {
        const { error } = await supabase.auth.signUp({
          email: validation.data.email.trim().toLowerCase(),
          password: validation.data.password,
          options: {
            emailRedirectTo: `${window.location.origin}${authReturnPath(searchParams.get('returnTo')) || '/submit'}`,
          },
        });

        if (error) throw error;
        trackFunnelEvent('signup_completed', { method: 'email', ...getFunnelAttribution() });
        toast.success('Successfully signed up! Please check your email to confirm.');
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: validation.data.email.trim().toLowerCase(),
          password: validation.data.password,
        });

        if (error) throw error;
        toast.success('Successfully logged in!');
      }
    } catch (error: any) {
      toast.error(error.message || `Failed to ${isSignUp ? 'sign up' : 'login'}`);
    } finally {
      setLoading(false);
    }
  };

  const handleOAuthLogin = async (provider: 'google' | 'github' | 'twitter') => {
    try {
      // Clear stale PKCE verifiers from abandoned sign-in attempts — a leftover
      // verifier is the usual cause of "expired OAuth state" errors.
      try {
        Object.keys(localStorage)
          .filter((k) => k.includes('code-verifier') || k.includes('pkce'))
          .forEach((k) => localStorage.removeItem(k));
      } catch {}
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}${authReturnPath(searchParams.get('returnTo')) || (isSignUp ? '/submit' : '/')}`,
          queryParams: provider === 'google' ? {
            prompt: 'select_account',
          } : undefined,
        },
      });

      if (error) throw error;
    } catch (error: any) {
      toast.error(error.message || `Failed to login with ${provider}`);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      // Validate email
      const emailValidation = z.string().email('Invalid email address').safeParse(email);
      if (!emailValidation.success) {
        toast.error(emailValidation.error.errors[0].message);
        setLoading(false);
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(emailValidation.data.trim().toLowerCase(), {
        redirectTo: `${window.location.origin}/auth?mode=reset`,
      });

      if (error) throw error;
      toast.success('Password reset email sent! Check your inbox.');
      setIsForgotPassword(false);
    } catch (error: any) {
      toast.error(error.message || 'Failed to send reset email');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const validation = z.string()
        .min(6, 'Password must be at least 6 characters')
        .max(100, 'Password too long')
        .safeParse(password);

      if (!validation.success) {
        toast.error(validation.error.errors[0].message);
        return;
      }
      if (password !== confirmPassword) {
        toast.error('Passwords do not match');
        return;
      }

      const { error } = await supabase.auth.updateUser({ password: validation.data });
      if (error) throw error;

      toast.success('Password updated successfully.');
      navigate('/');
    } catch (error: any) {
      toast.error(error.message || 'Failed to update password');
    } finally {
      setLoading(false);
    }
  };

  // Subscribe ALL new users to newsletter (email and OAuth signups)
  useEffect(() => {
    // Track signup intent + New Launches digest preference when on signup mode
    if (isSignUp) {
      localStorage.setItem('pendingNewsletterSignup', 'true');
      localStorage.setItem('pendingDigestFrequency', digestFrequency);
    }
  }, [isSignUp, digestFrequency]);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      // Handle newsletter subscription for new users
      if (event === 'SIGNED_IN' && session?.user?.email) {
        const isPendingSignup = localStorage.getItem('pendingNewsletterSignup') === 'true';
        const pendingFrequency = (localStorage.getItem('pendingDigestFrequency') || 'off') as DigestFrequency;
        const wantsDailyDigest = pendingFrequency === 'daily';
        const subscribedKey = `beehiiv_subscribed_${session.user.id}`;
        const alreadySubscribed = localStorage.getItem(subscribedKey) === 'true';

        // Subscribe if: pending signup OR new user (check created_at is within last 5 minutes)
        const userCreatedAt = new Date(session.user.created_at).getTime();
        const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
        const isNewUser = userCreatedAt > fiveMinutesAgo;

        if ((isPendingSignup || isNewUser) && !alreadySubscribed) {
          localStorage.removeItem('pendingNewsletterSignup');
          localStorage.removeItem('pendingDigestFrequency');
          localStorage.setItem(subscribedKey, 'true');

          // Persist the New Launches digest preference on the profile
          try {
            await (supabase.from('users') as any)
              .update({ launch_digest_frequency: pendingFrequency })
              .eq('id', session.user.id);
          } catch (error) {
            console.error('Error saving digest preference:', error);
          }

          try {
            const { error } = await supabase.functions.invoke('subscribe-to-newsletter', {
              body: { email: session.user.email, dailyDigest: wantsDailyDigest },
            });

            if (error) {
              console.error('Newsletter subscription failed:', error);
            }
          } catch (error) {
            console.error('Error subscribing to newsletter:', error);
          }

          // Also add to Resend daily digest audience (auto-add everyone)
          try {
            await supabase.functions.invoke('subscribe-to-daily-digest', { body: {} });
          } catch (error) {
            console.error('Error adding to Resend audience:', error);
          }
        }
      }
    });


    return () => subscription.unsubscribe();
  }, []);

  return (
    <div className="min-h-screen bg-background flex items-center justify-center py-12 px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl">
            {isResetPassword
              ? 'Choose a new password'
              : (isForgotPassword ? 'Reset Password' : (isSignUp ? 'Start building.' : 'Welcome back.'))}
          </CardTitle>
          <CardDescription>
            {isResetPassword
              ? 'Enter and confirm your new password.'
              : isForgotPassword
              ? 'Enter your email to receive a password reset link'
              : (isSignUp 
                ? 'Join thousands of people building their future.'
                : 'Sign in to ship your thing and see what vibe coders are building.'
              )
            }
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {!isForgotPassword && !isResetPassword && (
            <>
              <div className="space-y-3">
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => handleOAuthLogin('google')}
                  type="button"
                >
                  <svg className="mr-2 h-4 w-4" viewBox="0 0 24 24">
                    <path
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      fill="#4285F4"
                    />
                    <path
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      fill="#34A853"
                    />
                    <path
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      fill="#FBBC05"
                    />
                    <path
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      fill="#EA4335"
                    />
                  </svg>
                  Continue with Google
                </Button>

                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => handleOAuthLogin('github')}
                  type="button"
                >
                  <svg className="mr-2 h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/>
                  </svg>
                  Continue with GitHub
                </Button>

                <ContinueWithRocket returnPath={authReturnPath(searchParams.get('returnTo')) || undefined} />
              </div>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-card px-2 text-muted-foreground">
                    Or continue with email
                  </span>
                </div>
              </div>
            </>
          )}

          <form
            onSubmit={isResetPassword ? handleResetPassword : (isForgotPassword ? handleForgotPassword : handleSubmit)}
            className="space-y-4"
          >
            {!isResetPassword && <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>}
            {!isForgotPassword && (
              <div className="space-y-2">
                <Label htmlFor="password">{isResetPassword ? 'New password' : 'Password'}</Label>
                <Input
                  id="password"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                />
                {!isSignUp && !isResetPassword && (
                  <button
                    type="button"
                    onClick={() => setIsForgotPassword(true)}
                    className="text-sm text-primary hover:underline block text-right w-full"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
            )}
            {isResetPassword && (
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm new password</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={6}
                />
              </div>
            )}
            {isSignUp && !isForgotPassword && !isResetPassword && (
              <div className="rounded-lg border border-border p-3 space-y-2">
                <div>
                  <p className="text-sm font-medium text-foreground">New Launches</p>
                  <p className="text-sm text-muted-foreground">
                    Get the best new apps launching on Launch delivered to your inbox.
                  </p>
                </div>
                <DigestFrequencySelect value={digestFrequency} onChange={setDigestFrequency} />
              </div>
            )}
            <Button type="submit" className="w-full" disabled={loading}>
              {loading 
                ? (isResetPassword ? 'Updating...' : (isForgotPassword ? 'Sending...' : (isSignUp ? 'Signing up...' : 'Signing in...')))
                : (isResetPassword ? 'Update Password' : (isForgotPassword ? 'Send Reset Link' : (isSignUp ? 'Sign Up' : 'Sign In')))
              }
            </Button>
            {isForgotPassword && (
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => setIsForgotPassword(false)}
              >
                Back to sign in
              </Button>
            )}
          </form>

          {!isForgotPassword && !isResetPassword && (
            <p className="text-center text-sm text-muted-foreground">
              {isSignUp ? (
                <>
                  Already have an account?{' '}
                  <button 
                    onClick={() => setIsSignUp(false)} 
                    className="text-primary hover:underline"
                  >
                    Sign in
                  </button>
                </>
              ) : (
                <>
                  Don't have an account?{' '}
                  <button 
                    onClick={() => setIsSignUp(true)} 
                    className="text-primary hover:underline"
                  >
                    Sign up
                  </button>
                </>
              )}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default Auth;
