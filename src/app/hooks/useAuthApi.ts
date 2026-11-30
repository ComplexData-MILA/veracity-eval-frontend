"use client"
import { useUser } from '@auth0/nextjs-auth0/client';
import { useRouter } from 'next/navigation';
import { useState, useCallback, useEffect } from 'react';

export function useAuthApi() {
  const { user, error: userError, isLoading } = useUser();
  const router = useRouter();
  const [accessToken, setAccessToken] = useState(null);

  const fetchToken = useCallback(async () => {
    const tokenRes = await fetch('/api/auth/token', {
      credentials: 'same-origin',
      headers: {
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.accessToken) {
      throw new Error(tokenData.error || 'Failed to get access token');
    }
    setAccessToken(tokenData.accessToken);
    return tokenData.accessToken;
  }, []);

  useEffect(() => {
    if (user && !accessToken) {
      fetchToken().catch(console.error);
    }
  }, [user, accessToken, fetchToken]);

  
  const fetchWithAuth = useCallback(async (url: string, options = {}) => {
    if (!user && !isLoading) {
      console.log("no user?")
      router.push('/api/auth/login');
      throw new Error('Not authenticated');
    }

    if (isLoading) {
      console.log("Waiting for user to load...");
      await new Promise(resolve => setTimeout(resolve, 100)); // Wait a bit
    }

    const send = (token: string) => fetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    let response = await send(accessToken ?? await fetchToken());

    if (response.status === 401) {
      // The cached token has expired: fetch a fresh one (the token route refreshes it) and retry once with it. The
      // retry used to call fetchWithAuth again, which read the old token from this closure and resent it.
      try {
        response = await send(await fetchToken());
      } catch {
        router.push('/api/auth/login');
        throw new Error('Authentication expired, please log in again');
      }
      if (response.status === 401) {
        router.push('/api/auth/login');
        throw new Error('Authentication expired, please log in again');
      }
    }

    return response;
  }, [user, router, accessToken, fetchToken]);

  return { fetchWithAuth, fetchToken, user, isLoading, error: userError };
}