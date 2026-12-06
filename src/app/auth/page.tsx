'use client';

import React, { useState, Suspense } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import {
  validateRequired,
  validateFullName,
  validateEmail,
  validatePassword,
  validateConfirmPassword,
  validateCustomerId,
  isCustomerIdValid,
  getSafeReturnUrl,
  EMAIL_REGEX,
} from '@/lib/auth-validation';

export type AuthMode = 'login' | 'signup' | 'reset';

interface UserProfile {
  id: string;
  customerId?: string | null;
  name: string;
  email: string;
  role: string;
}

const AUTH_STORAGE_KEY = 'goodpets_customer_session';

function CautionIcon({ className = 'w-4 h-4 text-error shrink-0' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function EyeIcon({ className = 'w-5 h-5 text-on-surface-variant' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon({ className = 'w-5 h-5 text-on-surface-variant' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </svg>
  );
}

function AuthContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // 1. URL-driven mode resolution
  const modeParam = searchParams.get('mode');
  const activeMode: AuthMode =
    modeParam === 'signup' || modeParam === 'reset' ? modeParam : 'login';

  const rawReturnUrl = searchParams.get('returnUrl');
  const returnUrl = getSafeReturnUrl(rawReturnUrl);

  // Helper to switch mode query parameter without full-page reload
  const navigateToMode = (newMode: AuthMode) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('mode', newMode);
    router.push(`${pathname}?${params.toString()}`);
  };

  const getModeHref = (newMode: AuthMode) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('mode', newMode);
    return `${pathname}?${params.toString()}`;
  };

  // ----------------------------------------------------
  // Form States: Login
  // ----------------------------------------------------
  const [loginEmail, setLoginEmail] = useState('');
  const [loginCustomerId, setLoginCustomerId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginErrors, setLoginErrors] = useState<{ email?: string; customerId?: string; password?: string }>({});
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginServerError, setLoginServerError] = useState<string | null>(null);
  const [loginSuccessMsg, setLoginSuccessMsg] = useState<string | null>(null);

  const handleLoginEmailBlur = () => {
    const err = validateRequired(loginEmail);
    if (err) {
      setLoginErrors((prev) => ({ ...prev, email: err }));
    } else if (EMAIL_REGEX.test(loginEmail.trim())) {
      setLoginErrors((prev) => ({ ...prev, email: undefined }));
    } else if (loginErrors.email === 'This field must not be empty') {
      setLoginErrors((prev) => ({ ...prev, email: undefined }));
    }
  };

  const handleLoginEmailChange = (val: string) => {
    setLoginEmail(val);
    if (loginErrors.email) {
      if (val.trim() && EMAIL_REGEX.test(val.trim())) {
        setLoginErrors((prev) => ({ ...prev, email: undefined }));
      } else if (loginErrors.email === 'This field must not be empty' && val.trim()) {
        setLoginErrors((prev) => ({ ...prev, email: undefined }));
      }
    }
  };

  const handleLoginCustomerIdBlur = () => {
    const err = validateCustomerId(loginCustomerId);
    if (err) {
      setLoginErrors((prev) => ({ ...prev, customerId: err }));
    } else {
      setLoginErrors((prev) => ({ ...prev, customerId: undefined }));
    }
  };

  const handleLoginCustomerIdChange = (val: string) => {
    setLoginCustomerId(val);
    if (loginErrors.customerId) {
      if (validateCustomerId(val) === undefined) {
        setLoginErrors((prev) => ({ ...prev, customerId: undefined }));
      } else if (loginErrors.customerId === 'This field must not be empty' && val.trim()) {
        setLoginErrors((prev) => ({ ...prev, customerId: undefined }));
      }
    }
  };

  const handleLoginPasswordBlur = () => {
    const err = validateRequired(loginPassword);
    if (err) {
      setLoginErrors((prev) => ({ ...prev, password: err }));
    } else {
      setLoginErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  const handleLoginPasswordChange = (val: string) => {
    setLoginPassword(val);
    if (val && loginErrors.password) {
      setLoginErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginServerError(null);
    setLoginSuccessMsg(null);

    const errors: { email?: string; customerId?: string; password?: string } = {};
    const emailErr = validateEmail(loginEmail);
    if (emailErr) {
      errors.email = emailErr;
    }

    const customerIdErr = validateRequired(loginCustomerId);
    if (customerIdErr) {
      errors.customerId = customerIdErr;
    }

    const passwordErr = validateRequired(loginPassword);
    if (passwordErr) {
      errors.password = passwordErr;
    }

    if (Object.keys(errors).length > 0) {
      setLoginErrors(errors);
      return;
    }

    // Underlying 4-digit validation: generic authentication error on failure
    if (!isCustomerIdValid(loginCustomerId)) {
      setLoginServerError('Invalid Customer ID or password.');
      return;
    }

    setLoginErrors({});
    setLoginLoading(true);

    try {
      const res = await fetch('/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: loginEmail.trim().toLowerCase(),
          customerId: loginCustomerId.trim(),
          password: loginPassword,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setLoginLoading(false);
        if (res.status === 403 || data.code === 'EMAIL_NOT_VERIFIED') {
          setLoginServerError(
            data.error || 'Verify your email first. Please check your inbox and verify your email before signing in.'
          );
        } else {
          setLoginServerError(data.error || 'Invalid Customer ID or password.');
        }
        return;
      }

      setLoginLoading(false);
      const loggedUser: UserProfile = {
        id: data.user.id,
        customerId: data.user.customerId,
        name: data.user.name || loginEmail.trim().split('@')[0],
        email: data.user.email,
        role: data.user.role,
      };

      if (typeof window !== 'undefined') {
        sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(loggedUser));
      }

      setLoginSuccessMsg('Signed in successfully! Redirecting...');
      setTimeout(() => {
        router.push(returnUrl);
      }, 600);
    } catch {
      setLoginLoading(false);
      setLoginServerError('Unable to connect to the server. Please check your connection and try again.');
    }
  };

  // ----------------------------------------------------
  // Form States: Signup
  // ----------------------------------------------------
  const [signUpName, setSignUpName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [signUpConfirmPassword, setSignUpConfirmPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showSignUpConfirmPassword, setShowSignUpConfirmPassword] = useState(false);
  const [signUpAgreeToTerms, setSignUpAgreeToTerms] = useState(false);
  const [showPasswordHint, setShowPasswordHint] = useState(false);
  const [signUpErrors, setSignUpErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
    terms?: string;
  }>({});
  const [signUpLoading, setSignUpLoading] = useState(false);
  const [signUpServerError, setSignUpServerError] = useState<string | null>(null);
  const [signUpSuccessMsg, setSignUpSuccessMsg] = useState<string | null>(null);
  const [signUpVerificationPending, setSignUpVerificationPending] = useState(false);
  const [signUpRegisteredEmail, setSignUpRegisteredEmail] = useState('');

  const handleSignUpNameChange = (val: string) => {
    setSignUpName(val);
    if (signUpErrors.name) {
      const err = validateFullName(val);
      if (!err) {
        setSignUpErrors((prev) => ({ ...prev, name: undefined }));
      }
    }
  };

  const handleSignUpNameBlur = () => {
    const err = validateFullName(signUpName);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, name: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, name: undefined }));
    }
  };

  const handleSignUpEmailChange = (val: string) => {
    setSignUpEmail(val);
    if (signUpErrors.email) {
      if (val.trim() && EMAIL_REGEX.test(val.trim())) {
        setSignUpErrors((prev) => ({ ...prev, email: undefined }));
      } else if (signUpErrors.email === 'This field must not be empty' && val.trim()) {
        setSignUpErrors((prev) => ({ ...prev, email: undefined }));
      }
    }
  };

  const handleSignUpEmailBlur = () => {
    const trimmed = signUpEmail.trim();
    if (!trimmed) {
      setSignUpErrors((prev) => ({ ...prev, email: 'This field must not be empty' }));
    } else if (!EMAIL_REGEX.test(trimmed)) {
      setSignUpErrors((prev) => ({ ...prev, email: 'Enter a valid email address' }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, email: undefined }));
    }
  };

  const handleSignUpPasswordChange = (val: string) => {
    setSignUpPassword(val);
    if (!showPasswordHint && val.length > 0) {
      setShowPasswordHint(true);
    }
    if (signUpErrors.password) {
      if (val.length >= 8) {
        setSignUpErrors((prev) => ({ ...prev, password: undefined }));
      }
    }
    if (signUpConfirmPassword && signUpErrors.confirmPassword) {
      if (val === signUpConfirmPassword) {
        setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
      }
    }
  };

  const handleSignUpPasswordBlur = () => {
    const err = validatePassword(signUpPassword);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, password: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  const handleSignUpConfirmPasswordChange = (val: string) => {
    setSignUpConfirmPassword(val);
    if (signUpErrors.confirmPassword) {
      if (val === signUpPassword) {
        setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
      }
    }
  };

  const handleSignUpConfirmPasswordBlur = () => {
    const err = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, confirmPassword: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
    }
  };

  // Sign-up validity computations
  const isNameValid = validateFullName(signUpName) === undefined;
  const isEmailValid = signUpEmail.trim().length > 0 && EMAIL_REGEX.test(signUpEmail.trim());
  const isPasswordValid = signUpPassword.length >= 8;
  const isConfirmPasswordValid = signUpConfirmPassword.length > 0 && signUpConfirmPassword === signUpPassword;

  const areAllSignUpFieldsValid = isNameValid && isEmailValid && isPasswordValid && isConfirmPasswordValid;
  const isSignUpFormValid = areAllSignUpFieldsValid && signUpAgreeToTerms;

  const handleDisabledSignUpClick = () => {
    const errors: typeof signUpErrors = {};
    const nameErr = validateFullName(signUpName);
    if (nameErr) errors.name = nameErr;

    const emailErr = validateEmail(signUpEmail);
    if (emailErr) errors.email = emailErr;

    const passwordErr = validatePassword(signUpPassword);
    if (passwordErr) errors.password = passwordErr;

    const confirmErr = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (confirmErr) errors.confirmPassword = confirmErr;

    if (!signUpAgreeToTerms) {
      errors.terms = 'You must agree to the Terms and Conditions to create an account.';
    }

    if (Object.keys(errors).length > 0) {
      setSignUpErrors((prev) => ({ ...prev, ...errors }));
    }
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignUpServerError(null);
    setSignUpSuccessMsg(null);

    const errors: typeof signUpErrors = {};
    const nameErr = validateFullName(signUpName);
    if (nameErr) errors.name = nameErr;

    const emailErr = validateEmail(signUpEmail);
    if (emailErr) errors.email = emailErr;

    const passwordErr = validatePassword(signUpPassword);
    if (passwordErr) errors.password = passwordErr;

    const confirmErr = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (confirmErr) errors.confirmPassword = confirmErr;

    if (!signUpAgreeToTerms) {
      errors.terms = 'You must agree to the Terms and Conditions to create an account.';
    }

    if (Object.keys(errors).length > 0) {
      setSignUpErrors(errors);
      return;
    }

    setSignUpErrors({});
    setSignUpLoading(true);

    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: signUpName.trim(),
          email: signUpEmail.trim().toLowerCase(),
          password: signUpPassword,
          confirmPassword: signUpConfirmPassword,
          agreeToTerms: signUpAgreeToTerms,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setSignUpLoading(false);
        setSignUpServerError(data.error || 'Failed to create account. Please check your details.');
        return;
      }

      setSignUpLoading(false);
      setSignUpVerificationPending(true);
      setSignUpRegisteredEmail(signUpEmail.trim().toLowerCase());
      setSignUpServerError(null);
      setSignUpSuccessMsg(null);
    } catch {
      setSignUpLoading(false);
      setSignUpServerError('Unable to connect to the server. Please check your connection and try again.');
    }
  };

  // ----------------------------------------------------
  // Form States: Reset Password
  // ----------------------------------------------------
  const initialResetEmail = searchParams.get('email') || '';
  const initialResetCode = (searchParams.get('code') || '').replace(/\D/g, '').slice(0, 6);
  const [resetStep, setResetStep] = useState<'request' | 'complete' | 'done'>(
    initialResetCode.length === 6 ? 'complete' : 'request'
  );
  const [resetEmail, setResetEmail] = useState(initialResetEmail);
  const [resetCode, setResetCode] = useState(initialResetCode);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetNewPassword, setShowResetNewPassword] = useState(false);
  const [showResetConfirmPassword, setShowResetConfirmPassword] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetFieldErrors, setResetFieldErrors] = useState<{
    email?: string;
    code?: string;
    password?: string;
    confirmPassword?: string;
  }>({});

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = resetEmail.trim().toLowerCase();
    const emailValidation = validateEmail(trimmed);
    if (emailValidation) {
      setResetError(emailValidation);
      return;
    }

    setResetLoading(true);
    setResetError(null);
    setResetNotice(null);

    try {
      const res = await fetch('/api/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ email: trimmed }),
      });

      const data = await res.json().catch(() => ({}));
      setResetLoading(false);

      if (!res.ok) {
        setResetError(
          data.error || 'Unable to process password reset request. Please try again.'
        );
        return;
      }

      setResetEmail(trimmed);
      setResetNotice(
        data.message ||
          'If an active account exists for this email address, a 6-digit password reset code has been sent.'
      );
      setResetStep('complete');
    } catch {
      setResetLoading(false);
      setResetError(
        'Unable to connect to the server. Please check your connection and try again.'
      );
    }
  };

  const handleResetCompleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);

    const cleanEmail = resetEmail.trim().toLowerCase();
    const cleanCode = resetCode.trim();
    const cleanPassword = resetNewPassword.trim();
    const cleanConfirm = resetConfirmPassword.trim();

    const errors: {
      email?: string;
      code?: string;
      password?: string;
      confirmPassword?: string;
    } = {};

    const emailErr = validateEmail(cleanEmail);
    if (emailErr) errors.email = emailErr;

    if (!/^\d{6}$/.test(cleanCode)) {
      errors.code = 'Please enter the 6-digit reset code from your email.';
    }

    const passwordErr = validatePassword(cleanPassword);
    if (passwordErr) errors.password = passwordErr;

    const confirmErr = validateConfirmPassword(cleanConfirm, cleanPassword);
    if (confirmErr) errors.confirmPassword = confirmErr;

    if (Object.keys(errors).length > 0) {
      setResetFieldErrors(errors);
      return;
    }

    setResetFieldErrors({});
    setResetLoading(true);

    try {
      const res = await fetch('/api/auth/password-reset/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          email: cleanEmail,
          code: cleanCode,
          password: cleanPassword,
          confirmPassword: cleanConfirm,
        }),
      });

      const data = await res.json().catch(() => ({}));
      setResetLoading(false);

      if (!res.ok || !data.success) {
        setResetError(
          data.error || 'Unable to reset password. Please check your reset code and try again.'
        );
        return;
      }

      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }

      setResetNewPassword('');
      setResetConfirmPassword('');
      setResetCode('');
      setResetNotice(
        data.message ||
          'Your password has been reset and all active sessions have been signed out. Please sign in with your new password.'
      );
      setResetStep('done');
    } catch {
      setResetLoading(false);
      setResetError(
        'Unable to connect to the server. Please check your connection and try again.'
      );
    }
  };

  return (
    <div className="w-full max-w-md mx-auto">
      {/* Brand Header */}
      <div className="text-center mb-8">
        <Link
          href="/"
          className="inline-block p-1 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Image
            src="/images/logo.svg"
            alt="Good Pets"
            width={160}
            height={37}
            priority
            className="h-10 w-auto mx-auto object-contain"
          />
        </Link>
        <h1 className="type-headline-large font-bold text-on-surface mt-6">
          {activeMode === 'login'
            ? 'Sign In'
            : activeMode === 'signup'
            ? 'Create Account'
            : 'Reset Password'}
        </h1>
        <p className="type-body-medium text-on-surface-variant mt-2">
          {activeMode === 'login'
            ? 'Access your pet profiles and booking reservations.'
            : activeMode === 'signup'
            ? 'Join Good Pets to book grooming, daycare, and boarding in Lagos.'
            : 'Password recovery for your Good Pets account.'}
        </p>
      </div>

      {/* Main Container Card */}
      <div className="bg-surface rounded-2xl border border-outline-variant p-6 sm:p-8 shadow-soft space-y-6">
        {/* Mode Selector Tabs (Login vs Signup) */}
        {activeMode !== 'reset' && (
          <div className="flex rounded-full bg-surface-container-high p-1 border border-outline-variant">
            <Link
              href={getModeHref('login')}
              scroll={false}
              aria-current={activeMode === 'login' ? 'page' : undefined}
              className={`flex-1 py-2 text-center text-xs sm:text-sm font-bold rounded-full transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                activeMode === 'login'
                  ? 'bg-surface text-on-surface shadow-soft'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Sign In
            </Link>
            <Link
              href={getModeHref('signup')}
              scroll={false}
              aria-current={activeMode === 'signup' ? 'page' : undefined}
              className={`flex-1 py-2 text-center text-xs sm:text-sm font-bold rounded-full transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                activeMode === 'signup'
                  ? 'bg-surface text-on-surface shadow-soft'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Create Account
            </Link>
          </div>
        )}

        {/* =========================================================================
            MODE 1: SIGN IN FORM
            ========================================================================= */}
        {activeMode === 'login' && (
          <div className="space-y-4">
            {loginSuccessMsg && (
              <div
                role="status"
                aria-live="polite"
                className="bg-success-container text-on-success-container p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2"
              >
                <span aria-hidden="true">✓</span>
                <span>{loginSuccessMsg}</span>
              </div>
            )}
            {loginServerError && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-error-container text-on-error-container p-3.5 rounded-xl text-xs font-semibold flex items-start gap-2.5"
              >
                <span aria-hidden="true" className="shrink-0 mt-0.5">⚠️</span>
                <div className="space-y-1">
                  <div>{loginServerError}</div>
                  {loginServerError.includes('Verify your email') && (
                    <p className="font-normal text-on-error-container/90">
                      Check your inbox for your verification link. (Resending verification emails will be available in Stage 6.)
                    </p>
                  )}
                </div>
              </div>
            )}

            <form noValidate onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-login-email"
                >
                  Email Address
                </label>
                <input
                  id="auth-login-email"
                  type="email"
                  value={loginEmail}
                  onChange={(e) => handleLoginEmailChange(e.target.value)}
                  onBlur={handleLoginEmailBlur}
                  placeholder="name@example.com"
                  autoComplete="email"
                  aria-invalid={!!loginErrors.email}
                  aria-describedby={loginErrors.email ? 'auth-login-email-error' : undefined}
                  className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                    loginErrors.email ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                  }`}
                />
                {loginErrors.email && (
                  <div
                    id="auth-login-email-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{loginErrors.email}</span>
                  </div>
                )}
              </div>

              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-login-customer-id"
                >
                  Customer ID
                </label>
                <input
                  id="auth-login-customer-id"
                  type="text"
                  inputMode="numeric"
                  value={loginCustomerId}
                  onChange={(e) => handleLoginCustomerIdChange(e.target.value)}
                  onBlur={handleLoginCustomerIdBlur}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                    }
                  }}
                  autoComplete="off"
                  aria-invalid={!!loginErrors.customerId}
                  aria-describedby={loginErrors.customerId ? 'auth-login-customer-id-error' : undefined}
                  className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                    loginErrors.customerId ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                  }`}
                />
                {loginErrors.customerId && (
                  <div
                    id="auth-login-customer-id-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{loginErrors.customerId}</span>
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    className="block type-label-medium font-bold text-on-surface"
                    htmlFor="auth-login-password"
                  >
                    Password
                  </label>
                  <Link
                    href={getModeHref('reset')}
                    scroll={false}
                    onClick={() => {
                      setResetStep('request');
                      setResetError(null);
                      setResetNotice(null);
                      setResetCode('');
                      setResetNewPassword('');
                      setResetConfirmPassword('');
                      setResetFieldErrors({});
                    }}
                    className="text-xs font-semibold text-primary hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <input
                    id="auth-login-password"
                    type={showLoginPassword ? 'text' : 'password'}
                    value={loginPassword}
                    onChange={(e) => handleLoginPasswordChange(e.target.value)}
                    onBlur={handleLoginPasswordBlur}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    aria-invalid={!!loginErrors.password}
                    aria-describedby={loginErrors.password ? 'auth-login-password-error' : undefined}
                    className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      loginErrors.password ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                  >
                    {showLoginPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {loginErrors.password && (
                  <div
                    id="auth-login-password-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{loginErrors.password}</span>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={loginLoading}
                className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed mt-2"
              >
                {loginLoading ? (
                  <span className="flex items-center gap-2">
                    <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        fill="none"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8v8H4z"
                      />
                    </svg>
                    Signing in...
                  </span>
                ) : (
                  <span>Sign In</span>
                )}
              </button>
            </form>

            <div className="pt-4 border-t border-outline-variant/60 text-center">
              <p className="type-body-medium text-xs text-on-surface-variant">
                Don&apos;t have an account?{' '}
                <Link
                  href={getModeHref('signup')}
                  scroll={false}
                  className="font-bold text-primary hover:underline"
                >
                  Create an account
                </Link>
              </p>
            </div>
          </div>
        )}

        {/* =========================================================================
            MODE 2: SIGN UP FORM
            ========================================================================= */}
        {activeMode === 'signup' && (
          signUpVerificationPending ? (
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-6 shadow-soft text-center animate-fadeIn">
              <div className="w-14 h-14 rounded-full bg-secondary-container text-on-secondary-container flex items-center justify-center mx-auto">
                <svg
                  className="w-8 h-8 text-secondary"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                  <polyline points="22,6 12,13 2,6" />
                </svg>
              </div>

              <div className="space-y-2">
                <h2 className="type-title-large font-bold text-on-surface">
                  Check your email for your verification code
                </h2>
                <p className="type-body-medium text-on-surface-variant leading-relaxed">
                  We&apos;ve sent a six-digit verification code to{' '}
                  <span className="font-bold text-on-surface">{signUpRegisteredEmail}</span>.
                </p>
                <p className="type-body-medium text-on-surface-variant text-xs leading-relaxed">
                  Please enter this code on the verification screen to activate your account. Once verified, you will be able to sign in using your Customer ID and password.
                </p>
              </div>

              <div className="bg-surface-container rounded-xl p-4 text-xs text-on-surface-variant text-left space-y-1.5 border border-outline-variant/60">
                <div className="font-bold text-on-surface flex items-center gap-1.5">
                  <span className="text-primary text-sm leading-none" aria-hidden="true">🔒</span>
                  <span>Verification details</span>
                </div>
                <ul className="list-disc list-inside space-y-1 text-on-surface-variant pl-1">
                  <li>Verification codes are valid for <strong>10 minutes</strong>.</li>
                  <li>Each code is single-use and invalidates immediately after verification.</li>
                  <li>Never share your verification code with anyone.</li>
                </ul>
              </div>

              <div className="space-y-3 pt-2">
                <Link
                  href={`/auth/verify?email=${encodeURIComponent(signUpRegisteredEmail)}&returnUrl=${encodeURIComponent(returnUrl)}`}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all text-center cursor-pointer"
                >
                  Enter Verification Code
                </Link>

                <Link
                  href={getModeHref('login')}
                  className="type-label-medium w-full inline-flex items-center justify-center text-on-surface-variant hover:text-primary transition-colors py-2 text-center"
                >
                  Return to Sign In
                </Link>

                <button
                  type="button"
                  onClick={() => {
                    setSignUpVerificationPending(false);
                    setSignUpServerError(null);
                  }}
                  className="type-label-medium w-full inline-flex items-center justify-center text-on-surface-variant/80 hover:text-primary transition-colors py-1 text-center text-xs"
                >
                  Use a different email address
                </button>
              </div>
            </div>
          ) : (
          <div className="space-y-4">
            {signUpSuccessMsg && (
              <div
                role="status"
                aria-live="polite"
                className="bg-success-container text-on-success-container p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2"
              >
                <span aria-hidden="true">✓</span>
                <span>{signUpSuccessMsg}</span>
              </div>
            )}
            {signUpServerError && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-error-container text-on-error-container p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2"
              >
                <span aria-hidden="true">⚠️</span>
                <span>{signUpServerError}</span>
              </div>
            )}

            <form noValidate onSubmit={handleSignUpSubmit} className="space-y-4">
              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-signup-name"
                >
                  Full Name
                </label>
                <input
                  id="auth-signup-name"
                  type="text"
                  value={signUpName}
                  onChange={(e) => handleSignUpNameChange(e.target.value)}
                  onBlur={handleSignUpNameBlur}
                  placeholder="e.g. Juliet Ogunleye"
                  autoComplete="name"
                  aria-invalid={!!signUpErrors.name}
                  aria-describedby={signUpErrors.name ? 'auth-signup-name-error' : undefined}
                  className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                    signUpErrors.name ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                  }`}
                />
                {signUpErrors.name && (
                  <div
                    id="auth-signup-name-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{signUpErrors.name}</span>
                  </div>
                )}
              </div>

              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-signup-email"
                >
                  Email Address
                </label>
                <input
                  id="auth-signup-email"
                  type="email"
                  value={signUpEmail}
                  onChange={(e) => handleSignUpEmailChange(e.target.value)}
                  onBlur={handleSignUpEmailBlur}
                  placeholder="name@example.com"
                  autoComplete="email"
                  aria-invalid={!!signUpErrors.email}
                  aria-describedby={signUpErrors.email ? 'auth-signup-email-error' : undefined}
                  className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                    signUpErrors.email ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                  }`}
                />
                {signUpErrors.email && (
                  <div
                    id="auth-signup-email-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{signUpErrors.email}</span>
                  </div>
                )}
              </div>

              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-signup-password"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="auth-signup-password"
                    type={showSignUpPassword ? 'text' : 'password'}
                    value={signUpPassword}
                    onChange={(e) => handleSignUpPasswordChange(e.target.value)}
                    onBlur={handleSignUpPasswordBlur}
                    placeholder="At least 8 characters"
                    autoComplete="new-password"
                    aria-invalid={!!signUpErrors.password}
                    aria-describedby={
                      [
                        showPasswordHint ? 'auth-signup-password-hint' : '',
                        signUpErrors.password ? 'auth-signup-password-error' : '',
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signUpErrors.password
                        ? 'border-error ring-1 ring-error focus:ring-error'
                        : 'border-outline-variant'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignUpPassword((prev) => !prev)}
                    aria-label={showSignUpPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                  >
                    {showSignUpPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {showPasswordHint && (
                  <p id="auth-signup-password-hint" className="type-body-small text-on-surface-variant mt-1">
                    Password must be at least 8 characters.
                  </p>
                )}
                {signUpErrors.password && (
                  <div
                    id="auth-signup-password-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{signUpErrors.password}</span>
                  </div>
                )}
              </div>

              <div>
                <label
                  className="block type-label-medium font-bold text-on-surface mb-1"
                  htmlFor="auth-signup-confirm-password"
                >
                  Confirm Password
                </label>
                <div className="relative">
                  <input
                    id="auth-signup-confirm-password"
                    type={showSignUpConfirmPassword ? 'text' : 'password'}
                    value={signUpConfirmPassword}
                    onChange={(e) => handleSignUpConfirmPasswordChange(e.target.value)}
                    onBlur={handleSignUpConfirmPasswordBlur}
                    placeholder="Re-enter your password"
                    autoComplete="new-password"
                    aria-invalid={!!signUpErrors.confirmPassword}
                    aria-describedby={
                      signUpErrors.confirmPassword ? 'auth-signup-confirm-password-error' : undefined
                    }
                    className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signUpErrors.confirmPassword
                        ? 'border-error ring-1 ring-error focus:ring-error'
                        : 'border-outline-variant'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignUpConfirmPassword((prev) => !prev)}
                    aria-label={showSignUpConfirmPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                  >
                    {showSignUpConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {signUpErrors.confirmPassword && (
                  <div
                    id="auth-signup-confirm-password-error"
                    role="alert"
                    className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                  >
                    <CautionIcon />
                    <span>{signUpErrors.confirmPassword}</span>
                  </div>
                )}
              </div>

              {/* Terms and Conditions Acceptance Checkbox */}
              <div>
                <div className="flex items-start gap-3 mt-1">
                  <div className="flex items-center h-5 mt-0.5">
                    <input
                      id="auth-signup-terms"
                      type="checkbox"
                      checked={signUpAgreeToTerms}
                      onChange={(e) => {
                        setSignUpAgreeToTerms(e.target.checked);
                        if (signUpErrors.terms) {
                          setSignUpErrors((prev) => ({ ...prev, terms: undefined }));
                        }
                      }}
                      aria-invalid={!!signUpErrors.terms}
                      aria-describedby={signUpErrors.terms ? 'auth-signup-terms-error' : undefined}
                      className={`h-4 w-4 rounded border text-primary focus:ring-2 focus:ring-primary focus:outline-none cursor-pointer transition-colors ${
                        signUpErrors.terms
                          ? 'border-error ring-1 ring-error'
                          : 'border-outline-variant'
                      }`}
                    />
                  </div>
                  <div className="type-body-medium text-xs text-on-surface leading-normal select-none">
                    <label
                      htmlFor="auth-signup-terms"
                      className="cursor-pointer"
                    >
                      I agree to the{' '}
                    </label>
                    <a
                      href="/terms"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-bold text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                    >
                      Terms and Conditions
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                    .
                  </div>
                </div>
                {signUpErrors.terms && (
                  <div
                    id="auth-signup-terms-error"
                    role="alert"
                    className="flex items-center gap-1.5 text-xs text-error mt-1.5 font-semibold"
                  >
                    <CautionIcon />
                    <span>{signUpErrors.terms}</span>
                  </div>
                )}
              </div>

              <div
                onClick={() => {
                  if (!isSignUpFormValid && !signUpLoading) {
                    handleDisabledSignUpClick();
                  }
                }}
                className={`w-full mt-2 ${!isSignUpFormValid ? 'cursor-not-allowed' : ''}`}
              >
                <button
                  type="submit"
                  disabled={!isSignUpFormValid || signUpLoading}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed disabled:pointer-events-none"
                >
                  {signUpLoading ? (
                    <span className="flex items-center gap-2">
                      <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                          fill="none"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8v8H4z"
                        />
                      </svg>
                      Creating account...
                    </span>
                  ) : (
                    <span>Create Account</span>
                  )}
                </button>
              </div>
            </form>

            <div className="pt-4 border-t border-outline-variant/60 text-center">
              <p className="type-body-medium text-xs text-on-surface-variant">
                Already have an account?{' '}
                <Link
                  href={getModeHref('login')}
                  scroll={false}
                  className="font-bold text-primary hover:underline"
                >
                  Sign in here
                </Link>
              </p>
            </div>
          </div>
          )
        )}

        {/* =========================================================================
            MODE 3: PASSWORD RESET FORM
            ========================================================================= */}
        {activeMode === 'reset' && (
          <div className="space-y-4">
            {resetNotice && (
              <div
                role="status"
                aria-live="polite"
                className="bg-success-container/70 border border-primary/30 text-on-success-container p-4 rounded-xl text-xs font-semibold leading-relaxed"
              >
                {resetNotice}
              </div>
            )}

            {resetError && (
              <div
                role="alert"
                className="p-3 rounded-xl border border-error/40 bg-error-container/20 text-xs text-error font-semibold flex items-start gap-2"
              >
                <CautionIcon />
                <span>{resetError}</span>
              </div>
            )}

            {resetStep === 'done' ? (
              <div className="space-y-4">
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  For your security, every active session on all browsers and devices has been signed out. Use your new password to sign in again.
                </p>
                <Link
                  href={getModeHref('login')}
                  scroll={false}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all text-center cursor-pointer"
                >
                  Sign In with New Password
                </Link>
              </div>
            ) : resetStep === 'complete' ? (
              <form noValidate onSubmit={handleResetCompleteSubmit} className="space-y-4">
                <div>
                  <label
                    className="block type-label-medium font-bold text-on-surface mb-1"
                    htmlFor="auth-reset-complete-email"
                  >
                    Email Address
                  </label>
                  <input
                    id="auth-reset-complete-email"
                    type="email"
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      if (resetFieldErrors.email) {
                        setResetFieldErrors((prev) => ({ ...prev, email: undefined }));
                      }
                      if (resetError) setResetError(null);
                    }}
                    placeholder="name@example.com"
                    autoComplete="email"
                    aria-invalid={!!resetFieldErrors.email}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      resetFieldErrors.email ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {resetFieldErrors.email && (
                    <div role="alert" className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold">
                      <CautionIcon />
                      <span>{resetFieldErrors.email}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    className="block type-label-medium font-bold text-on-surface mb-1"
                    htmlFor="auth-reset-code"
                  >
                    6-Digit Reset Code
                  </label>
                  <input
                    id="auth-reset-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={resetCode}
                    onChange={(e) => {
                      setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                      if (resetFieldErrors.code) {
                        setResetFieldErrors((prev) => ({ ...prev, code: undefined }));
                      }
                      if (resetError) setResetError(null);
                    }}
                    placeholder="123456"
                    autoComplete="one-time-code"
                    aria-invalid={!!resetFieldErrors.code}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium font-mono tracking-widest bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      resetFieldErrors.code ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {resetFieldErrors.code && (
                    <div role="alert" className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold">
                      <CautionIcon />
                      <span>{resetFieldErrors.code}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    className="block type-label-medium font-bold text-on-surface mb-1"
                    htmlFor="auth-reset-new-password"
                  >
                    New Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-reset-new-password"
                      type={showResetNewPassword ? 'text' : 'password'}
                      value={resetNewPassword}
                      onChange={(e) => {
                        setResetNewPassword(e.target.value);
                        if (resetFieldErrors.password) {
                          setResetFieldErrors((prev) => ({ ...prev, password: undefined }));
                        }
                        if (resetError) setResetError(null);
                      }}
                      placeholder="Minimum 8 characters"
                      autoComplete="new-password"
                      aria-invalid={!!resetFieldErrors.password}
                      className={`w-full px-3.5 py-2.5 pr-10 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                        resetFieldErrors.password ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetNewPassword((prev) => !prev)}
                      aria-label={showResetNewPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md hover:bg-surface-container-low focus:outline-none"
                    >
                      {showResetNewPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                  {resetFieldErrors.password && (
                    <div role="alert" className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold">
                      <CautionIcon />
                      <span>{resetFieldErrors.password}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    className="block type-label-medium font-bold text-on-surface mb-1"
                    htmlFor="auth-reset-confirm-password"
                  >
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-reset-confirm-password"
                      type={showResetConfirmPassword ? 'text' : 'password'}
                      value={resetConfirmPassword}
                      onChange={(e) => {
                        setResetConfirmPassword(e.target.value);
                        if (resetFieldErrors.confirmPassword) {
                          setResetFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                        }
                        if (resetError) setResetError(null);
                      }}
                      placeholder="Re-enter your new password"
                      autoComplete="new-password"
                      aria-invalid={!!resetFieldErrors.confirmPassword}
                      className={`w-full px-3.5 py-2.5 pr-10 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                        resetFieldErrors.confirmPassword ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetConfirmPassword((prev) => !prev)}
                      aria-label={showResetConfirmPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md hover:bg-surface-container-low focus:outline-none"
                    >
                      {showResetConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                  {resetFieldErrors.confirmPassword && (
                    <div role="alert" className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold">
                      <CautionIcon />
                      <span>{resetFieldErrors.confirmPassword}</span>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={resetLoading}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all cursor-pointer disabled:opacity-50"
                >
                  {resetLoading ? 'Resetting Password...' : 'Reset Password'}
                </button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setResetStep('request');
                      setResetError(null);
                      setResetFieldErrors({});
                    }}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Need a new reset code? Request again
                  </button>
                </div>
              </form>
            ) : (
              <form noValidate onSubmit={handleResetSubmit} className="space-y-4">
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  Enter your account email address to receive a single-use 6-digit password reset code (valid for 10 minutes).
                </p>

                <div>
                  <label
                    className="block type-label-medium font-bold text-on-surface mb-1"
                    htmlFor="auth-reset-email"
                  >
                    Email Address
                  </label>
                  <input
                    id="auth-reset-email"
                    type="email"
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      if (resetError) setResetError(null);
                    }}
                    placeholder="name@example.com"
                    autoComplete="email"
                    aria-invalid={!!resetError}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      resetError ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                </div>

                <button
                  type="submit"
                  disabled={resetLoading}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all cursor-pointer mt-2 disabled:opacity-50"
                >
                  {resetLoading ? 'Sending Reset Code...' : 'Request Password Reset'}
                </button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setResetStep('complete');
                      setResetError(null);
                    }}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Already have a 6-digit reset code?
                  </button>
                </div>
              </form>
            )}

            <div className="pt-4 border-t border-outline-variant/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <Link
                href={getModeHref('login')}
                scroll={false}
                className="font-bold text-primary hover:underline"
              >
                ← Back to Sign In
              </Link>
              <Link
                href={getModeHref('signup')}
                scroll={false}
                className="text-on-surface-variant hover:text-primary"
              >
                Need an account?{' '}
                <span className="font-bold text-primary hover:underline">Sign up</span>
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* Back to Home / Book */}
      <div className="text-center mt-6">
        <Link
          href="/"
          className="text-xs font-bold text-on-surface-variant hover:text-primary transition-colors"
        >
          ← Back to Good Pets Home
        </Link>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <div className="min-h-screen bg-background text-on-background flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 selection:bg-secondary-container selection:text-on-secondary-container">
      <Suspense
        fallback={
          <div className="w-full max-w-md mx-auto text-center py-12 text-on-surface-variant type-body-medium">
            Loading authentication...
          </div>
        }
      >
        <AuthContent />
      </Suspense>
    </div>
  );
}
