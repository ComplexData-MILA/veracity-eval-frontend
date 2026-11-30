import { AccessTokenError, getAccessToken } from '@auth0/nextjs-auth0';
import { NextResponse } from 'next/server';

const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Pragma': 'no-cache',
};

// The session's access token, refreshed with the refresh token (offline_access scope) once it has expired; the new
// one is saved back to the session cookie. Reading session.accessToken directly kept handing out the expired token,
// so every API call failed with "Token has expired" until the user logged in again.
export async function GET() {
  try {
    const { accessToken } = await getAccessToken();
    if (!accessToken) {
      return NextResponse.json({ error: 'No access token available' }, { status: 401, headers: NO_CACHE });
    }
    return NextResponse.json({ accessToken }, { headers: NO_CACHE });
  } catch (error) {
    // No session, or it can't be refreshed (no refresh token, or it expired too): the client sends the user to log in
    if (error instanceof AccessTokenError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 401, headers: NO_CACHE });
    }
    console.error('Error getting access token:', error);
    return NextResponse.json({ error: 'Failed to get access token' }, { status: 500, headers: NO_CACHE });
  }
}
