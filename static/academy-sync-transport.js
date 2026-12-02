'use strict';

(function (root) {
  const VERSION = 1;
  const ITERATIONS = 600_000;
  const MAX_FILE_BYTES = 1024 * 1024 - 1;
  const MAX_PLAINTEXT_BYTES = 750 * 1024;
  const MAX_RESPONSE_BYTES = 1_500_000;
  const REQUEST_TIMEOUT_MS = 12_000;
  const GITHUB_ORIGIN = 'https://api.github.com';
  const FILE_PATH = 'academy/progress.enc.json';
  const SHA = /^[0-9a-f]{40}$/;
  const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  const ENVELOPE_FIELDS = ['version', 'iterations', 'salt', 'iv', 'ciphertext'];
  const MISSING_FILE = Symbol('missing file');
  const INVALID_WRITE = Symbol('invalid write');
  const encoder = new TextEncoder();
  const aad = encoder.encode('Pikachu Academy sync v1 | PBKDF2-SHA256 600000 | AES-256-GCM');

  const messages = {
    invalid_payload: 'Academy sync data is invalid or too large.',
    invalid_envelope: 'The encrypted Academy sync file is invalid or too large.',
    invalid_passphrase: 'Enter an Academy sync passphrase of at least 16 characters and at most 1,024 UTF-8 bytes.',
    decrypt_failed: 'The Academy sync file could not be unlocked. Check the passphrase.',
    invalid_configuration: 'Check the GitHub owner, repository, token and revision.',
    unverified_repository: 'Academy could not verify the configured GitHub repository is private.',
    authentication: 'GitHub denied access. Check the token and its repository permissions.',
    rate_limit: 'GitHub is temporarily limiting requests.',
    conflict: 'Remote Academy progress changed before it could be saved.',
    cancelled: 'The Academy sync request was cancelled.',
    timeout: 'The GitHub request timed out.',
    network: 'Academy could not connect to GitHub.',
    provider: 'GitHub returned an unexpected response.',
  };

  class AcademySyncError extends Error {
    constructor(code, retryAfter) {
      super(messages[code]);
      this.name = 'AcademySyncError';
      this.code = code;
      if (retryAfter !== undefined) this.retryAfter = retryAfter;
    }
  }

  function toBase64(bytes) {
    let text = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(text);
  }

  function fromBase64(value, minBytes, maxBytes) {
    if (typeof value !== 'string' || value.length > 4 * Math.ceil(maxBytes / 3) || !BASE64.test(value)) {
      throw new AcademySyncError('invalid_envelope');
    }
    const raw = atob(value);
    if (raw.length < minBytes || raw.length > maxBytes || btoa(raw) !== value) {
      throw new AcademySyncError('invalid_envelope');
    }
    return Uint8Array.from(raw, character => character.charCodeAt(0));
  }

  function validateEnvelope(envelope) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        Object.keys(envelope).length !== ENVELOPE_FIELDS.length ||
        !ENVELOPE_FIELDS.every(field => Object.hasOwn(envelope, field))) {
      throw new AcademySyncError('invalid_envelope');
    }
    const { version, iterations, salt, iv, ciphertext } = envelope;
    if (version !== VERSION || iterations !== ITERATIONS) throw new AcademySyncError('invalid_envelope');
    return {
      envelope: { version, iterations, salt, iv, ciphertext },
      salt: fromBase64(salt, 16, 16),
      iv: fromBase64(iv, 12, 12),
      ciphertext: fromBase64(ciphertext, 17, MAX_PLAINTEXT_BYTES + 16),
    };
  }

  async function deriveKey(passphrase, salt) {
    if (typeof passphrase !== 'string' || passphrase.length > 1024 || [...passphrase].length < 16) {
      throw new AcademySyncError('invalid_passphrase');
    }
    const passphraseBytes = encoder.encode(passphrase);
    if (passphraseBytes.byteLength > 1024) throw new AcademySyncError('invalid_passphrase');
    const crypto = root.crypto;
    if (!crypto?.subtle) throw new AcademySyncError('decrypt_failed');
    const material = await crypto.subtle.importKey('raw', passphraseBytes, 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  }

  function checkJsonValue(_, value) {
    if (typeof value === 'number' ? !Number.isFinite(value) :
        value === undefined || typeof value === 'function' || typeof value === 'symbol') {
      throw new AcademySyncError('invalid_payload');
    }
    return value;
  }

  async function seal(data, passphrase) {
    let bytes;
    try {
      const json = JSON.stringify(data, checkJsonValue);
      if (json.length > MAX_PLAINTEXT_BYTES) throw new AcademySyncError('invalid_payload');
      bytes = encoder.encode(json);
    } catch {
      throw new AcademySyncError('invalid_payload');
    }
    if (bytes.byteLength > MAX_PLAINTEXT_BYTES) throw new AcademySyncError('invalid_payload');
    const crypto = root.crypto;
    if (!crypto?.subtle) throw new AcademySyncError('decrypt_failed');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, bytes);
    return { version: VERSION, iterations: ITERATIONS, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
  }

  async function unseal(envelope, passphrase) {
    const { salt, iv, ciphertext } = validateEnvelope(envelope);
    const key = await deriveKey(passphrase, salt);
    try {
      const bytes = await root.crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ciphertext);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), checkJsonValue);
    } catch {
      throw new AcademySyncError('decrypt_failed');
    }
  }

  function retryDelay(headers) {
    const retryAfter = headers.get('retry-after');
    if (retryAfter !== null) {
      const seconds = /^\d+$/.test(retryAfter) ? Number(retryAfter) :
        Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000);
      if (Number.isFinite(seconds)) return Math.max(0, Math.min(seconds, 86_400));
    }
    const reset = headers.get('x-ratelimit-reset');
    if (reset && /^\d+$/.test(reset) && Number.isSafeInteger(Number(reset))) {
      return Math.max(0, Math.min(Math.ceil(Number(reset) - Date.now() / 1000), 86_400));
    }
    return undefined;
  }

  async function readJson(response, signal) {
    const length = response.headers.get('content-length');
    if ((length !== null && Number(length) > MAX_RESPONSE_BYTES) || !response.body) {
      throw new AcademySyncError('provider');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const cancelRead = () => reader.cancel().catch(() => {});
    let text = '';
    let bytes = 0;
    try {
      signal.addEventListener('abort', cancelRead, { once: true });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new AcademySyncError('provider');
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode());
    } catch {
      throw new AcademySyncError('provider');
    } finally {
      signal.removeEventListener('abort', cancelRead);
      reader.releaseLock();
    }
  }

  function createGithub({ owner, repo, token, fetchImpl = root.fetch, signal } = {}) {
    if (typeof owner !== 'string' || owner.length > 39 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(owner) ||
        typeof repo !== 'string' || repo.length > 100 || !/^[a-z0-9_.-]+$/i.test(repo) ||
        repo === '.' || repo === '..' ||
        typeof token !== 'string' || token.length > 512 || !/^[a-z0-9_.~+\/=-]+$/i.test(token) ||
        typeof fetchImpl !== 'function' || (signal !== undefined &&
          (typeof signal?.aborted !== 'boolean' || typeof signal.addEventListener !== 'function' ||
            typeof signal.removeEventListener !== 'function'))) {
      throw new AcademySyncError('invalid_configuration');
    }
    const fullName = owner + '/' + repo;
    const repositoryUrl = GITHUB_ORIGIN + '/repos/' + fullName;
    const contentsUrl = repositoryUrl + '/contents/' + FILE_PATH;

    function checkCancelled() {
      if (signal?.aborted) throw new AcademySyncError('cancelled');
    }

    async function fetchResponse(url, options, requestSignal) {
      const response = await fetchImpl(url, {
        method: options.method || 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body,
        signal: requestSignal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
      if (requestSignal.aborted) {
        response.body?.cancel().catch(() => {});
        return;
      }
      if (response.redirected || (response.url && response.url !== url)) throw new AcademySyncError('provider');
      if (options.allowMissing && response.status === 404) return MISSING_FILE;
      if (response.status === 429 || (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
        throw new AcademySyncError('rate_limit', retryDelay(response.headers));
      }
      if (response.status === 401 || response.status === 403) throw new AcademySyncError('authentication');
      if (response.status === 409) throw new AcademySyncError('conflict');
      if (options.method === 'PUT' && response.status === 422) return INVALID_WRITE;
      if (options.repository && response.status === 404) throw new AcademySyncError('unverified_repository');
      if (!response.ok) throw new AcademySyncError('provider');
      return readJson(response, requestSignal);
    }

    async function request(url, options = {}) {
      checkCancelled();
      const controller = new AbortController();
      let interrupt;
      const interrupted = new Promise((_, reject) => {
        interrupt = () => {
          controller.abort();
          reject(new AcademySyncError(signal?.aborted ? 'cancelled' : 'timeout'));
        };
      });
      signal?.addEventListener('abort', interrupt, { once: true });
      const timer = setTimeout(interrupt, REQUEST_TIMEOUT_MS);
      try {
        const result = await Promise.race([interrupted, fetchResponse(url, options, controller.signal)]);
        checkCancelled();
        return result;
      } catch (error) {
        checkCancelled();
        if (controller.signal.aborted) throw new AcademySyncError('timeout');
        if (error instanceof AcademySyncError) throw error;
        throw new AcademySyncError('network');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', interrupt);
        controller.abort();
      }
    }

    async function verifyPrivate() {
      const metadata = await request(repositoryUrl, { repository: true });
      if (metadata?.private !== true || metadata.visibility !== 'private' || metadata.full_name !== fullName) {
        throw new AcademySyncError('unverified_repository');
      }
    }

    async function load() {
      await verifyPrivate();
      const file = await request(contentsUrl, { allowMissing: true });
      if (file === MISSING_FILE) return { envelope: null, revision: null };
      if (file?.type !== 'file' || file.path !== FILE_PATH || file.encoding !== 'base64' ||
          typeof file.sha !== 'string' || !SHA.test(file.sha) || !Number.isInteger(file.size) ||
          file.size <= 0 || file.size > MAX_FILE_BYTES || typeof file.content !== 'string') {
        throw new AcademySyncError('invalid_envelope');
      }
      const bytes = fromBase64(file.content.replace(/[\r\n]/g, ''), file.size, file.size);
      let envelope;
      try {
        envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw new AcademySyncError('invalid_envelope');
      }
      return { envelope: validateEnvelope(envelope).envelope, revision: file.sha };
    }

    async function save(envelope, revision) {
      checkCancelled();
      const validated = validateEnvelope(envelope).envelope;
      if (revision !== null && (typeof revision !== 'string' || !SHA.test(revision))) {
        throw new AcademySyncError('invalid_configuration');
      }
      const file = encoder.encode(JSON.stringify(validated));
      if (file.byteLength > MAX_FILE_BYTES) throw new AcademySyncError('invalid_envelope');
      await verifyPrivate();
      const result = await request(contentsUrl, {
        method: 'PUT',
        body: JSON.stringify({
          message: 'Update encrypted Academy progress',
          content: toBase64(file),
          ...(revision ? { sha: revision } : {}),
        }),
      });
      if (result === INVALID_WRITE) {
        // GitHub may return 422 when another device has created the file first.
        const latest = await load();
        throw new AcademySyncError(latest.revision !== revision ? 'conflict' : 'provider');
      }
      if (typeof result?.content?.sha !== 'string' || !SHA.test(result.content.sha)) {
        throw new AcademySyncError('provider');
      }
      return result.content.sha;
    }

    return { load, save };
  }

  const transport = { seal, unseal, createGithub };
  if (typeof module === 'object' && module.exports) module.exports = transport;
  else root.PikachuAcademySyncTransport = transport;
})(globalThis);
