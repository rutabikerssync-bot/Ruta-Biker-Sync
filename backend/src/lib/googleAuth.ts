import { OAuth2Client, type TokenPayload } from 'google-auth-library';

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  displayName: string;
  emailVerified: true;
}

export type GoogleIdTokenVerifier = (idToken: string) => Promise<VerifiedGoogleIdentity>;

export interface GoogleIdTokenClientLike {
  verifyIdToken(options: {
    idToken: string;
    audience: string;
  }): Promise<{ getPayload(): TokenPayload | undefined }>;
}

export type GoogleAuthErrorCode =
  | 'INVALID_GOOGLE_TOKEN'
  | 'GOOGLE_EMAIL_NOT_VERIFIED'
  | 'GOOGLE_INVALID_AUDIENCE'
  | 'GOOGLE_INVALID_ISSUER';

export class GoogleAuthError extends Error {
  public readonly code: GoogleAuthErrorCode;

  constructor(code: GoogleAuthErrorCode) {
    super(code);
    this.name = 'GoogleAuthError';
    this.code = code;
  }
}

const VALID_GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

/**
 * Crea un verificador de Google ID Tokens ligado estrictamente a `webClientId`.
 * Nunca incluye el `idToken` ni el `email` en errores lanzados.
 */
export function createGoogleIdTokenVerifier(
  webClientId: string,
  client: GoogleIdTokenClientLike = new OAuth2Client(webClientId)
): GoogleIdTokenVerifier {
  const expectedAudience = webClientId.trim();
  if (!expectedAudience) {
    throw new Error('GOOGLE_WEB_CLIENT_ID is required to create GoogleIdTokenVerifier');
  }

  return async (idToken: string): Promise<VerifiedGoogleIdentity> => {
    let payload: TokenPayload | undefined;
    try {
      const ticket = await client.verifyIdToken({
        idToken,
        audience: expectedAudience
      });
      payload = ticket.getPayload();
    } catch {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN');
    }

    if (!payload) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN');
    }
    if (!payload.iss || !VALID_GOOGLE_ISSUERS.has(payload.iss)) {
      throw new GoogleAuthError('GOOGLE_INVALID_ISSUER');
    }
    if (payload.aud !== expectedAudience) {
      throw new GoogleAuthError('GOOGLE_INVALID_AUDIENCE');
    }
    if (payload.email_verified !== true) {
      throw new GoogleAuthError('GOOGLE_EMAIL_NOT_VERIFIED');
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!email || !sub) {
      throw new GoogleAuthError('INVALID_GOOGLE_TOKEN');
    }

    const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
    const displayName = rawName.length > 0 ? rawName.slice(0, 60) : email.split('@')[0];

    return {
      sub,
      email,
      displayName,
      emailVerified: true
    };
  };
}
