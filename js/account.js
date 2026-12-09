/* ============================================================
   CestaViva · account.js
   Gestión de cuenta por email, productos favoritos y búsquedas
   recurrentes con guardado local por usuario y sincronización
   opcional en la nube vía Supabase Auth + tabla user_profiles.
   ============================================================ */

'use strict';

const Account = (() => {

  const LS_SESSION = 'cestaviva.session';
  const LS_USERS   = 'cestaviva.users';
  const LS_CLOUD   = 'cestaviva.supabase';

  const DEFAULT_SUPABASE_URL = 'https://hpijeccufuzotofqkcyr.supabase.co';

  let cloudConfig = loadJSON(LS_CLOUD, { url: DEFAULT_SUPABASE_URL, anonKey: '' });
  let session = loadJSON(LS_SESSION, null); // { email, userId?, accessToken?, mode: 'supabase'|'local', lastSavedAt? }
  let users = loadJSON(LS_USERS, {});       // { [email]: { passHash, favorites: [], searches: [], updatedAt } }

  function loadJSON(key, fallback) {
    try {
      if (typeof localStorage === 'undefined') return clone(fallback);
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : clone(fallback);
    } catch (e) {
      return clone(fallback);
    }
  }

  function saveJSON(key, value) {
    try {
      if (typeof localStorage === 'undefined') return;
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* noop */ }
  }

  function clone(v) {
    return v == null ? v : JSON.parse(JSON.stringify(v));
  }

  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
  }

  // Hash sencillo determinista para cuentas locales (no criptográfico; en modo nube se usa Supabase Auth)
  function simpleHash(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function isCloudConfigured() {
    return !!(cloudConfig && cloudConfig.url && cloudConfig.anonKey);
  }

  function getCloudConfig() {
    return Object.assign({}, cloudConfig);
  }

  function updateCloudConfig(patch) {
    cloudConfig = Object.assign({}, cloudConfig, patch);
    saveJSON(LS_CLOUD, cloudConfig);
  }

  function ensureLocalProfile(email) {
    const e = normalizeEmail(email);
    if (!users[e]) {
      users[e] = { passHash: null, favorites: [], searches: [], updatedAt: new Date().toISOString() };
      saveJSON(LS_USERS, users);
    }
    return users[e];
  }

  function getUser() {
    return session ? Object.assign({}, session) : null;
  }

  function isLoggedIn() {
    return !!(session && session.email);
  }

  function getCurrentProfile() {
    if (!session || !session.email) return null;
    return ensureLocalProfile(session.email);
  }

  /* ---------- Autenticación por Email ---------- */
  async function signUp(email, password) {
    const cleanEmail = normalizeEmail(email);
    if (!isValidEmail(cleanEmail)) return { ok: false, message: 'Introduce un email válido.' };
    if (!password || String(password).length < 6) return { ok: false, message: 'La contraseña debe tener al menos 6 caracteres.' };

    if (isCloudConfigured() && typeof fetch === 'function') {
      try {
        const res = await fetch(cloudConfig.url.replace(/\/+$/, '') + '/auth/v1/signup', {
          method: 'POST',
          headers: {
            'apikey': cloudConfig.anonKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ email: cleanEmail, password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, message: data.msg || data.error_description || 'No se pudo crear la cuenta en Supabase.' };
        }
        if (data.access_token && data.user) {
          session = {
            email: cleanEmail,
            userId: data.user.id,
            accessToken: data.access_token,
            mode: 'supabase',
            lastSavedAt: new Date().toISOString()
          };
          saveJSON(LS_SESSION, session);
          ensureLocalProfile(cleanEmail);
          await syncToCloud();
          return { ok: true, message: 'Cuenta creada y conectada en la nube.' };
        }
        return { ok: true, pendingConfirm: true, message: 'Revisa tu correo para confirmar tu cuenta y después inicia sesión.' };
      } catch (e) {
        return { ok: false, message: 'Error de red al conectar con Supabase.' };
      }
    }

    // Modo perfil local por email
    if (users[cleanEmail] && users[cleanEmail].passHash) {
      return { ok: false, message: 'Ya existe una cuenta con ese email. Inicia sesión.' };
    }
    const profile = ensureLocalProfile(cleanEmail);
    profile.passHash = simpleHash(cleanEmail + ':' + password);
    profile.updatedAt = new Date().toISOString();
    saveJSON(LS_USERS, users);

    session = { email: cleanEmail, mode: 'local', lastSavedAt: profile.updatedAt };
    saveJSON(LS_SESSION, session);
    return { ok: true, message: 'Cuenta creada. Tus favoritos y búsquedas se guardarán en este navegador.' };
  }

  async function signIn(email, password) {
    const cleanEmail = normalizeEmail(email);
    if (!isValidEmail(cleanEmail)) return { ok: false, message: 'Introduce un email válido.' };
    if (!password || String(password).length < 6) return { ok: false, message: 'Introduce tu contraseña (mínimo 6 caracteres).' };

    if (isCloudConfigured() && typeof fetch === 'function') {
      try {
        const res = await fetch(cloudConfig.url.replace(/\/+$/, '') + '/auth/v1/token?grant_type=password', {
          method: 'POST',
          headers: {
            'apikey': cloudConfig.anonKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ email: cleanEmail, password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, message: data.error_description || data.msg || 'Email o contraseña incorrectos.' };
        }
        session = {
          email: cleanEmail,
          userId: data.user && data.user.id,
          accessToken: data.access_token,
          mode: 'supabase',
          lastSavedAt: new Date().toISOString()
        };
        saveJSON(LS_SESSION, session);
        ensureLocalProfile(cleanEmail);
        await pullFromCloud();
        return { ok: true, message: 'Sesión iniciada con sincronización en la nube.' };
      } catch (e) {
        return { ok: false, message: 'Error de red al conectar con Supabase.' };
      }
    }

    // Modo perfil local por email
    const existing = users[cleanEmail];
    const hash = simpleHash(cleanEmail + ':' + password);
    if (existing && existing.passHash && existing.passHash !== hash) {
      return { ok: false, message: 'Contraseña incorrecta para ' + cleanEmail + '.' };
    }
    const profile = ensureLocalProfile(cleanEmail);
    if (!profile.passHash) profile.passHash = hash;
    profile.updatedAt = new Date().toISOString();
    saveJSON(LS_USERS, users);

    session = { email: cleanEmail, mode: 'local', lastSavedAt: profile.updatedAt };
    saveJSON(LS_SESSION, session);
    return { ok: true, message: 'Sesión iniciada como ' + cleanEmail + '.' };
  }

  function signOut() {
    session = null;
    saveJSON(LS_SESSION, null);
  }

  /* ---------- Productos favoritos ---------- */
  function getFavorites() {
    const p = getCurrentProfile();
    return p ? clone(p.favorites || []) : [];
  }

  function isFavorite(productId) {
    const p = getCurrentProfile();
    if (!p || !Array.isArray(p.favorites)) return false;
    return p.favorites.some(f => f.id === productId);
  }

  function toggleFavorite(product) {
    const p = getCurrentProfile();
    if (!p || !product || !product.id) return { ok: false, requiresAuth: true };
    const idx = p.favorites.findIndex(f => f.id === product.id);
    let added = false;
    if (idx !== -1) {
      p.favorites.splice(idx, 1);
    } else {
      p.favorites.unshift({
        id: product.id,
        ean: product.ean || null,
        name: product.name,
        baseName: product.baseName || product.name,
        brand: product.brand || null,
        brandType: product.brandType || 'fabricante',
        category: product.category || 'Favorito',
        format: product.format || 'Unidad',
        adHoc: !!product.adHoc,
        savedAt: new Date().toISOString()
      });
      if (p.favorites.length > 50) p.favorites.length = 50;
      added = true;
    }
    persistCurrentProfile();
    return { ok: true, added };
  }

  /* ---------- Búsquedas recurrentes ---------- */
  function getSavedSearches() {
    const p = getCurrentProfile();
    return p ? clone(p.searches || []) : [];
  }

  function isSearchSaved(query) {
    const p = getCurrentProfile();
    const clean = String(query || '').trim().toLowerCase();
    if (!p || !clean) return false;
    return (p.searches || []).some(s => String(s.query || '').trim().toLowerCase() === clean);
  }

  function saveSearch(query) {
    const p = getCurrentProfile();
    if (!p) return { ok: false, requiresAuth: true };
    const clean = String(query || '').trim();
    if (!clean) return { ok: false };
    const lower = clean.toLowerCase();
    p.searches = (p.searches || []).filter(s => String(s.query || '').trim().toLowerCase() !== lower);
    p.searches.unshift({ query: clean, savedAt: new Date().toISOString() });
    if (p.searches.length > 25) p.searches.length = 25;
    persistCurrentProfile();
    return { ok: true };
  }

  function removeSearch(query) {
    const p = getCurrentProfile();
    if (!p) return false;
    const lower = String(query || '').trim().toLowerCase();
    p.searches = (p.searches || []).filter(s => String(s.query || '').trim().toLowerCase() !== lower);
    persistCurrentProfile();
    return true;
  }

  /* ---------- Persistencia local + Supabase ---------- */
  function persistCurrentProfile() {
    const p = getCurrentProfile();
    if (!p || !session) return;
    const now = new Date().toISOString();
    p.updatedAt = now;
    session.lastSavedAt = now;
    saveJSON(LS_USERS, users);
    saveJSON(LS_SESSION, session);
    if (session.mode === 'supabase') {
      syncToCloud().catch(() => {});
    }
  }

  async function saveNow() {
    if (!isLoggedIn()) return { ok: false, message: 'Inicia sesión para guardar.' };
    persistCurrentProfile();
    if (session.mode === 'supabase') {
      const synced = await syncToCloud();
      return synced
        ? { ok: true, message: 'Favoritos y búsquedas guardados en la nube.' }
        : { ok: true, message: 'Guardado localmente (no se pudo sincronizar con Supabase).' };
    }
    return { ok: true, message: 'Favoritos y búsquedas guardados correctamente.' };
  }

  async function syncToCloud() {
    if (!isCloudConfigured() || !session || session.mode !== 'supabase' || !session.accessToken || !session.userId) return false;
    const p = getCurrentProfile();
    if (!p) return false;
    try {
      const res = await fetch(cloudConfig.url.replace(/\/+$/, '') + '/rest/v1/user_profiles?on_conflict=user_id', {
        method: 'POST',
        headers: {
          'apikey': cloudConfig.anonKey,
          'Authorization': 'Bearer ' + session.accessToken,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        },
        body: JSON.stringify({
          user_id: session.userId,
          email: session.email,
          favorites: p.favorites || [],
          searches: p.searches || [],
          updated_at: new Date().toISOString()
        })
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  }

  async function pullFromCloud() {
    if (!isCloudConfigured() || !session || session.mode !== 'supabase' || !session.accessToken || !session.userId) return false;
    try {
      const res = await fetch(
        cloudConfig.url.replace(/\/+$/, '') + '/rest/v1/user_profiles?user_id=eq.' + encodeURIComponent(session.userId) + '&select=favorites,searches,updated_at',
        {
          headers: {
            'apikey': cloudConfig.anonKey,
            'Authorization': 'Bearer ' + session.accessToken
          }
        }
      );
      if (!res.ok) return false;
      const rows = await res.json();
      if (Array.isArray(rows) && rows.length) {
        const remote = rows[0];
        const p = ensureLocalProfile(session.email);
        if (Array.isArray(remote.favorites)) p.favorites = remote.favorites;
        if (Array.isArray(remote.searches)) p.searches = remote.searches;
        p.updatedAt = remote.updated_at || new Date().toISOString();
        saveJSON(LS_USERS, users);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  return {
    getUser, isLoggedIn, isValidEmail,
    signIn, signUp, signOut,
    getFavorites, isFavorite, toggleFavorite,
    getSavedSearches, isSearchSaved, saveSearch, removeSearch,
    saveNow,
    getCloudConfig, updateCloudConfig, isCloudConfigured
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Account };
}
