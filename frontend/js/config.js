/**
 * FiLE LoCKeR — Centralized Frontend Configuration & Shared Helpers
 *
 * Plain HTML/JS config (no Vite required).
 * Priority for API_BASE_URL:
 *   1. window.__FILE_LOCKER_ENV__.API_BASE_URL (injected on Vercel via API_URL env var)
 *   2. Local development auto-fallback (http://localhost:3000) when running locally
 */

'use strict';

(function (global) {
  function stripTrailingSlash(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function resolveApiBaseUrl() {
    const injected = global.__FILE_LOCKER_ENV__ && global.__FILE_LOCKER_ENV__.API_BASE_URL;
    if (injected && String(injected).trim()) {
      return stripTrailingSlash(injected);
    }

    const host = global.location && global.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'http://localhost:3000';
    }

    return '';
  }

  const API_BASE_URL = resolveApiBaseUrl();

  function apiUrl(path) {
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    return API_BASE_URL ? API_BASE_URL + cleanPath : cleanPath;
  }

  function isApiConfigured() {
    return Boolean(API_BASE_URL);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num < 1024) return num + ' B';
    if (num < 1_048_576) return (num / 1024).toFixed(1) + ' KB';
    return (num / 1_048_576).toFixed(1) + ' MB';
  }

  function formatDate(iso) {
    return new Date(iso).toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  /**
   * Extract fileId from clean Vercel routes (/download-page/<id>, /manage/<id>)
   * or fallback query parameter (?id=<id>) for plain local static servers.
   */
  function getRouteFileId(section) {
    const pathname = (global.location.pathname || '').replace(/\/+$/, '');
    const prefix = '/' + section + '/';
    if (pathname.startsWith(prefix)) {
      const segment = pathname.slice(prefix.length).split('/')[0];
      if (segment && segment !== 'index.html') {
        try { return decodeURIComponent(segment); } catch (_) { return segment; }
      }
    }
    const params = new URLSearchParams(global.location.search);
    return params.get('id') || '';
  }

  global.FileLockerConfig = {
    API_BASE_URL,
    apiUrl,
    isApiConfigured,
    escapeHtml,
    formatBytes,
    formatDate,
    getRouteFileId,
  };
})(window);
