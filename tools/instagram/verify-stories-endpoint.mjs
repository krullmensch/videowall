#!/usr/bin/env node
// Meilenstein-0-Gate: prüft live, ob `GET /{ig-user-id}/stories` über
// "Instagram API with Instagram Login" (graph.instagram.com, ohne Facebook-Seite) erreichbar ist.
//
// Exit-Codes:
//   0  GO      – /stories antwortet erfolgreich
//   2  NO-GO   – Meta lehnt /stories ab (Stop-Gate: Umsetzung stoppt, gemeinsame Neuentscheidung)
//   1  Fehlkonfiguration, ungültiges Token oder Netzwerkfehler (kein Gate-Urteil)
//
// Umgebung: IG_ACCESS_TOKEN (Pflicht), IG_API_BASE (https://graph.instagram.com), IG_API_VERSION (v22.0).
// Das Token wird niemals ausgegeben.

const token = process.env.IG_ACCESS_TOKEN?.trim();
const base = (process.env.IG_API_BASE?.trim() || 'https://graph.instagram.com').replace(/\/+$/, '');
const version = process.env.IG_API_VERSION?.trim() || 'v22.0';
const TIMEOUT_MS = 15_000;

function mask(text) {
  let out = String(text);
  if (token) {
    out = out.split(token).join('***');
    out = out.split(encodeURIComponent(token)).join('***');
  }
  return out.replace(/(access_token=)[^&\s"']+/gi, '$1***');
}

function fail(code, message) {
  console.error(mask(message));
  process.exit(code);
}

async function call(path, fields) {
  const url = new URL(`${base}/${version}/${path}`);
  url.searchParams.set('fields', fields);
  url.searchParams.set('access_token', token);
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error?.cause?.code ?? error?.cause?.message ?? error?.message ?? 'unbekannt';
    fail(1, `Netzwerkfehler bei GET /${path}: ${cause}`);
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    // Nicht-JSON-Antwort: body bleibt null
  }
  const metaError = body && typeof body === 'object' ? body.error : undefined;
  return { ok: response.ok && !metaError, status: response.status, body, metaError };
}

function describeError(result) {
  const e = result.metaError;
  if (e && typeof e === 'object') {
    const parts = [`HTTP ${result.status}`];
    if (e.code !== undefined) parts.push(`code ${e.code}`);
    if (e.error_subcode !== undefined) parts.push(`subcode ${e.error_subcode}`);
    if (e.type) parts.push(String(e.type));
    return `${parts.join(', ')}: ${e.message ?? '(keine Meldung)'}`;
  }
  return `HTTP ${result.status} (keine auswertbare Meta-Fehlermeldung)`;
}

if (!token) {
  fail(1, 'IG_ACCESS_TOKEN fehlt. Aufruf: IG_ACCESS_TOKEN=<Instagram-User-Token> node tools/instagram/verify-stories-endpoint.mjs');
}

const me = await call('me', 'id,username,account_type');
if (!me.ok || !me.body?.id) {
  fail(1, `/me fehlgeschlagen – Token ungültig/abgelaufen oder falsche Konfiguration (${describeError(me)}). Kein Gate-Urteil.`);
}
const { id, username, account_type: accountType } = me.body;

const stories = await call(`${id}/stories`, 'id,media_type,media_url,thumbnail_url,timestamp');
if (!stories.ok) {
  console.error(mask([
    `NO-GO: GET /${id}/stories über graph.instagram.com abgelehnt (${describeError(stories)}).`,
    `Konto: @${username} (${accountType ?? 'unbekannter Account-Typ'}).`,
    'STOP-GATE (Spec Abschnitt 3): Umsetzung hier anhalten und gemeinsam neu entscheiden.',
    'Kein eigenmächtiger Wechsel auf Facebook Login / Facebook-Seiten, kein Fallback auf Scraping.',
  ].join('\n')));
  process.exit(2);
}

const items = Array.isArray(stories.body?.data) ? stories.body.data : [];
const withoutMedia = items.filter((s) => !s.media_url);
const lines = [
  `GO: GET /${id}/stories über graph.instagram.com erfolgreich.`,
  `Konto: @${username} (account_type: ${accountType ?? 'unbekannt'})`,
  `Aktive Stories: ${items.length}`,
];
if (withoutMedia.length > 0) {
  lines.push(`Hinweis: ${withoutMedia.length} Story/Stories ohne media_url (z. B. lizenzierte Musik) – Fallback auf thumbnail_url als Standbild.`);
}
console.log(mask(lines.join('\n')));
process.exit(0);
