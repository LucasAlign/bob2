// Test-only: stands in for Google's token endpoint. The authorization code is "person:<sub>:<email>".
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url) === 'https://oauth2.googleapis.com/token') {
    const code = new URLSearchParams(String(options.body)).get('code');
    const [, sub, email] = code.split(':');
    const claims = { iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub, email, email_verified: true, name: 'Person ' + sub, exp: Math.floor(Date.now() / 1000) + 3600 };
    const idToken = ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
    return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600, id_token: idToken, scope: 'openid email profile' }), { headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, options);
};
