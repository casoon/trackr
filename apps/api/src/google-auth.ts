/** The fields of a service-account key file that the import needs. */
export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
}

/** Exchanges a JWT signed with the service account's key for an access token. */
export async function googleServiceAccountToken(
  key: ServiceAccountKey,
  scope: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const tokenUri = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: key.private_key_id };
  const claims = {
    iss: key.client_email,
    scope,
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signingKey = await importServiceAccountKey(key.private_key);
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    signingKey,
    new TextEncoder().encode(unsigned),
  );
  const res = await fetchFn(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(new Uint8Array(signature))}`,
    }),
  });
  if (!res.ok) {
    throw new Error(
      `Google sign-in: ${res.status} ${await googleErrorMessage(res)}`,
    );
  }
  const { access_token } = (await res.json()) as { access_token?: unknown };
  if (typeof access_token !== "string" || !access_token)
    throw new Error("Invalid Google access token response");
  return access_token;
}

export function importServiceAccountKey(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    pemToDer(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function googleErrorMessage(res: Response): Promise<string> {
  const text = await res.text();
  try {
    // Token errors: { error, error_description }; Data API errors: { error: { message } }
    const { error, error_description } = JSON.parse(text);
    return (
      (typeof error === "string"
        ? (error_description ?? error)
        : error?.message) ?? text
    );
  } catch {
    return text;
  }
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[^-]+-----|\s/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0)).buffer;
}

function base64url(input: string | Uint8Array): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
