import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
  revokeSessionByToken,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

// POST /api/auth/signout
// Revokes only the current database Session matching the cookie token and clears the browser cookie
export async function POST() {
  const clearCookieOpts = getSessionCookieOptions(0);

  try {
    const cookieStore = cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    if (rawToken) {
      const revoked = await revokeSessionByToken(rawToken);
      if (revoked) {
        console.log('POST /api/auth/signout - Revoked current database session');
      }
    }

    const response = NextResponse.json({ success: true, message: 'Signed out successfully' });
    response.cookies.set(clearCookieOpts.name, '', clearCookieOpts);
    return response;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`POST /api/auth/signout - Error: ${errorMessage}`);
    return NextResponse.json(
      {
        success: false,
        error:
          'Could not confirm sign-out with the server. Your session may still be active; please try again.',
      },
      { status: 500 }
    );
  }
}
