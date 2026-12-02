(function () {
  'use strict';

  const ITERATIONS = 200000;

  function toBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function fromBase64(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  async function deriveKey(passphrase, saltBytes, iterations) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations: iterations || ITERATIONS,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJson(obj, passphrase) {
    if (!passphrase) throw new Error('가족 비밀번호를 입력해 주세요.');
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error('이 브라우저 환경에서는 암호화를 지원하지 않습니다 (HTTPS 환경 필요).');
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, ITERATIONS);
    const plainBytes = new TextEncoder().encode(JSON.stringify(obj));
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
    return {
      v: 1,
      kdf: 'PBKDF2-SHA256',
      iter: ITERATIONS,
      salt: toBase64(salt),
      iv: toBase64(iv),
      ct: toBase64(new Uint8Array(cipherBuf))
    };
  }

  async function decryptJson(payload, passphrase) {
    if (!passphrase) throw new Error('가족 비밀번호를 입력해 주세요.');
    if (!payload || !payload.salt || !payload.iv || !payload.ct) {
      throw new Error('암호화된 데이터 형식이 올바르지 않습니다.');
    }
    const salt = fromBase64(payload.salt);
    const iv = fromBase64(payload.iv);
    const ct = fromBase64(payload.ct);
    const key = await deriveKey(passphrase, salt, payload.iter || ITERATIONS);
    try {
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      return JSON.parse(new TextDecoder().decode(plainBuf));
    } catch {
      throw new Error('비밀번호가 맞지 않습니다.');
    }
  }

  async function encodePairingCode(configObj, passphrase) {
    const encrypted = await encryptJson(configObj, passphrase);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(encrypted));
    return 'CARECFG:' + toBase64(jsonBytes);
  }

  async function decodePairingCode(code, passphrase) {
    const trimmed = String(code || '').trim();
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0 || !trimmed.slice(0, colonIdx).endsWith('CFG')) {
      throw new Error('올바른 가족 기기 연결 코드가 아닙니다 (CARECFG:로 시작해야 합니다).');
    }
    const payload = JSON.parse(new TextDecoder().decode(fromBase64(trimmed.slice(colonIdx + 1))));
    return decryptJson(payload, passphrase);
  }

  window.CareCrypto = {
    encryptJson,
    decryptJson,
    encodePairingCode,
    decodePairingCode,
    toBase64,
    fromBase64
  };
})();
